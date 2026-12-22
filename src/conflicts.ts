// Conflict-copy pairing + resolution planning (pure, unit-testable).
// The engine names copies "name (衝突副本 device).ext"; here we pair each
// copy back to its original file so the UI can show them side by side.

const CONFLICT_RE = /^(.*) \(衝突副本 [^)]+\)(\.[^.]+)?$/;

export interface ConflictPair {
  /** Original vault path (this device's version). */
  original: string;
  /** Conflict copy vault path (the other version). */
  copy: string;
}

export function originalPathFor(copyPath: string): string | null {
  const slash = copyPath.lastIndexOf("/");
  const dir = slash >= 0 ? copyPath.slice(0, slash + 1) : "";
  const base = slash >= 0 ? copyPath.slice(slash + 1) : copyPath;
  const m = CONFLICT_RE.exec(base);
  if (!m) return null;
  return `${dir}${m[1]}${m[2] ?? ""}`;
}

/** Pair every conflict copy in `paths` with its original, sorted by path. */
export function findConflictPairs(paths: Iterable<string>): ConflictPair[] {
  const pairs: ConflictPair[] = [];
  for (const p of paths) {
    const original = originalPathFor(p);
    if (original !== null) pairs.push({ original, copy: p });
  }
  return pairs.sort((a, b) => a.original.localeCompare(b.original));
}

export type ResolutionChoice = "keep-mine" | "keep-copy" | "keep-both";

export interface ResolutionStep {
  op: "write-original-from-copy" | "delete-copy";
  path: string;
}

/**
 * Steps to apply a resolution. keep-both changes nothing (decide later);
 * the deletion of the copy is tombstoned by the next sync either way.
 */
export function planResolution(
  pair: ConflictPair,
  choice: ResolutionChoice,
): ResolutionStep[] {
  switch (choice) {
    case "keep-mine":
      return [{ op: "delete-copy", path: pair.copy }];
    case "keep-copy":
      return [
        { op: "write-original-from-copy", path: pair.original },
        { op: "delete-copy", path: pair.copy },
      ];
    case "keep-both":
      return [];
  }
}
