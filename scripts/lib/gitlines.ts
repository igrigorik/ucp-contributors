// Git's per-file edit coordinates and line origins. No PR or identity policy.
import { git } from "./branchgit.ts";

export type Hit = { sha: string; path: string; line: number };
export type FileDiff = {
  before: string; after: string;
  added: Set<number>; deleted: Set<number>;
  // Coordinates immediately after each edit. Unchanged runs have a constant offset.
  offsets: [number, number][];
  binary: boolean;
};

// -U0 actually changes Myers' edit choices (schema#122: +1024 instead of
// +1031). Keep -U3, read paths from the NUL-framed raw portion, and check both
// hunk lengths. No parsing Git's human-readable rename abbreviations.
export function diff(dir: string, from: string, to: string): Map<string, FileDiff> {
  const result = new Map<string, FileDiff>();
  if (from === to) return result;
  const raw = git(dir, ["diff", "--no-ext-diff", "--no-textconv", "--raw", "-z", "-M", "-U3", "-p", from, to, "--"]);
  if (!raw) return result;
  const sep = raw.indexOf("\0\0");
  if (sep < 0) throw new Error(`Malformed git diff ${from}..${to}`);
  const fields = raw.slice(0, sep).split("\0");
  const patches = raw.slice(sep + 2).split(/^diff --git /m).slice(1);
  let cursor = 0;
  for (let i = 0; i < patches.length; i++) {
    const meta = fields[cursor++];
    if (!meta?.startsWith(":")) throw new Error(`Missing raw record in ${from}..${to}`);
    // One T record (regular file ↔ symlink), two patches: removal then creation.
    const bodies = [patches[i]!];
    if (meta.endsWith(" T")) bodies.push(patches[++i]!);
    const before = fields[cursor++]!;
    const after = / R\d+$/.test(meta) ? fields[cursor++]! : before;
    if (!after || result.has(before) || bodies.some((s) => !s)) throw new Error(`Bad diff path: ${before}`);
    const f: FileDiff = { before, after, added: new Set(), deleted: new Set(), offsets: [],
      binary: bodies.some((s) => /^Binary files .* differ$/m.test(s)) };
    result.set(before, f);
    for (const body of bodies) readHunks(f, body);
  }
  if (cursor !== fields.length) throw new Error(`Missing patch in ${from}..${to}`);
  return result;
}

function readHunks(f: FileDiff, body: string) {
  const { before } = f;
  let old = 0, next = 0, oldEnd = 0, nextEnd = 0;
  for (const line of body.split("\n")) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h) {
      if (old !== oldEnd || next !== nextEnd) throw new Error(`Incomplete hunk in ${before}`);
      old = Number(h[1]) + Number(h[2] === "0");
      next = Number(h[3]) + Number(h[4] === "0");
      oldEnd = old + Number(h[2] ?? 1);
      nextEnd = next + Number(h[4] ?? 1);
    } else if (old && line && !line.startsWith("\\")) {
      if (line[0] === "-") f.deleted.add(old++);
      else if (line[0] === "+") f.added.add(next++);
      else if (line[0] === " ") { old++; next++; continue; }
      else throw new Error(`Unexpected hunk in ${before}`);
      f.offsets.push([old, next - old]);
    }
  }
  if (old !== oldEnd || next !== nextEnd) throw new Error(`Incomplete last hunk in ${before}`);
}

/** Where Git put an unchanged line. Null = deleted, undefined = unmeasurable. */
export function position(f: FileDiff | undefined, line: number): number | null | undefined {
  if (!f) return line;
  if (f.binary) return undefined;
  if (f.deleted.has(line)) return null;
  let lo = 0, hi = f.offsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (f.offsets[mid]![0] <= line) lo = mid + 1;
    else hi = mid;
  }
  return line + (f.offsets[lo - 1]?.[1] ?? 0);
}

export function blame(dir: string, base: string, tip: string, path: string, lines: Set<number>, grafts: string): Map<number, Hit> {
  const args = ["blame", "--incremental", "--no-textconv", "--diff-algorithm=myers", "-S", grafts];
  let start = 0, last = 0;
  for (const line of [...lines].sort((a, b) => a - b)) {
    if (!start || line !== last + 1) {
      if (start) args.push("-L", `${start},${last}`);
      start = line;
    }
    last = line;
  }
  if (start) args.push("-L", `${start},${last}`);
  const out = git(dir, [...args, tip, `^${base}`, "--", path]);
  const hits = new Map<number, Hit>();
  let group: RegExpExecArray | null = null;
  for (const line of out.split("\n")) {
    if (!group) group = /^([0-9a-f]{40}) (\d+) (\d+) (\d+)$/.exec(line);
    else if (line.startsWith("filename ")) {
      const name = line.slice(9);
      // core.quotePath=false leaves UTF-8 literal, but Git still quotes control characters.
      const source = name.startsWith('"') ? JSON.parse(name) as string : name;
      for (let i = 0; i < Number(group[4]); i++) {
        hits.set(Number(group[3]) + i, { sha: group[1]!, path: source, line: Number(group[2]) + i });
      }
      group = null;
    }
  }
  if (hits.size !== lines.size || [...lines].some((i) => !hits.has(i))) throw new Error(`Incomplete blame ${tip} ${path}`);
  return hits;
}
