// Shared-vault mode (方案1): each member owns one actor file in their own
// Drive, writes only their own snapshot, reads other members' snapshots
// after one-time Picker authorization. Pure logic here; Drive I/O in drive.ts,
// vault I/O in main.ts. MVP scope: Markdown/text files only, attachments are
// explicitly excluded (see 共用模式設計.md §2, pending attachment decision).

export interface ActorSnapshot {
  kind: "od-sync-actor";
  version: 1;
  groupId: string;
  memberEmail: string;
  memberName: string;
  seq: number;
  updatedAt: number;
  /** path -> content. Full snapshot; oplog compaction is a later step. */
  files: Record<string, string>;
  /** path -> common-ancestor content this member edited from, for files
   *  changed vs that ancestor. Lets the originator of a file apply a
   *  member's edit three-way even though its last-applied base for that
   *  member never contained the file. */
  bases?: Record<string, string>;
  /** Paths this member deleted; propagated only when safe (see planApply). */
  tombstones: string[];
  /** path -> base64 content for binary attachments. */
  binaries?: Record<string, string>;
  binaryBases?: Record<string, string>;
}

export interface ApplyAction {
  op: "write" | "delete" | "conflict-copy" | "delete-preserve-copy";
  path: string;
  content?: string;
  binary?: boolean;
}

export const SHARED_BINARY_EXT = /\.(png|jpe?g|gif|webp|svg|pdf|mp3|wav|m4a|mp4|mov|zip)$/i;
export const SHARED_MAX_BINARY_BYTES = 10 * 1024 * 1024;
export function isSharedPath(path: string, configDir: string): boolean {
  if (path.startsWith(configDir + "/")) return false;
  return /\.(md|txt)$/i.test(path);
}
export function isSharedBinaryPath(path: string, configDir: string): boolean {
  if (path.startsWith(configDir + "/")) return false;
  return SHARED_BINARY_EXT.test(path);
}

export function makeSnapshot(
  groupId: string,
  memberEmail: string,
  memberName: string,
  seq: number,
  files: Record<string, string>,
  tombstones: string[],
  bases: Record<string, string> = {},
  binaries: Record<string, string> = {},
  binaryBases: Record<string, string> = {},
): ActorSnapshot {
  return {
    kind: "od-sync-actor",
    version: 1,
    groupId,
    memberEmail,
    memberName,
    seq,
    updatedAt: Date.now(),
    files,
    bases,
    tombstones,
    binaries,
    binaryBases,
  };
}

export function parseSnapshot(text: string): ActorSnapshot {
  const obj = JSON.parse(text) as ActorSnapshot;
  if (obj.kind !== "od-sync-actor" || obj.version !== 1) {
    throw new Error("not an OD Sync actor file");
  }
  return obj;
}

/**
 * Plan applying a remote member snapshot to local files.
 * base = that member's snapshot as last applied (path -> content).
 * Rules (never silently overwrite, never silently delete):
 * - remote changed, local == base (or absent): write remote.
 * - remote changed, local also changed vs base and differs from remote:
 *   conflict-copy with remote content; local original untouched.
 * - remote tombstone: authoritative delete (incl. originator with no
 *   base entry); local modification preserved as conflict copy only.
 * - localDeleted paths: never written back from any peer snapshot.
 * - remote unchanged: nothing, even if local changed (local change will
 *   go out through own actor file).
 */
export function planApply(
  base: Record<string, string>,
  local: Record<string, string>,
  remote: ActorSnapshot,
  localDeleted: string[] = [],
): ApplyAction[] {
  const actions: ApplyAction[] = [];
  for (const [path, content] of Object.entries(remote.files)) {
    // Deletion is authoritative: a path this member deleted never comes
    // back from a stale peer snapshot, even if the peer edited it after.
    if (localDeleted.includes(path)) continue;
    if (base[path] === content) {
      // Self-heal: remote unchanged but local copy missing (e.g. removed by
      // personal-mode pull) -> restore, unless this member deleted it
      // themselves (localDeleted), in which case deletion must stick.
      if (local[path] === undefined && !localDeleted.includes(path)) {
        actions.push({ op: "write", path, content });
      }
      continue;
    }
    if (local[path] === content) continue;
    const ancestor = remote.bases?.[path] ?? base[path];
    if (local[path] === undefined || local[path] === ancestor) {
      actions.push({ op: "write", path, content });
    } else {
      actions.push({ op: "conflict-copy", path, content });
    }
  }
  for (const [path, content] of Object.entries(remote.binaries ?? {})) {
    const b = remote.binaryBases?.[path];
    if (local[path] === content) continue;
    if (localDeleted.includes(path)) continue;
    if (local[path] === undefined || local[path] === b) {
      actions.push({ op: "write", path, content, binary: true });
    } else if (b !== undefined || local[path] !== undefined) {
      // Only conflict-copy when we can tell both sides diverged; a binary
      // with no recorded ancestor and different local bytes is a conflict.
      actions.push({ op: "conflict-copy", path, content, binary: true });
    }
  }
  for (const path of remote.tombstones) {
    if (local[path] === undefined) continue;
    const binary = SHARED_BINARY_EXT.test(path);
    if (base[path] !== undefined && local[path] !== base[path]) {
      // Deleted remotely but modified locally: deletion wins for the
      // original path (no resurrection), local edit preserved as a
      // conflict copy which is excluded from shared sync.
      actions.push({ op: "delete-preserve-copy", path, content: local[path], binary });
    } else {
      // Includes base===undefined: the originator of a file has no base
      // entry in the deleter's snapshot, but the tombstone still applies.
      actions.push({ op: "delete", path, binary });
    }
  }
  return actions;
}

export function conflictCopyPath(path: string, memberName: string): string {
  const safe = memberName.replace(/[\\/:*?"<>|]/g, "-") || "member";
  return path.replace(/(\.[^.]+)$/, ` (衝突副本 ${safe})$1`);
}

export interface PairingInfo {
  kind: "od-sync-pairing";
  groupId: string;
  groupName?: string;
  folder?: string;
  inviterEmail: string;
  inviterName: string;
  actorFileId: string;
}

export function encodePairing(p: PairingInfo): string {
  return "odsync-pair:" + btoa(unescape(encodeURIComponent(JSON.stringify(p))));
}

export function decodePairing(text: string): PairingInfo {
  const raw = text.trim().replace(/^odsync-pair:/, "");
  const obj = JSON.parse(decodeURIComponent(escape(atob(raw)))) as PairingInfo;
  if (obj.kind !== "od-sync-pairing") throw new Error("invalid pairing code");
  return obj;
}
