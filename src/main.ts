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
import { resolveGoogleCredentials, hasSharedGoogleClient } from "./shared-client";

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
    const dir = path.slice(0, path.lastIndexOf("/"));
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
  private statusBarEl: HTMLElement | null = null;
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
    this.statusBarEl.setText(statusBarText(this.status, this.t));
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
    this.addRibbonIcon("refresh-cw", "OD Sync", () =>
      void this.runSync("full", true),
    );

    this.autoPush.setDelay(this.settings.autoPushDelaySec * 1000);
    const scheduleAutoPush = () => {
      if (this.settings.autoPushOnEdit && !this.syncing) this.autoPush.schedule();
    };
    this.registerEvent(this.app.vault.on("modify", scheduleAutoPush));
    this.registerEvent(this.app.vault.on("create", scheduleAutoPush));
    this.registerEvent(this.app.vault.on("delete", scheduleAutoPush));
    this.registerEvent(this.app.vault.on("rename", scheduleAutoPush));

    this.restartPolling();
    if (this.settings.pullOnOpen) {
      // Let the vault finish loading before the first pull.
      this.app.workspace.onLayoutReady(() => void this.runSync("pull"));
    }
  }

  onunload(): void {
    this.autoPush.cancel();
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
    this.renderTargets(containerEl);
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

  private renderGeneral(containerEl: HTMLElement): void {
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
            try {
              const code = isGoogle
                ? await requestGoogleDeviceCode(creds.clientId, { httpFn: obsidianHttp })
                : await requestMicrosoftDeviceCode(creds.clientId, target.tenant, {
                    httpFn: obsidianHttp,
                  });
              statusEl.empty();
              statusEl.appendText(t("enterCodeAt", { url: code.verificationUrl }));
              statusEl.createEl("strong", { cls: "cnr-od-sync-code", text: code.userCode });
              const copyBtn = statusEl.createEl("button", {
                cls: "cnr-od-sync-copy-btn",
                text: t("copyCodeOpen"),
              });
              copyBtn.onclick = async () => {
                await navigator.clipboard.writeText(code.userCode).catch(() => {});
                new Notice(t("codeCopied"));
              };
              // Open the verification page exactly once.
              window.open(code.verificationUrl, "_blank");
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
              statusEl.setText(
                target.accountEmail
                  ? t("signedInAs", { email: target.accountEmail })
                  : t("signedInCanSync"),
              );
              new Notice(t("signedInNotice"));
              this.rerender();
            } catch (e) {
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

      // Advanced (BYOK): own OAuth client, wizard steps, manual fields.
      const advanced = card.createEl("details", { cls: "cnr-od-sync-advanced" });
      advanced.createEl("summary", {
        text: isGoogle ? t("advancedGoogle") : t("advancedMicrosoft"),
      });
      if (isGoogle) {
        new Setting(advanced)
          .setName(t("useOwnClient"))
          .setDesc(
            hasSharedGoogleClient() ? t("useOwnClientDesc") : t("useOwnClientDescNoShared"),
          )
          .addToggle((t) =>
            t.setValue(resolved?.source === "own").onChange(async (v) => {
              target.useOwnClient = v;
              await this.plugin.saveData(s);
              this.rerender();
            }),
          );
      }
      const steps = advanced.createDiv({ cls: "cnr-od-sync-steps" });
      const step = (text: string, href?: string, linkText?: string) => {
        const li = steps.createDiv({ cls: "cnr-od-sync-step", text });
        if (href) {
          li.appendText(" ");
          li.createEl("a", { text: linkText ?? t("open"), href });
        }
      };
      const zh = this.plugin.lang === "zh-TW";
      if (isGoogle) {
        step(zh ? "步驟 1：建立 Google Cloud 專案（一次即可）。" : "Step 1: Create a Google Cloud project (once).", "https://console.cloud.google.com/projectcreate", zh ? "建立專案" : "Create project");
        step(zh ? "步驟 2：啟用 Google Drive API。" : "Step 2: Enable the Google Drive API.", "https://console.cloud.google.com/apis/library/drive.googleapis.com", zh ? "啟用 Drive API" : "Enable Drive API");
        step(zh ? "步驟 3：OAuth 同意畫面選 External、加入 drive.file scope，並 Publish app（Production），登入才不會 7 天過期。" : "Step 3: OAuth consent screen: External, add scope drive.file, then Publish app (Production) so sign-in does not expire in 7 days.", "https://console.cloud.google.com/auth/overview", zh ? "同意畫面" : "Consent screen");
        step(zh ? "步驟 4：建立類型為「TVs and Limited Input devices」的 OAuth client，把 Client ID 與 secret 貼到下方。" : "Step 4: Create an OAuth client of type \"TVs and Limited Input devices\", paste its Client ID and secret below.", "https://console.cloud.google.com/auth/clients", zh ? "建立 client" : "Create client");
        step(zh ? "步驟 5：按上方 Sign in with Google，輸入顯示的代碼，完成。" : "Step 5: Press Sign in with Google above, enter the code shown, done.");
      } else {
        step(zh ? "步驟 1：註冊 Azure 應用程式（個人＋組織帳戶）。" : "Step 1: Register an Azure app (personal + work accounts).", "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade", zh ? "應用程式註冊" : "App registrations");
        step(zh ? "步驟 2：API 權限加入 Microsoft Graph Files.ReadWrite.AppFolder + offline_access；Authentication 開啟 Allow public client flows。" : "Step 2: API permissions: add Microsoft Graph Files.ReadWrite.AppFolder + offline_access. Authentication: enable \"Allow public client flows\".");
        step(zh ? "步驟 3：把 Application (client) ID 貼到下方（不用 secret）。" : "Step 3: Paste the Application (client) ID below (no secret needed).");
        step(zh ? "步驟 4：按上方 Sign in with Microsoft，輸入顯示的代碼，完成。" : "Step 4: Press Sign in with Microsoft above, enter the code shown, done.");
      }
      const textField = (
        name: string,
        desc: string,
        key: "clientId" | "clientSecret" | "refreshToken" | "folderName" | "folderId" | "tenant",
        password = false,
      ) => {
        new Setting(advanced)
          .setName(name)
          .setDesc(desc)
          .addText((t) => {
            t.setValue(target[key]).onChange(async (v) => {
              target[key] = v.trim();
              await this.plugin.saveData(s);
            });
            if (password) t.inputEl.type = "password";
          });
      };
      textField("Client ID", zh ? "來自你自己的 Google Cloud / Azure 應用程式。" : "From your own Google Cloud / Azure app.", "clientId");
      textField("Client secret", zh ? "只存在本機 vault 的 data.json。" : "Stored only in this vault's data.json.", "clientSecret", true);
      textField("Refresh token", zh ? "進階備援。一般由上方 Sign in 自動填入。" : "Advanced fallback. Normally filled automatically by Sign in above.", "refreshToken", true);
      if (isGoogle) {
        textField(zh ? "Drive 資料夾名稱" : "Drive folder name", zh ? "folder ID 為空時首次同步自動建立。" : "Created on first sync if folder ID is empty.", "folderName");
        textField("Drive folder ID", zh ? "留空自動建立；首次同步後自動填入。" : "Leave empty to auto-create; filled in after first sync.", "folderId");
      } else {
        textField("Tenant", zh ? "common（個人＋工作）或 consumers（純個人）。檔案存在 app folder。" : "common (personal+work) or consumers (personal). Files go to the app folder.", "tenant");
      }
    });
  }
}
