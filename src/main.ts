import {
  App,
  Modal,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  getLanguage,
  requestUrl,
  requireApiVersion,
  setIcon,
  type SettingDefinitionItem,
} from "obsidian";
import { bytesBody, makeHttpResponse, type HttpFn } from "./http";
import {
  makeTranslator,
  resolveLanguage,
  type Language,
  type LanguageSetting,
  type Translator,
} from "./i18n";
import { initialStatus, statusBarText, formatClock, type SyncStatus } from "./status";
import {
  findConflictPairs,
  planResolution,
  type ConflictPair,
  type ResolutionChoice,
} from "./conflicts";
import { isTextPath } from "./merge";
import { SyncEngine, type LocalStore } from "./engine";
import { DriveRemoteStore } from "./drive";
import { OneDriveRemoteStore } from "./onedrive";
import type { StorageProvider } from "./provider";
import { Debouncer } from "./debounce";
import {
  requestGoogleDeviceCode,
  requestMicrosoftDeviceCode,
  pollForRefreshToken,
  fetchGoogleAccountEmail,
} from "./deviceflow";
import { resolveGoogleCredentials } from "./shared-client";
import { makeSnapshot, parseSnapshot, planApply, conflictCopyPath, isSharedPath, isSharedBinaryPath, SHARED_MAX_BINARY_BYTES, encodePairing, decodePairing } from "./shared";

/** Production HTTP via Obsidian requestUrl: no CORS, mobile-safe. */
const obsidianHttp: HttpFn = async (req) => {
  const res = await requestUrl({
    url: req.url,
    method: req.method ?? "GET",
    headers: req.headers,
    body: req.body,
    throw: false,
  });
  return makeHttpResponse(res.status, res.headers, res.arrayBuffer);
};

// One sync target = one Google account + one Drive folder.
// Settings hold a list so multiple targets can be added later;
// the prototype UI edits the first target only.
interface SyncTarget {
  id: string;
  provider: "google-drive" | "onedrive";
  enabled: boolean;
  tenant: string; // OneDrive only
  // Google only: true = use the user's own OAuth client (advanced/BYOK),
  // false = shared one-click client, undefined = legacy target (keep BYOK
  // if credentials were already filled in, else shared). See shared-client.ts.
  useOwnClient?: boolean;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** Display only: account email captured at sign-in (Google, best effort). */
  accountEmail?: string;
  folderId: string;
  folderName: string;
}

interface Settings {
  language: LanguageSetting;
  /** Target ids whose first sync the user has confirmed (0.5.0 gate). */
  firstSyncConfirmed: string[];
  lastSyncAt: number;
  targets: SyncTarget[];
  deviceName: string;
  pollMinutes: number; // 1..30, slider in settings
  includeObsidianDir: boolean;
  pullOnOpen: boolean;
  pushOnClose: boolean;
  autoPushOnEdit: boolean;
  autoPushDelaySec: number;
  shared?: SharedState; // legacy single group, migrated to sharedGroups
  sharedGroups?: SharedState[];
}

interface SharedMember { email: string; name: string; actorFileId: string; }
interface PendingDiff {
  op: "delete" | "delete-preserve-copy" | "conflict-copy";
  path: string; content?: string; binary?: boolean;
  memberEmail: string; memberName: string; actorFileId: string;
}
interface SharedState {
  groupId: string;
  name?: string;
  /** Vault subfolder this group syncs; "" = whole vault (legacy). */
  folder?: string;
  ownActorFileId: string;
  seq: number;
  members: SharedMember[];
  /** actorFileId -> last applied snapshot files (base for conflict checks) */
  applied: Record<string, Record<string, string>>;
  appliedBinaries?: Record<string, Record<string, string>>;
  ownBinaries?: Record<string, string>;
  ownFiles: string[];
  /** Paths this member deleted locally; never self-heal these back. */
  localTombstones?: string[];
  /** Tombstones in last uploaded own snapshot; undefined = unknown (push once). */
  lastPushedTombstones?: string[];
  /** Diff marks awaiting user confirmation (delete/conflict never auto). */
  pending?: PendingDiff[];
  /** path+actor keys user dismissed; not re-marked. */
  dismissedDiffs?: string[];
  lastDiff?: { at: number; added: string[]; modified: string[]; deleted: string[]; conflict: string[] };
  /** path -> content as of last own push (ancestor for own edits) */
  ownContents?: Record<string, string>;
}

const DEFAULT_SETTINGS: Settings = {
  language: "auto",
  firstSyncConfirmed: [],
  lastSyncAt: 0,
  targets: [
    {
      id: "google-drive",
      provider: "google-drive",
      enabled: true,
      tenant: "common",
      clientId: "",
      clientSecret: "",
      refreshToken: "",
      folderId: "",
      folderName: "Obsidian Vault Sync",
    },
    {
      id: "onedrive",
      provider: "onedrive",
      enabled: false,
      tenant: "common",
      clientId: "",
      clientSecret: "",
      refreshToken: "",
      folderId: "",
      folderName: "",
    },
  ],
  deviceName: "device",
  pollMinutes: 5,
  includeObsidianDir: false,
  pullOnOpen: true,
  pushOnClose: true,
  autoPushOnEdit: true,
  autoPushDelaySec: 10,
};

class VaultLocalStore implements LocalStore {
  constructor(private app: App, private pluginId: string) {}

  private get adapter() {
    return this.app.vault.adapter;
  }

  async list(): Promise<string[]> {
    const out: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      const listing = await this.adapter.list(dir);
      out.push(...listing.files);
      for (const sub of listing.folders) await walk(sub);
    };
    await walk("");
    return out;
  }

  async read(path: string): Promise<Uint8Array> {
    return new Uint8Array(await this.adapter.readBinary(path));
  }

  async write(path: string, data: Uint8Array): Promise<void> {
    const slash = path.lastIndexOf("/");
    const dir = slash > 0 ? path.slice(0, slash) : "";
    if (dir && !(await this.adapter.exists(dir))) await this.adapter.mkdir(dir);
    await this.adapter.writeBinary(path, bytesBody(data));
  }

  async remove(path: string): Promise<void> {
    if (await this.adapter.exists(path)) await this.adapter.remove(path);
  }

  private statePath(name: string): string {
    return `${this.app.vault.configDir}/plugins/${this.pluginId}/${name}`;
  }

  async readState(name: string): Promise<string | null> {
    const p = this.statePath(name);
    return (await this.adapter.exists(p)) ? this.adapter.read(p) : null;
  }

  async writeState(name: string, content: string): Promise<void> {
    // Atomic-ish: write temp, then rename over the target.
    const p = this.statePath(name);
    const tmp = `${p}.tmp`;
    await this.adapter.write(tmp, content);
    if (await this.adapter.exists(p)) await this.adapter.remove(p);
    await this.adapter.rename(tmp, p);
  }

  async clearState(name: string): Promise<void> {
    const p = this.statePath(name);
    if (await this.adapter.exists(p)) await this.adapter.remove(p);
  }
}

export default class GDriveSyncPlugin extends Plugin {
  settings: Settings = DEFAULT_SETTINGS;
  private pollTimer: number | null = null;
  private syncing = false;
  private autoPush = new Debouncer(10_000, () => void this.runSync("push"));
  private sharedAuto = new Debouncer(10_000, () => void this.sharedSync(false));
  private sharedSyncing = false;
  private sharedPollTimer: number | null = null;
  private statusBarEl: HTMLElement | null = null;
  private pendingObserver: MutationObserver | null = null;
  private markingPending = false;
  status: SyncStatus = { ...initialStatus };
  /** Targets whose first-sync prompt was cancelled this session. */
  private firstSyncDeclined = new Set<string>();

  get lang(): Language {
    let locale: string | undefined;
    try {
      locale = typeof getLanguage === "function" ? getLanguage() : undefined;
    } catch {
      locale = undefined;
    }
    return resolveLanguage(this.settings.language, locale);
  }

  get t(): Translator {
    return makeTranslator(this.lang);
  }

  refreshStatusBar(): void {
    if (!this.statusBarEl) return;
    const pending = this.sharedGroups().reduce((n, g) => n + (g.pending ?? []).length, 0);
    this.statusBarEl.setText(statusBarText(this.status, this.t) + (pending ? ` ⚠待確認 ${pending}` : ""));
    this.statusBarEl.setAttr("title", this.t("statusTitle"));
  }

  async refreshConflictCount(): Promise<void> {
    const files = await new VaultLocalStore(this.app, this.manifest.id).list();
    this.status.conflictCount = findConflictPairs(files).length;
    this.refreshStatusBar();
  }

  async onload(): Promise<void> {
    const saved = (await this.loadData()) as unknown as Partial<Settings> | null;
    this.settings = { ...DEFAULT_SETTINGS, ...(saved ?? {}) };
    if (!this.settings.sharedGroups) {
      this.settings.sharedGroups = this.settings.shared
        ? [{ name: "共用", folder: "", ...this.settings.shared }]
        : [];
    }
    this.status.lastSyncAt = this.settings.lastSyncAt ?? 0;
    this.addSettingTab(new SettingTab(this.app, this));
    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass("od-sync-status");
    this.statusBarEl.onClickEvent(() => new StatusModal(this.app, this).open());
    this.refreshStatusBar();
    void this.refreshConflictCount();

    this.addCommand({
      id: "pull-now",
      name: this.t("pullNow"),
      callback: () => void this.runSync("pull", true),
    });
    this.addCommand({
      id: "push-now",
      name: this.t("pushNow"),
      callback: () => void this.runSync("push", true),
    });
    this.addCommand({
      id: "sync-now",
      name: this.t("syncNow"),
      callback: () => void this.runSync("full", true),
    });
    this.addCommand({ id: "tutorial", name: "使用教學", callback: () => new TutorialModal(this.app).open() });
    this.addCommand({ id: "shared-create", name: "共用：建立並邀請", callback: () => void this.sharedCreate() });
    this.addCommand({ id: "shared-join", name: "共用：貼配對碼加入", callback: () => void this.sharedJoin() });
    this.addCommand({ id: "shared-sync", name: "共用：立即同步", callback: () => void this.sharedSync(true) });
    this.addCommand({ id: "shared-apply-pending", name: "共用：套用待確認差異", callback: () => void this.applyPendingDiffs() });
    this.addRibbonIcon("refresh-cw", "OD Sync", () =>
      void this.runSync("full", true),
    );

    this.autoPush.setDelay(this.settings.autoPushDelaySec * 1000);
    this.sharedAuto.setDelay(this.settings.autoPushDelaySec * 1000);
    const scheduleAutoPush = () => {
      // Writes made by a sync itself (personal or shared) must not
      // retrigger auto sync; that ping-pong was the endless-sync loop.
      if (this.syncing || this.sharedSyncing) return;
      if (this.settings.autoPushOnEdit) this.autoPush.schedule();
      if (this.sharedGroups().length) this.sharedAuto.schedule();
    };
    this.registerEvent(this.app.vault.on("modify", scheduleAutoPush));
    this.registerEvent(this.app.vault.on("create", (file) => {
      // Local recreation clears own tombstone for that path.
      if (!this.sharedSyncing) this.recordSharedPath(file.path, false);
      scheduleAutoPush();
    }));
    this.registerEvent(this.app.vault.on("delete", (file) => {
      // Record deletion immediately, not at next push: otherwise a peer
      // syncing in between pushes the file back and it resurrects here.
      this.recordSharedPath(file.path, true);
      scheduleAutoPush();
      // Deletes propagate promptly (2s), not after the edit debounce,
      // so the peer sees the pending-delete marking right away.
      if (this.sharedGroups().length) window.setTimeout(() => void this.sharedSync(false), 2000);
    }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      this.recordSharedPath(oldPath, true);
      if (!this.sharedSyncing) this.recordSharedPath(file.path, false);
      scheduleAutoPush();
    }));

    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.refreshPendingMarks()));
    this.registerEvent(this.app.workspace.on("file-open", () => this.refreshPendingMarks()));
    this.app.workspace.onLayoutReady(() => {
      this.refreshPendingMarks();
      const nav = document.querySelector(".nav-files-container");
      if (nav) {
        this.pendingObserver = new MutationObserver((muts) => {
          if (this.markingPending) return;
          const relevant = muts.some((m) => ![...Array.from(m.addedNodes), ...Array.from(m.removedNodes)].every(
            (n) => n instanceof Element && (n.classList.contains("od-pending-badge") || n.closest(".od-pending-badge") || n.querySelector?.(".od-pending-badge"))));
          if (relevant) this.refreshPendingMarks();
        });
        this.pendingObserver.observe(nav, { childList: true, subtree: true });
      }
    });
    this.restartPolling();
    if (this.sharedGroups().length) {
      const minutes = Math.min(30, Math.max(1, this.settings.pollMinutes));
      this.sharedPollTimer = window.setInterval(() => void this.sharedSync(false), minutes * 60 * 1000);
      this.registerInterval(this.sharedPollTimer);
    }
    if (this.settings.pullOnOpen) {
      // Let the vault finish loading before the first pull.
      this.app.workspace.onLayoutReady(() => {
        void this.runSync("pull");
        if (this.sharedGroups().length) void this.sharedSync(false);
      });
    }
  }

  onunload(): void {
    this.pendingObserver?.disconnect();
    document.querySelectorAll(".od-pending-badge,.od-pending-banner").forEach((e) => e.remove());
    this.autoPush.cancel();
    this.sharedAuto.cancel();
    if (this.sharedPollTimer !== null) window.clearInterval(this.sharedPollTimer);
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
    // Best effort: Obsidian does not wait for async work on close.
    // Anything unfinished is resumed from the journal on next open.
    if (this.settings.pushOnClose) void this.runSync("push");
  }

  restartPolling(): void {
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
    const minutes = Math.min(30, Math.max(1, this.settings.pollMinutes));
    this.pollTimer = window.setInterval(
      () => void this.runSync("pull"),
      minutes * 60 * 1000,
    );
    this.registerInterval(this.pollTimer);
  }

  async runSync(
    mode: "full" | "pull" | "push",
    manual = false,
  ): Promise<void> {
    if (this.syncing) return;
    const t = this.t;
    const targets = this.settings.targets.filter((tg) => {
      if (!tg.enabled || !tg.refreshToken) return false;
      // Google targets may run on the shared one-click client, in which
      // case the target itself holds no client ID.
      return tg.provider === "google-drive"
        ? resolveGoogleCredentials(tg).source !== "none"
        : Boolean(tg.clientId);
    });
    if (targets.length === 0) {
      this.status.phase = "not-signed-in";
      this.refreshStatusBar();
      if (manual) new Notice(t("signInFirst"));
      return;
    }
    this.syncing = true;
    this.status.phase = "syncing";
    this.refreshStatusBar();
    try {
      for (const target of targets) {
        const creds =
          target.provider === "google-drive"
            ? { ...target, ...resolveGoogleCredentials(target) }
            : { ...target };
        const remote: StorageProvider =
          target.provider === "onedrive"
            ? new OneDriveRemoteStore(creds, obsidianHttp)
            : new DriveRemoteStore(creds, obsidianHttp, async (folderId) => {
                target.folderId = folderId;
                await this.saveData(this.settings);
              });
        const engine = new SyncEngine(new VaultLocalStore(this.app, this.manifest.id), remote, {
          targetId: target.id,
          deviceName: this.settings.deviceName,
          includeObsidianDir: this.settings.includeObsidianDir,
          configDir: this.app.vault.configDir,
          mode,
          onWarning: (msg) => new Notice(`OD Sync: ${msg}`),
        });

        // First-sync gate (0.5.0): never touch files on a device that has
        // not synced before until the user sees both counts and confirms.
        // Devices that already have a base manifest (upgrades) pass silently.
        if (!this.settings.firstSyncConfirmed.includes(target.id)) {
          const preview = await engine.preview();
          if (!preview.isFirstSync) {
            this.settings.firstSyncConfirmed.push(target.id);
            await this.saveData(this.settings);
          } else if (preview.localCount === 0 && preview.remoteCount === 0) {
            this.settings.firstSyncConfirmed.push(target.id);
            await this.saveData(this.settings);
          } else {
            if (!manual && this.firstSyncDeclined.has(target.id)) continue;
            const ok = await new FirstSyncModal(
              this.app,
              this,
              target.provider,
              preview,
            ).ask();
            if (!ok) {
              this.firstSyncDeclined.add(target.id);
              new Notice(t("firstSyncCancelled"));
              continue;
            }
            this.settings.firstSyncConfirmed.push(target.id);
            await this.saveData(this.settings);
          }
        }

        const { actions, resumed } = await engine.sync();
        const line = t("syncDone", {
          provider: target.provider,
          mode,
          count: actions.length,
          resumed: resumed ? t("resumedJournal") : "",
        });
        this.status.lastResult = line;
        new Notice(line);
      }
      this.status.phase = "idle";
      this.status.lastError = "";
      this.status.lastSyncAt = Date.now();
      this.settings.lastSyncAt = this.status.lastSyncAt;
      await this.saveData(this.settings);
    } catch (e) {
      this.status.phase = "error";
      this.status.lastError = String(e);
      new Notice(t("syncFailed", { error: String(e) }));
      console.error(e);
    } finally {
      this.syncing = false;
      await this.refreshConflictCount().catch(() => this.refreshStatusBar());
    }
  }


  private googleDrive(): DriveRemoteStore | null {
    const tg = this.settings.targets.find((x) => x.provider === "google-drive" && x.refreshToken);
    if (!tg) { new Notice("OD Sync：請先登入 Google"); return null; }
    return new DriveRemoteStore({ ...tg, ...resolveGoogleCredentials(tg) }, obsidianHttp);
  }
  private ownEmail(): string {
    return this.settings.targets.find((x) => x.provider === "google-drive")?.accountEmail ?? "";
  }
  private recordSharedPath(path: string, deleted: boolean): void {
    let changed = false;
    for (const sh of this.sharedGroups()) {
      const prefix = sh.folder ? sh.folder + "/" : "";
      if (prefix && !path.startsWith(prefix)) continue;
      const rel = prefix ? path.slice(prefix.length) : path;
      if (rel.includes("(衝突副本")) continue;
      if (!isSharedPath(rel, this.app.vault.configDir) && !isSharedBinaryPath(rel, this.app.vault.configDir)) continue;
      const cur = sh.localTombstones ?? [];
      if (deleted && !cur.includes(rel)) { sh.localTombstones = [...cur, rel]; changed = true; }
      if (!deleted && cur.includes(rel)) { sh.localTombstones = cur.filter((x) => x !== rel); changed = true; }
    }
    if (changed) void this.saveData(this.settings);
  }

  sharedGroups(): SharedState[] { return this.settings.sharedGroups ?? []; }
  pairingCodeFor(sh: SharedState): string {
    return encodePairing({ kind: "od-sync-pairing", groupId: sh.groupId, groupName: sh.name ?? "共用", folder: sh.folder ?? "", inviterEmail: this.ownEmail(), inviterName: this.settings.deviceName, actorFileId: sh.ownActorFileId });
  }
  private async collectSharedFiles(folder = ""): Promise<Record<string, string>> {
    const store = new VaultLocalStore(this.app, this.manifest.id);
    const out: Record<string, string> = {};
    for (const path of await store.list()) {
      if (!isSharedPath(path, this.app.vault.configDir)) continue;
      if (path.includes("(衝突副本")) continue;
      if (folder && !path.startsWith(folder + "/")) continue;
      out[folder ? path.slice(folder.length + 1) : path] = new TextDecoder().decode(await store.read(path));
    }
    return out;
  }
  private async collectSharedBinaries(folder = ""): Promise<Record<string, string>> {
    const store = new VaultLocalStore(this.app, this.manifest.id);
    const out: Record<string, string> = {};
    for (const path of await store.list()) {
      if (!isSharedBinaryPath(path, this.app.vault.configDir)) continue;
      if (path.includes("(衝突副本")) continue;
      if (folder && !path.startsWith(folder + "/")) continue;
      const bytes = await store.read(path);
      if (bytes.byteLength > SHARED_MAX_BINARY_BYTES) {
        new Notice(`OD Sync 共用：${path} 超過 10MB，附件未同步`);
        continue;
      }
      let bin = "";
      const chunk = 0x8000;
      for (let i = 0; i < bytes.byteLength; i += chunk) {
        bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      out[folder ? path.slice(folder.length + 1) : path] = btoa(bin);
    }
    return out;
  }
  private async pushOwnActor(drive: DriveRemoteStore, sh: SharedState): Promise<void> {
    const files = await this.collectSharedFiles(sh.folder ?? "");
    const binaries = await this.collectSharedBinaries(sh.folder ?? "");
    // Tombstones persist in every own snapshot until the path is locally
    // recreated. Previously they dropped after one push, so a peer that
    // synced late never saw the deletion and pushed the file back.
    const tombstones = [...new Set([
      ...sh.ownFiles.filter((p) => !(p in files) && !(p in binaries)),
      ...(sh.localTombstones ?? []).filter((p) => !(p in files) && !(p in binaries)),
    ])];
    const bases: Record<string, string> = {};
    for (const [path, content] of Object.entries(files)) {
      let ancestor: string | undefined;
      for (const appliedFiles of Object.values(sh.applied)) {
        if (path in appliedFiles) ancestor = appliedFiles[path];
      }
      if (ancestor === undefined) ancestor = sh.ownContents?.[path];
      if (ancestor !== undefined && ancestor !== content) bases[path] = ancestor;
    }
    const binaryBases: Record<string, string> = {};
    for (const [path, content] of Object.entries(binaries)) {
      let ancestor: string | undefined;
      for (const appliedBin of Object.values(sh.appliedBinaries ?? {})) {
        if (path in appliedBin) ancestor = appliedBin[path];
      }
      if (ancestor === undefined) ancestor = sh.ownBinaries?.[path];
      if (ancestor !== undefined && ancestor !== content) binaryBases[path] = ancestor;
    }
    const sameRecord = (a?: Record<string, string>, b?: Record<string, string>) =>
      a !== undefined && b !== undefined &&
      Object.keys(a).length === Object.keys(b).length &&
      Object.entries(a).every(([k, v]) => b[k] === v);
    const unchanged = sameRecord(sh.ownContents, files) &&
      sameRecord(sh.ownBinaries ?? {}, binaries) &&
      sh.lastPushedTombstones !== undefined &&
      sh.lastPushedTombstones.length === tombstones.length &&
      sh.lastPushedTombstones.every((t) => tombstones.includes(t));
    sh.ownFiles = [...Object.keys(files), ...Object.keys(binaries)];
    sh.localTombstones = tombstones;
    sh.ownContents = files;
    sh.ownBinaries = binaries;
    if (unchanged) {
      // Loop damping: content unchanged -> no upload, no seq bump, so a
      // peer polling sees a stable snapshot and idle sync stays idle.
      await this.saveData(this.settings);
      return;
    }
    await drive.fileActorInOdSyncFolder(sh.ownActorFileId).catch(() => {});
    sh.seq += 1;
    const snap = makeSnapshot(sh.groupId, this.ownEmail(), this.settings.deviceName, sh.seq, files, tombstones, bases, binaries, binaryBases);
    await drive.updateStandalone(sh.ownActorFileId, new TextEncoder().encode(JSON.stringify(snap)));
    sh.lastPushedTombstones = tombstones;
    await this.saveData(this.settings);
  }
  async sharedCreate(existing?: SharedState): Promise<void> {
    const drive = this.googleDrive(); if (!drive) return;
    let sh = existing;
    if (!sh) {
      const name = await new PromptModal(this.app, "共用群組名稱", "群組名稱").ask();
      if (!name?.trim()) return;
      const scope = await new ChoiceModal(this.app, "共用範圍", [["整個 vault", "whole"], ["指定資料夾", "folder"]]).ask();
      if (!scope) return;
      let folder = "";
      if (scope === "folder") {
        const picked = await new PromptModal(this.app, "指定資料夾", "資料夾名稱", name.trim()).ask();
        if (!picked?.trim()) return;
        folder = picked.trim().replace(/^\/+|\/+$/g, "");
      }
      const email = await new PromptModal(this.app, "邀請成員 Gmail", "對方 Gmail").ask();
      if (!email) return;
      const groupId = `g-${Date.now().toString(36)}`;
      const files = await this.collectSharedFiles(folder);
      const snap = makeSnapshot(groupId, this.ownEmail(), this.settings.deviceName, 1, files, []);
      const id = await drive.createStandalone(`od-sync-actor-${groupId}`, new TextEncoder().encode(JSON.stringify(snap)));
      sh = { groupId, name: name.trim(), folder, ownActorFileId: id, seq: 1, members: [], applied: {}, ownFiles: Object.keys(files) };
      this.settings.sharedGroups = [...this.sharedGroups(), sh];
      await drive.shareFile(id, email.trim());
    } else {
      const email = await new PromptModal(this.app, `邀請成員加入「${sh.name ?? "共用"}」`, "對方 Gmail").ask();
      if (!email) return;
      await drive.shareFile(sh.ownActorFileId, email.trim());
    }
    await this.saveData(this.settings);
    const code = this.pairingCodeFor(sh);
    await new PromptModal(this.app, "邀請碼（已複製）", code, code, true).ask();
    new Notice("OD Sync 共用：已建立");
  }
  async sharedJoin(): Promise<void> {
    const drive = this.googleDrive(); if (!drive) return;
    const code = await new PromptModal(this.app, "貼上邀請碼", "odsync-pair:...").ask();
    if (!code) return;
    let pairing; try { pairing = decodePairing(code); } catch { new Notice("OD Sync：邀請碼無效"); return; }
    let sh = this.sharedGroups().find((g) => g.groupId === pairing.groupId);
    if (!sh) {
      const folder = pairing.folder ?? "";
      const files = await this.collectSharedFiles(folder);
      const snap = makeSnapshot(pairing.groupId, this.ownEmail(), this.settings.deviceName, 1, files, []);
      const id = await drive.createStandalone(`od-sync-actor-${pairing.groupId}`, new TextEncoder().encode(JSON.stringify(snap)));
      sh = { groupId: pairing.groupId, name: pairing.groupName ?? "共用", folder, ownActorFileId: id, seq: 1, members: [], applied: {}, ownFiles: Object.keys(files) };
      this.settings.sharedGroups = [...this.sharedGroups(), sh];
    }
    if (!sh.members.some((m) => m.actorFileId === pairing.actorFileId)) {
      sh.members.push({ email: pairing.inviterEmail, name: pairing.inviterName, actorFileId: pairing.actorFileId });
    }
    if (pairing.inviterEmail) await drive.shareFile(sh.ownActorFileId, pairing.inviterEmail);
    await this.saveData(this.settings);
    const expect = encodeURIComponent(this.ownEmail());
    window.open(`https://odsync.cnrstudio.cc/picker.html?expect=${expect}&q=od-sync-actor-${pairing.groupId}`);
    new Notice(`OD Sync 共用「${sh.name}」：請在授權頁勾選對方同步檔`);
    await new PromptModal(this.app, "你的邀請碼（已複製）", this.pairingCodeFor(sh), this.pairingCodeFor(sh), true).ask();
  }
  async sharedSync(manual = false): Promise<void> {
    if (this.sharedSyncing) return;
    const drive = this.googleDrive(); if (!drive) return;
    const groups = this.sharedGroups();
    if (!groups.length) { if (manual) new Notice("OD Sync 共用：尚未加入群組"); return; }
    this.sharedSyncing = true;
    try {
      let applied = 0;
      for (const sh of groups) applied += await this.sharedSyncInner(drive, sh);
      if (manual) new Notice(`OD Sync 共用同步完成：${groups.length} 個群組，套用 ${applied} 項`);
    } finally { this.sharedSyncing = false; this.refreshStatusBar(); this.refreshPendingMarks(); }
  }
  private async sharedSyncInner(drive: DriveRemoteStore, sh: SharedState): Promise<number> {
    const store = new VaultLocalStore(this.app, this.manifest.id);
    const prefix = sh.folder ? sh.folder + "/" : "";
    let applied = 0;
    const memberSnaps: ReturnType<typeof parseSnapshot>[] = [];
    for (const m of sh.members) {
      let snap;
      try {
        snap = parseSnapshot(new TextDecoder().decode(await drive.download(m.actorFileId)));
      } catch (e) {
        new Notice(`OD Sync 共用「${sh.name ?? ""}」：讀不到 ${m.email} 同步檔，請重新授權。${String(e)}`);
        continue;
      }
      if (snap.groupId !== sh.groupId) continue;
      memberSnaps.push(snap);
      const local = { ...(await this.collectSharedFiles(sh.folder ?? "")), ...(await this.collectSharedBinaries(sh.folder ?? "")) };
      const base = sh.applied[m.actorFileId] ?? {};
      const plan = planApply(base, local, snap, sh.localTombstones ?? []);
      // Diff marking: safe additions/updates auto-apply; deletions and
      // conflicts are only marked pending until the user confirms.
      const diff = { added: [] as string[], modified: [] as string[], deleted: [] as string[], conflict: [] as string[] };
      let newPending = 0;
      for (const a of plan) {
        if (a.op === "write") {
          if (local[a.path] === undefined) diff.added.push(a.path); else diff.modified.push(a.path);
          const bytes = a.binary
            ? Uint8Array.from(atob(a.content ?? ""), (c) => c.charCodeAt(0))
            : new TextEncoder().encode(a.content ?? "");
          await store.write(prefix + a.path, bytes); applied++;
        } else {
          if (a.op === "conflict-copy") diff.conflict.push(a.path); else diff.deleted.push(a.path);
          const key = `${a.op}:${a.path}:${m.actorFileId}`;
          sh.pending = sh.pending ?? [];
          if ((sh.dismissedDiffs ?? []).includes(key)) continue;
          if (!sh.pending.some((x) => `${x.op}:${x.path}:${x.actorFileId}` === key)) {
            sh.pending.push({ op: a.op, path: a.path, content: a.content, binary: a.binary, memberEmail: m.email, memberName: snap.memberName || m.name, actorFileId: m.actorFileId });
            newPending++;
          }
        }
      }
      sh.lastDiff = { at: Date.now(), ...diff };
      if (newPending) {
        new Notice(`OD Sync 共用「${sh.name ?? ""}」新增 ${diff.added.length}・修改 ${diff.modified.length}・待確認刪除 ${diff.deleted.length}・衝突 ${diff.conflict.length}`, 15000);
      }
      sh.localTombstones = [...new Set([...(sh.localTombstones ?? []), ...snap.tombstones])];
      sh.applied[m.actorFileId] = snap.files;
      sh.appliedBinaries = sh.appliedBinaries ?? {};
      sh.appliedBinaries[m.actorFileId] = snap.binaries ?? {};
    }
    // Drop obsolete pending deletes (file already gone locally).
    const localNow = { ...(await this.collectSharedFiles(sh.folder ?? "")), ...(await this.collectSharedBinaries(sh.folder ?? "")) };
    sh.pending = (sh.pending ?? []).filter((x) => x.op === "conflict-copy" || localNow[x.path] !== undefined);
    // Tombstone expiry: once every member snapshot no longer contains the
    // path, deletion is fully acknowledged; clear it so recreating the
    // same filename later propagates instead of being blocked forever.
    if (memberSnaps.length && memberSnaps.length === sh.members.length) {
      sh.localTombstones = (sh.localTombstones ?? []).filter((path) =>
        localNow[path] !== undefined ||
        memberSnaps.some((snap) => path in snap.files || path in (snap.binaries ?? {})) ||
        (sh.pending ?? []).some((x) => x.path === path));
    }
    await this.pushOwnActor(drive, sh);
    await this.saveData(this.settings);
    return applied;
  }


  /** Mark pending delete/conflict directly on the note: left icon in file list
   *  beside the filename + banner at top of the open note. */
  refreshPendingMarks(): void {
    if (this.markingPending) return;
    this.markingPending = true;
    try {
      const byPath = new Map<string, PendingDiff[]>();
      for (const sh of this.sharedGroups()) {
        const prefix = sh.folder ? sh.folder + "/" : "";
        for (const item of sh.pending ?? []) {
          const full = prefix + item.path;
          byPath.set(full, [...(byPath.get(full) ?? []), item]);
        }
      }
      document.querySelectorAll(".od-pending-badge").forEach((e) => e.remove());
      document.querySelectorAll<HTMLElement>(".nav-file-title").forEach((el) => {
        const path = el.getAttribute("data-path") ?? "";
        const items = byPath.get(path);
        el.classList.toggle("od-pending-file", Boolean(items));
        if (!items) return;
        const conflict = items.some((x) => x.op === "conflict-copy");
        const badge = el.createSpan({ cls: "od-pending-badge" });
        el.prepend(badge);
        setIcon(badge, conflict ? "cloud-off" : "trash-2");
        badge.setAttr("title", conflict
          ? "不同步：衝突待確認，開啟筆記處理"
          : "待刪除：對方已刪除，開啟筆記確認");
      });
      document.querySelectorAll(".od-pending-banner").forEach((e) => e.remove());
      this.app.workspace.iterateAllLeaves((leaf) => {
        const view = leaf.view as unknown as { file?: { path: string }; contentEl?: HTMLElement };
        const path = view.file?.path;
        if (!path || !view.contentEl) return;
        const items = byPath.get(path);
        if (!items?.length) return;
        const banner = view.contentEl.createDiv({ cls: "od-pending-banner" });
        view.contentEl.prepend(banner);
        for (const item of items) {
          const row = banner.createDiv({ cls: "od-pending-banner-row" });
          row.createSpan({ text: item.op === "conflict-copy"
            ? `⚠ 衝突：${item.memberEmail}`
            : `⚠ 待確認刪除：${item.memberEmail}` });
          const apply = row.createEl("button", { text: "套用", cls: "mod-cta" });
          apply.onClickEvent(() => void this.applyPendingDiffs(item));
          const skip = row.createEl("button", { text: "略過" });
          skip.onClickEvent(() => void this.dismissPendingDiff(item));
        }
      });
    } finally { this.markingPending = false; }
  }

  async applyPendingDiffs(only?: PendingDiff): Promise<void> {
    const store = new VaultLocalStore(this.app, this.manifest.id);
    let done = 0;
    for (const sh of this.sharedGroups()) {
      const prefix = sh.folder ? sh.folder + "/" : "";
      const items = only ? (sh.pending ?? []).filter((x) => x === only) : [...(sh.pending ?? [])];
      for (const item of items) {
        const bytes = item.binary
          ? Uint8Array.from(atob(item.content ?? ""), (c) => c.charCodeAt(0))
          : new TextEncoder().encode(item.content ?? "");
        if (item.op === "conflict-copy") {
          await store.write(prefix + conflictCopyPath(item.path, item.memberName), bytes);
        } else {
          if (item.op === "delete-preserve-copy") {
            await store.write(prefix + conflictCopyPath(item.path, this.settings.deviceName), bytes);
          }
          await store.remove(prefix + item.path);
          sh.localTombstones = [...new Set([...(sh.localTombstones ?? []), item.path])];
        }
        sh.pending = (sh.pending ?? []).filter((x) => x !== item);
        done++;
      }
    }
    await this.saveData(this.settings);
    this.refreshPendingMarks();
    new Notice(`OD Sync 共用：已套用 ${done} 項待確認差異`);
    if (done) void this.sharedSync(false);
  }

  async dismissPendingDiff(item: PendingDiff): Promise<void> {
    for (const sh of this.sharedGroups()) {
      if (!(sh.pending ?? []).includes(item)) continue;
      sh.pending = (sh.pending ?? []).filter((x) => x !== item);
      const key = `${item.op}:${item.path}:${item.actorFileId}`;
      sh.dismissedDiffs = [...new Set([...(sh.dismissedDiffs ?? []), key])];
    }
    await this.saveData(this.settings);
    this.refreshPendingMarks();
    new Notice(`OD Sync 共用：已略過 ${item.path}`);
  }

  /** Apply a conflict resolution choice, then sync so it propagates. */
  async resolveConflict(pair: ConflictPair, choice: ResolutionChoice): Promise<void> {
    const store = new VaultLocalStore(this.app, this.manifest.id);
    for (const step of planResolution(pair, choice)) {
      if (step.op === "write-original-from-copy") {
        await store.write(pair.original, await store.read(pair.copy));
      } else {
        await store.remove(step.path);
      }
    }
    if (choice !== "keep-both") {
      new Notice(this.t("conflictResolved", { path: pair.original }));
      await this.refreshConflictCount();
      void this.runSync("full", true);
    }
  }

}


class PromptModal extends Modal {
  private resolveAsk: ((v: string | null) => void) | null = null;
  constructor(app: App, private title: string, private placeholder: string, private initial = "", private autoCopy = false) { super(app); }
  ask(): Promise<string | null> { return new Promise((r) => { this.resolveAsk = r; this.open(); }); }
  onOpen(): void {
    this.titleEl.setText(this.title);
    const input = this.contentEl.createEl("input", { type: "text", placeholder: this.placeholder, value: this.initial });
    input.addClass("cnr-od-sync-prompt-input");
    input.select();
    if (this.autoCopy && this.initial) void navigator.clipboard.writeText(this.initial).then(() => new Notice("代碼已複製。")).catch(() => {});
    new Setting(this.contentEl).addButton((b) => b.setButtonText("確定").setCta().onClick(() => { this.resolveAsk?.(input.value); this.close(); }))
      .addButton((b) => b.setButtonText("取消").onClick(() => { this.resolveAsk?.(null); this.close(); }));
  }
  onClose(): void { this.contentEl.empty(); }
}

class ChoiceModal extends Modal {
  private resolveAsk: ((v: string | null) => void) | null = null;
  constructor(app: App, private title: string, private options: Array<[string, string]>) { super(app); }
  ask(): Promise<string | null> { return new Promise((r) => { this.resolveAsk = r; this.open(); }); }
  onOpen(): void {
    this.titleEl.setText(this.title);
    const row = new Setting(this.contentEl);
    this.options.forEach(([label, value], i) => {
      row.addButton((b) => {
        b.setButtonText(label).onClick(() => { this.resolveAsk?.(value); this.close(); });
        if (i === 0) b.setCta();
      });
    });
    row.addButton((b) => b.setButtonText("取消").onClick(() => { this.resolveAsk?.(null); this.close(); }));
  }
  onClose(): void { this.contentEl.empty(); }
}

const TUTORIAL_URL = "https://github.com/nxrk1324/obsidian-gdrive-sync/blob/main/docs/%E4%BD%BF%E7%94%A8%E8%AA%92%E6%98%8E.md";

class TutorialModal extends Modal {
  onOpen(): void {
    this.titleEl.setText("使用教學");
    const c = this.contentEl;
    const steps: Array<[string, string]> = [
      ["1. 登入", "設定 → OD Sync → Sign in。小視窗顯示代碼（已自動複製），按「開啟授權頁」貼上代碼，選自己的 Google 帳號按允許。每台裝置做一次。"],
      ["2. 個人同步", "登入後自動同步：開啟拉取、編輯後約 10 秒推送、定時輪詢。手動指令（Ctrl+P）：立即拉取／立即推送／立即同步。"],
      ["3. 建立共用群組", "設定 → OD Sync → 共用群組 → 建立並邀請 → 輸入群組名稱 → 選共用範圍（預設整個 vault，也可指定資料夾）→ 輸入對方 Gmail。邀請碼自動複製，傳給對方。"],
      ["4. 對方加入", "對方：共用群組 → 貼邀請碼加入。授權頁確認顯示自己的 email，勾選同步檔按允許。對方回傳他的邀請碼，你也貼上加入並勾選一次。之後不用再勾。"],
      ["5. 日常使用", "整個 vault 群組：所有筆記圖片自動同步。指定資料夾群組：只同步該資料夾。附件單檔上限 10MB。"],
      ["6. 衝突與刪除", "兩邊同時改同一篇：產生衝突副本，兩份都保留。對方刪了檔案：你的先保留，左邊出現垃圾桶 icon，開啟筆記按「套用」才刪除、「略過」保留。"],
    ];
    for (const [title, body] of steps) {
      c.createEl("h4", { text: title });
      c.createEl("p", { text: body });
    }
    new Setting(c)
      .addButton((b) => b.setButtonText("圖文說明").setCta().onClick(() => window.open(TUTORIAL_URL, "_blank")))
      .addButton((b) => b.setButtonText("關閉").onClick(() => this.close()));
  }
  onClose(): void { this.contentEl.empty(); }
}

class SignInCodeModal extends Modal {
  private statusEl: HTMLElement | null = null;
  constructor(app: App, private plugin: GDriveSyncPlugin, private userCode: string, private verificationUrl: string) { super(app); }
  onOpen(): void {
    const t = this.plugin.t;
    this.titleEl.setText(t("signInCodeTitle"));
    const c = this.contentEl;
    c.createDiv({ cls: "cnr-od-sync-signin-code", text: this.userCode });
    c.createDiv({ cls: "cnr-od-sync-signin-hint", text: t("signInCodeHint") });
    this.statusEl = c.createDiv({ cls: "cnr-od-sync-signin-status", text: t("waitingApproval") });
    // Copy immediately so the user only pastes on the approval page.
    void navigator.clipboard.writeText(this.userCode).catch(() => {});
    new Setting(c)
      .addButton((b) => b.setButtonText(t("openApprovalPage")).setCta().onClick(() => {
        // Ask for a small popup window; the OS/browser may still open a
        // normal tab — window size is ultimately the browser's call.
        window.open(this.verificationUrl, "_blank", "popup,width=520,height=680");
      }))
      .addButton((b) => b.setButtonText(t("copyCodeOpen")).onClick(async () => {
        await navigator.clipboard.writeText(this.userCode).catch(() => {});
        new Notice(t("codeCopied"));
      }));
  }
  setDone(text: string): void {
    this.statusEl?.setText(text);
    window.setTimeout(() => this.close(), 900);
  }
  onClose(): void { this.contentEl.empty(); }
}

class FirstSyncModal extends Modal {
  private resolveAsk: ((ok: boolean) => void) | null = null;
  private answered = false;

  constructor(
    app: App,
    private plugin: GDriveSyncPlugin,
    private provider: string,
    private preview: {
      localCount: number;
      remoteCount: number;
      uploads: number;
      downloads: number;
      conflicts: number;
      deletions: number;
    },
  ) {
    super(app);
  }

  ask(): Promise<boolean> {
    return new Promise((resolve) => {
      this.resolveAsk = resolve;
      this.open();
    });
  }

  onOpen(): void {
    const t = this.plugin.t;
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: t("firstSyncTitle") });
    contentEl.createEl("p", { text: t("firstSyncBody", { provider: this.provider }) });
    contentEl.createEl("p", {
      text: t("firstSyncCounts", {
        remote: this.preview.remoteCount,
        local: this.preview.localCount,
      }),
    });
    contentEl.createEl("p", {
      text: t("firstSyncPlan", {
        upload: this.preview.uploads,
        download: this.preview.downloads,
        conflict: this.preview.conflicts,
        del: this.preview.deletions,
      }),
    });
    const row = contentEl.createDiv({ cls: "cnr-od-sync-button-row" });
    const cancel = row.createEl("button", { text: t("firstSyncCancel") });
    cancel.onclick = () => this.answer(false);
    const confirm = row.createEl("button", {
      text: t("firstSyncConfirm"),
      cls: "mod-cta",
    });
    confirm.onclick = () => this.answer(true);
  }

  private answer(ok: boolean): void {
    this.answered = true;
    this.resolveAsk?.(ok);
    this.close();
  }

  onClose(): void {
    if (!this.answered) this.resolveAsk?.(false);
    this.contentEl.empty();
  }
}

class StatusModal extends Modal {
  constructor(
    app: App,
    private plugin: GDriveSyncPlugin,
  ) {
    super(app);
  }

  async onOpen(): Promise<void> {
    const t = this.plugin.t;
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: t("statusDetailTitle") });
    const st = this.plugin.status;
    contentEl.createEl("p", {
      text:
        st.lastSyncAt > 0
          ? t("lastSync", { time: formatClock(st.lastSyncAt) })
          : t("neverSynced"),
    });
    if (st.lastResult)
      contentEl.createEl("p", { text: t("lastResult", { result: st.lastResult }) });
    if (st.lastError)
      contentEl.createEl("p", { text: t("lastError", { error: st.lastError }) });

    const files = await new VaultLocalStore(this.app, this.plugin.manifest.id).list();
    const pairs = findConflictPairs(files);
    if (pairs.length === 0) {
      contentEl.createEl("p", { text: t("noConflicts") });
    } else {
      contentEl.createEl("p", { text: t("conflictsFound", { count: pairs.length }) });
      for (const pair of pairs) {
        const row = contentEl.createDiv({ cls: "cnr-od-sync-conflict-row" });
        row.createSpan({ text: pair.original });
        const btn = row.createEl("button", { text: t("resolve") });
        btn.onclick = () => {
          this.close();
          new ConflictModal(this.app, this.plugin, pair).open();
        };
      }
    }
    const row = contentEl.createDiv({ cls: "cnr-od-sync-button-row" });
    const syncBtn = row.createEl("button", { text: t("syncNow"), cls: "mod-cta" });
    syncBtn.onclick = () => {
      this.close();
      void this.plugin.runSync("full", true);
    };
    const closeBtn = row.createEl("button", { text: t("close") });
    closeBtn.onclick = () => this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

class ConflictModal extends Modal {
  constructor(
    app: App,
    private plugin: GDriveSyncPlugin,
    private pair: ConflictPair,
  ) {
    super(app);
  }

  async onOpen(): Promise<void> {
    const t = this.plugin.t;
    const { contentEl } = this;
    contentEl.empty();
    this.modalEl.addClass("cnr-od-sync-modal-wide");
    contentEl.createEl("h2", { text: `${t("conflictTitle")}: ${this.pair.original}` });
    contentEl.createEl("p", { text: t("conflictBody") });

    const store = new VaultLocalStore(this.app, this.plugin.manifest.id);
    const pane = async (title: string, path: string): Promise<HTMLElement> => {
      const box = contentEl.createDiv({ cls: "cnr-od-sync-pane" });
      box.createEl("h3", { text: title });
      const pre = box.createEl("pre", { cls: "cnr-od-sync-conflict-pre" });
      try {
        const data = await store.read(path);
        pre.setText(
          isTextPath(path)
            ? new TextDecoder().decode(data)
            : t("binaryNote", { size: data.byteLength }),
        );
      } catch (e) {
        pre.setText(String(e));
      }
      return box;
    };
    const split = contentEl.createDiv({ cls: "cnr-od-sync-split" });
    split.appendChild(await pane(t("conflictMine"), this.pair.original));
    split.appendChild(await pane(t("conflictCopy"), this.pair.copy));

    const row = contentEl.createDiv({ cls: "cnr-od-sync-button-row cnr-od-sync-wrap" });
    const mk = (label: string, choice: ResolutionChoice, cta = false) => {
      const b = row.createEl("button", { text: label, cls: cta ? "mod-cta" : "" });
      b.onclick = async () => {
        this.close();
        await this.plugin.resolveConflict(this.pair, choice);
      };
    };
    mk(t("keepBoth"), "keep-both");
    mk(t("keepCopy"), "keep-copy");
    mk(t("keepMine"), "keep-mine", true);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

class SettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private plugin: GDriveSyncPlugin,
  ) {
    super(app, plugin);
  }

  /** Legacy imperative rendering for Obsidian < 1.13 (display fallback). */
  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    this.renderLanguage(containerEl);
    this.renderTutorial(containerEl);
    this.renderTargets(containerEl);
    this.renderShared(containerEl);
    this.renderGeneral(containerEl);
  }

  /** Re-render after a structural change (language/provider/sign-in). */
  private rerender(): void {
    if (requireApiVersion("1.13.0")) {
      this.update();
    } else {
      this.display();
    }
  }

  /**
   * Declarative settings (Obsidian 1.13+): simple controls bind directly
   * to plugin.settings; the sync-target sections (sign-in wizard, BYOK
   * fields) render imperatively inside one render row. Older Obsidian
   * ignores this and uses display() above.
   */
  getSettingDefinitions(): SettingDefinitionItem[] {
    const t = this.plugin.t;
    return [
      {
        name: t("settingsLanguage"),
        desc: t("settingsLanguageDesc"),
        control: {
          type: "dropdown",
          key: "language",
          options: {
            auto: t("languageAuto"),
            en: "English",
            "zh-TW": "繁體中文",
          },
        },
      },
      {
        name: "使用教學",
        render: (setting) => {
          setting.settingEl.addClass("cnr-od-sync-targets-row");
          const host = setting.settingEl.createDiv({ cls: "cnr-od-sync-targets-host" });
          this.renderTutorial(host);
          return () => { host.remove(); setting.settingEl.removeClass("cnr-od-sync-targets-row"); };
        },
      },
      {
        name: t("syncTargets"),
        render: (setting) => {
          // Render inside the row itself: moving a host out as a sibling
          // put it outside the declarative settings scroll area on
          // Obsidian 1.16 (sign-in section unreachable, no scrollbar).
          setting.settingEl.addClass("cnr-od-sync-targets-row");
          const host = setting.settingEl.createDiv({
            cls: "cnr-od-sync-targets-host",
          });
          this.renderTargets(host);
          return () => {
            host.remove();
            setting.settingEl.removeClass("cnr-od-sync-targets-row");
          };
        },
      },
      {
        name: "共用群組",
        render: (setting) => {
          setting.settingEl.addClass("cnr-od-sync-targets-row");
          const host = setting.settingEl.createDiv({ cls: "cnr-od-sync-targets-host" });
          this.renderShared(host);
          return () => { host.remove(); setting.settingEl.removeClass("cnr-od-sync-targets-row"); };
        },
      },
      {
        name: t("pollInterval"),
        desc: t("pollIntervalDesc"),
        control: { type: "slider", key: "pollMinutes", min: 1, max: 30, step: 1 },
      },
      {
        name: t("deviceName"),
        desc: t("deviceNameDesc"),
        control: { type: "text", key: "deviceName" },
      },
      { name: t("pullOnOpen"), control: { type: "toggle", key: "pullOnOpen" } },
      { name: t("pushOnClose"), control: { type: "toggle", key: "pushOnClose" } },
      {
        name: t("autoPush"),
        desc: t("autoPushDesc"),
        control: { type: "toggle", key: "autoPushOnEdit" },
      },
      {
        name: t("autoPushDelay"),
        control: { type: "slider", key: "autoPushDelaySec", min: 10, max: 300, step: 5 },
      },
      {
        name: t("syncObsidianDir"),
        desc: t("syncObsidianDirDesc"),
        control: { type: "toggle", key: "includeObsidianDir" },
      },
    ];
  }

  getControlValue(key: string): unknown {
    return (this.plugin.settings as unknown as Record<string, unknown>)[key];
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    const s = this.plugin.settings;
    switch (key) {
      case "language":
        s.language = value as LanguageSetting;
        break;
      case "pollMinutes":
        s.pollMinutes = Number(value);
        break;
      case "deviceName":
        s.deviceName = String(value) || "device";
        break;
      case "pullOnOpen":
        s.pullOnOpen = Boolean(value);
        break;
      case "pushOnClose":
        s.pushOnClose = Boolean(value);
        break;
      case "autoPushOnEdit":
        s.autoPushOnEdit = Boolean(value);
        break;
      case "autoPushDelaySec":
        s.autoPushDelaySec = Number(value);
        break;
      case "includeObsidianDir":
        s.includeObsidianDir = Boolean(value);
        break;
      default:
        return;
    }
    await this.plugin.saveData(s);
    if (key === "pollMinutes") this.plugin.restartPolling();
    if (key === "language") {
      this.plugin.refreshStatusBar();
      this.rerender();
    }
  }

  private renderLanguage(containerEl: HTMLElement): void {
    const s = this.plugin.settings;
    const t = this.plugin.t;

    new Setting(containerEl)
      .setName(t("settingsLanguage"))
      .setDesc(t("settingsLanguageDesc"))
      .addDropdown((d) =>
        d
          .addOption("auto", t("languageAuto"))
          .addOption("en", "English")
          .addOption("zh-TW", "繁體中文")
          .setValue(s.language)
          .onChange(async (v) => {
            s.language = v as LanguageSetting;
            await this.plugin.saveData(s);
            this.plugin.refreshStatusBar();
            this.rerender();
          }),
      );

  }

  private renderGeneral(containerEl: HTMLElement): void {
    const s = this.plugin.settings;
    const t = this.plugin.t;

    new Setting(containerEl)
      .setName(t("pollInterval"))
      .setDesc(t("pollIntervalDesc"))
      .addSlider((slider) =>
        slider
          .setLimits(1, 30, 1)
          .setValue(s.pollMinutes)
          .onChange(async (v) => {
            s.pollMinutes = v;
            await this.plugin.saveData(s);
            this.plugin.restartPolling();
          }),
      );

    new Setting(containerEl)
      .setName(t("deviceName"))
      .setDesc(t("deviceNameDesc"))
      .addText((t) =>
        t.setValue(s.deviceName).onChange(async (v) => {
          s.deviceName = v || "device";
          await this.plugin.saveData(s);
        }),
      );

    new Setting(containerEl)
      .setName(t("pullOnOpen"))
      .addToggle((t) =>
        t.setValue(s.pullOnOpen).onChange(async (v) => {
          s.pullOnOpen = v;
          await this.plugin.saveData(s);
        }),
      );
    new Setting(containerEl)
      .setName(t("pushOnClose"))
      .addToggle((t) =>
        t.setValue(s.pushOnClose).onChange(async (v) => {
          s.pushOnClose = v;
          await this.plugin.saveData(s);
        }),
      );
    new Setting(containerEl)
      .setName(t("autoPush"))
      .setDesc(t("autoPushDesc"))
      .addToggle((t) =>
        t.setValue(s.autoPushOnEdit).onChange(async (v) => {
          s.autoPushOnEdit = v;
          await this.plugin.saveData(s);
        }),
      );
    new Setting(containerEl)
      .setName(t("autoPushDelay"))
      .addSlider((slider) =>
        slider
          .setLimits(10, 300, 5)
          .setValue(s.autoPushDelaySec)
          .onChange(async (v) => {
            s.autoPushDelaySec = v;
            await this.plugin.saveData(s);
          }),
      );
    new Setting(containerEl)
      .setName(t("syncObsidianDir"))
      .setDesc(t("syncObsidianDirDesc"))
      .addToggle((t) =>
        t.setValue(s.includeObsidianDir).onChange(async (v) => {
          s.includeObsidianDir = v;
          await this.plugin.saveData(s);
        }),
      );
  }

  private lastSharedRefresh = 0;
  private renderShared(containerEl: HTMLElement): void {
    const plugin = this.plugin;
    // Opening settings pulls latest shared diffs first, so a peer's
    // deletion marking is visible immediately instead of after polling.
    if (plugin.sharedGroups().length && Date.now() - this.lastSharedRefresh > 30000) {
      this.lastSharedRefresh = Date.now();
      void plugin.sharedSync(false).then(() => this.rerender());
    }
    new Setting(containerEl).setName("共用群組").setHeading();
    const groups = plugin.sharedGroups();
    if (!groups.length) {
      new Setting(containerEl)
        .setName("尚未加入任何共用群組")
        .setDesc("建立群組邀請，或貼邀請碼加入");
    }
    for (const sh of groups) {
      const card = containerEl.createDiv({ cls: "cnr-od-sync-card" });
      new Setting(card).setName(`群組：${sh.name ?? "共用"}`).setHeading();
      if ((sh.pending ?? []).length) {
        new Setting(card)
          .setName(`⚠ 待確認刪除／衝突：${(sh.pending ?? []).length} 項`)
          .setDesc((sh.pending ?? []).map((x) => `${x.op === "conflict-copy" ? "衝突" : "刪除"}：${x.path}`).join("；"))
          .addButton((b) => b.setButtonText("全部套用").setCta().onClick(async () => { await plugin.applyPendingDiffs(); this.display(); }));
        for (const item of sh.pending ?? []) {
          const label = item.op === "conflict-copy" ? "衝突" : "刪除";
          new Setting(card)
            .setName(`待確認${label}：${item.path}`)
            .setDesc(`來自 ${item.memberEmail}`)
            .addButton((b) => b.setButtonText("套用").setCta().onClick(async () => { await plugin.applyPendingDiffs(item); this.display(); }))
            .addButton((b) => b.setButtonText("略過").onClick(async () => { await plugin.dismissPendingDiff(item); this.display(); }));
        }
      }
      new Setting(card)
        .setName("共用範圍")
        .setDesc(sh.folder || "整個 vault");
      new Setting(card)
        .setName("成員")
        .setDesc(sh.members.length ? sh.members.map((m) => m.email).join("、") : "尚無成員加入");
      new Setting(card)
        .setName("邀請碼")
        .setDesc("傳給對方貼上加入")
        .addButton((b) => b.setButtonText("複製邀請碼").onClick(async () => {
          await navigator.clipboard.writeText(plugin.pairingCodeFor(sh)).catch(() => {});
          new Notice("OD Sync：邀請碼已複製");
        }))
        .addButton((b) => b.setButtonText("邀請新成員").onClick(() => void plugin.sharedCreate(sh)));
      if (sh.lastDiff) {
        const d = sh.lastDiff;
        new Setting(card)
          .setName("最近差異標記")
          .setDesc(`新增 ${d.added.length}・修改 ${d.modified.length}・刪除 ${d.deleted.length}・衝突 ${d.conflict.length}`);
      }
    }
    new Setting(containerEl)
      .setName("建立新群組／加入群組")
      .addButton((b) => b.setButtonText("建立並邀請").setCta().onClick(() => void plugin.sharedCreate()))
      .addButton((b) => b.setButtonText("貼邀請碼加入").onClick(() => void plugin.sharedJoin()))
      .addButton((b) => b.setButtonText("立即同步").onClick(() => void plugin.sharedSync(true)));
  }

  private renderTutorial(containerEl: HTMLElement): void {
    new Setting(containerEl)
      .setName("使用教學")
      .addButton((b) => b.setButtonText("開啟教學").setCta().onClick(() => new TutorialModal(this.app).open()))
      .addButton((b) => b.setButtonText("圖文說明").onClick(() => window.open(TUTORIAL_URL, "_blank")));
  }

  private renderTargets(containerEl: HTMLElement): void {
    const s = this.plugin.settings;
    const t = this.plugin.t;

    // Single or dual target: each target picks its provider and can be
    // enabled independently (e.g. Google Drive + OneDrive double backup).
    s.targets.forEach((target, idx) => {
      const card = containerEl.createDiv({ cls: "cnr-od-sync-card" });
      const header = new Setting(card)
        .setName(t("syncTarget", { n: idx + 1 }))
        .setHeading();
      header.settingEl.addClass("cnr-od-sync-card-header");
      new Setting(card)
        .setName(t("enabled"))
        .addToggle((t) =>
          t.setValue(target.enabled).onChange(async (v) => {
            target.enabled = v;
            await this.plugin.saveData(s);
          }),
        );
      new Setting(card)
        .setName(t("provider"))
        .addDropdown((d) =>
          d
            .addOption("google-drive", "Google Drive")
            .addOption("onedrive", "OneDrive")
            .setValue(target.provider)
            .onChange(async (v) => {
              target.provider = v as SyncTarget["provider"];
              target.id = v;
              await this.plugin.saveData(s);
              this.rerender();
            }),
        );

      // Default view: one-click sign-in only. BYOK setup (own Google Cloud /
      // Azure app) lives in the Advanced section below.
      const isGoogle = target.provider === "google-drive";
      const resolved = isGoogle ? resolveGoogleCredentials(target) : null;
      const statusEl = card.createDiv({
        cls:
          "cnr-od-sync-status " +
          (target.refreshToken ? "cnr-od-sync-status-ok" : "cnr-od-sync-status-off"),
        text: target.refreshToken
          ? target.accountEmail
            ? t("signedInAs", { email: target.accountEmail })
            : t("signedIn")
          : isGoogle && resolved?.source === "none"
            ? t("notSignedInSharedMissing")
            : t("notSignedIn"),
      });
      const signInSetting = new Setting(card)
        .setName(isGoogle ? t("signInGoogle") : t("signInMicrosoft"))
        .setDesc(
          isGoogle && resolved?.source === "shared"
            ? t("signInGoogleSharedDesc")
            : t("signInDesc"),
        )
        .addButton((b) =>
          b.setButtonText(t("signInButton")).setCta().onClick(async () => {
            const creds = isGoogle
              ? resolveGoogleCredentials(target)
              : { clientId: target.clientId, clientSecret: target.clientSecret, source: "own" as const };
            if (!creds.clientId || (isGoogle && !creds.clientSecret)) {
              new Notice(isGoogle ? t("noClientGoogle") : t("noClientMicrosoft"));
              return;
            }
            b.setDisabled(true);
            let codeModal: SignInCodeModal | null = null;
            try {
              const code = isGoogle
                ? await requestGoogleDeviceCode(creds.clientId, { httpFn: obsidianHttp })
                : await requestMicrosoftDeviceCode(creds.clientId, target.tenant, {
                    httpFn: obsidianHttp,
                  });
              // Modal on top: code auto-copied, browser opens only when the
              // user presses the button (small popup requested).
              codeModal = new SignInCodeModal(this.app, this.plugin, code.userCode, code.verificationUrl);
              codeModal.open();
              target.refreshToken = await pollForRefreshToken(
                target.provider,
                { clientId: creds.clientId, clientSecret: creds.clientSecret, tenant: target.tenant },
                code,
                { httpFn: obsidianHttp },
              );
              if (isGoogle) {
                target.accountEmail = await fetchGoogleAccountEmail(
                  { clientId: creds.clientId, clientSecret: creds.clientSecret },
                  target.refreshToken,
                  { httpFn: obsidianHttp },
                );
              }
              await this.plugin.saveData(s);
              codeModal?.setDone(t("signedInNotice"));
              statusEl.setText(
                target.accountEmail
                  ? t("signedInAs", { email: target.accountEmail })
                  : t("signedInCanSync"),
              );
              new Notice(t("signedInNotice"));
              this.rerender();
            } catch (e) {
              codeModal?.setDone(t("signInFailedStatus", { error: String(e) }));
              statusEl.setText(t("signInFailedStatus", { error: String(e) }));
              new Notice(t("signInFailed", { error: String(e) }));
            } finally {
              b.setDisabled(false);
            }
          }),
        );

      if (target.refreshToken) {
        signInSetting.addButton((b) =>
          b.setButtonText(t("signOut")).onClick(async () => {
            target.refreshToken = "";
            target.accountEmail = "";
            await this.plugin.saveData(s);
            new Notice(t("signedOut"));
            this.rerender();
          }),
        );
      }

      // Drive folder (plain setting, not BYOK).
      if (isGoogle) {
        const zh = this.plugin.lang === "zh-TW";
        new Setting(card)
          .setName(zh ? "Drive 資料夾名稱" : "Drive folder name")
          .setDesc(zh ? "留空自動建立" : "Auto-created if empty")
          .addText((tx) =>
            tx.setValue(target.folderName).onChange(async (v) => {
              target.folderName = v.trim();
              await this.plugin.saveData(s);
            }),
          );
        new Setting(card)
          .setName("Drive folder ID")
          .setDesc(zh ? "留空自動填入" : "Leave empty to auto-fill")
          .addText((tx) =>
            tx.setValue(target.folderId).onChange(async (v) => {
              target.folderId = v.trim();
              await this.plugin.saveData(s);
            }),
          );
      }
    });
  }
}
