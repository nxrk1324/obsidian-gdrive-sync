import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SyncEngine,
  type LocalStore,
  type Manifest,
  type RemoteStore,
} from "../src/engine";
import { makeTranslator, resolveLanguage, translate } from "../src/i18n";
import { initialStatus, statusBarText } from "../src/status";
import {
  findConflictPairs,
  originalPathFor,
  planResolution,
} from "../src/conflicts";

const enc = (s: string) => new TextEncoder().encode(s);

class MockLocal implements LocalStore {
  files = new Map<string, Uint8Array>();
  state = new Map<string, string>();
  async list() { return [...this.files.keys()]; }
  async read(p: string) {
    const f = this.files.get(p);
    if (!f) throw new Error(`missing ${p}`);
    return f;
  }
  async write(p: string, d: Uint8Array) { this.files.set(p, d); }
  async remove(p: string) { this.files.delete(p); }
  async readState(n: string) { return this.state.get(n) ?? null; }
  async writeState(n: string, c: string) { this.state.set(n, c); }
  async clearState(n: string) { this.state.delete(n); }
}

class MockRemote implements RemoteStore {
  readonly kind = "google-drive" as const;
  manifest: Manifest | null = null;
  blobs = new Map<string, Uint8Array>();
  names = new Map<string, string>();
  private seq = 0;
  async getManifest() { return this.manifest ? structuredClone(this.manifest) : null; }
  async putManifest(m: Manifest) { this.manifest = structuredClone(m); }
  async upload(path: string, data: Uint8Array, existingId?: string) {
    const id = existingId ?? `drive-${++this.seq}`;
    this.blobs.set(id, data);
    this.names.set(id, path);
    return id;
  }
  async download(id: string) {
    const b = this.blobs.get(id);
    if (!b) throw new Error(`missing blob ${id}`);
    return b;
  }
  async delete(id: string) { this.blobs.delete(id); this.names.delete(id); }
  async list() {
    return [...this.blobs.keys()].map((id) => ({ id, name: this.names.get(id) ?? id }));
  }
  async metadata(id: string) {
    return this.blobs.has(id) ? { id, name: this.names.get(id) ?? id } : null;
  }
}

function engine(local: MockLocal, remote: MockRemote, device = "A") {
  return new SyncEngine(local, remote, {
    targetId: "google-drive",
    deviceName: device,
    includeObsidianDir: false,
    mode: "full",
    now: () => 1_700_000_000_000,
  });
}

test("preview: first sync counts both sides and changes nothing", async () => {
  const remote = new MockRemote();
  const a = new MockLocal();
  a.files.set("one.md", enc("1"));
  a.files.set("two.md", enc("2"));
  await engine(a, remote, "A").sync(); // cloud now has 2 files

  const b = new MockLocal();
  b.files.set("mine.md", enc("mine"));
  const before = JSON.stringify(remote.manifest);
  const preview = await engine(b, remote, "B").preview();
  assert.equal(preview.isFirstSync, true);
  assert.equal(preview.localCount, 1);
  assert.equal(preview.remoteCount, 2);
  assert.equal(preview.uploads, 1);
  assert.equal(preview.downloads, 2);
  // Read-only: no journal/manifest state, no remote change, no new files.
  assert.equal(b.state.size, 0);
  assert.deepEqual([...b.files.keys()], ["mine.md"]);
  assert.equal(JSON.stringify(remote.manifest), before);
});

test("preview: device with a base manifest is not first sync", async () => {
  const remote = new MockRemote();
  const a = new MockLocal();
  a.files.set("one.md", enc("1"));
  await engine(a, remote).sync();
  const preview = await engine(a, remote).preview();
  assert.equal(preview.isFirstSync, false);
  assert.equal(preview.uploads + preview.downloads, 0);
});

test("i18n: auto follows Obsidian locale, explicit setting wins", () => {
  assert.equal(resolveLanguage("auto", "zh-TW"), "zh-TW");
  assert.equal(resolveLanguage("auto", "en"), "en");
  assert.equal(resolveLanguage("auto", undefined), "en");
  assert.equal(resolveLanguage("en", "zh-TW"), "en");
  assert.equal(resolveLanguage("zh-TW", "en"), "zh-TW");
});

test("i18n: both languages render with params, no missing keys", () => {
  for (const lang of ["en", "zh-TW"] as const) {
    const t = makeTranslator(lang);
    const line = t("firstSyncCounts", { remote: 3, local: 5 });
    assert.match(line, /3/);
    assert.match(line, /5/);
    assert.doesNotMatch(line, /\{\w+\}/);
  }
  assert.equal(translate("en", "syncNow"), "Sync now");
  assert.equal(translate("zh-TW", "syncNow"), "立即同步");
});

test("status bar: syncing > conflicts > error > synced time > idle", () => {
  const t = makeTranslator("en");
  const base = { ...initialStatus };
  assert.equal(statusBarText(base, t), "OD Sync");
  const synced = { ...base, lastSyncAt: new Date(2026, 11, 22, 18, 32).getTime() };
  assert.equal(statusBarText(synced, t), "OD Sync: synced 18:32");
  assert.match(
    statusBarText({ ...synced, phase: "error" as const }, t),
    /error/,
  );
  assert.match(
    statusBarText({ ...synced, phase: "error" as const, conflictCount: 2 }, t),
    /2 conflict/,
  );
  assert.match(
    statusBarText({ ...synced, phase: "syncing" as const, conflictCount: 2 }, t),
    /syncing/,
  );
  const zh = makeTranslator("zh-TW");
  assert.match(statusBarText({ ...base, conflictCount: 1 }, zh), /衝突/);
});

test("conflicts: copies pair back to originals, incl. subfolders", () => {
  assert.equal(originalPathFor("note (衝突副本 B).md"), "note.md");
  assert.equal(originalPathFor("dir/sub/note (衝突副本 iPhone).md"), "dir/sub/note.md");
  assert.equal(originalPathFor("photo (衝突副本 B).png"), "photo.png");
  assert.equal(originalPathFor("plain.md"), null);
  const pairs = findConflictPairs([
    "b.md",
    "b (衝突副本 B).md",
    "a/x (衝突副本 A).md",
    "a/x.md",
  ]);
  assert.deepEqual(pairs, [
    { original: "a/x.md", copy: "a/x (衝突副本 A).md" },
    { original: "b.md", copy: "b (衝突副本 B).md" },
  ]);
});

test("conflicts: resolution plans for keep-mine / keep-copy / keep-both", () => {
  const pair = { original: "note.md", copy: "note (衝突副本 B).md" };
  assert.deepEqual(planResolution(pair, "keep-mine"), [
    { op: "delete-copy", path: pair.copy },
  ]);
  assert.deepEqual(planResolution(pair, "keep-copy"), [
    { op: "write-original-from-copy", path: "note.md" },
    { op: "delete-copy", path: pair.copy },
  ]);
  assert.deepEqual(planResolution(pair, "keep-both"), []);
});
