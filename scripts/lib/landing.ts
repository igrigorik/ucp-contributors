// Acquisition only. Git chooses every edit; neither derivation nor the website
// needs a mirror, a moving ref, or its own notion of equal lines.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "./branchgit.ts";
import type { AvailableBranch, Landing, LineSource } from "./types.ts";
import { blame, diff, position, type Hit } from "./gitlines.ts";

type Side = "added" | "deleted";
type Parents = Map<string, string[]>;
type Changes = (from: string, to: string) => ReturnType<typeof diff>;

// A blame-only parent list, never a change to the mirror. Attach just this
// squash to its pre-squash head so Git follows integration renames too.
// Stop at real merges: ordinary blame silently breaks ties by parent order.
function additions(dir: string, b: AvailableBranch, merges: Parents, grafts: string, path: string, lines: Set<number>) {
  // Converging branches may reach one merge many times. Expand each
  // (edge, file, coordinate) just once, not once per path through the DAG.
  const cache = new Map<string, Map<number, Hit | null>>();
  function segment(tip: string, parent: string, file: string, requested: Set<number>): Map<number, Hit | null> {
    const edge = tip + parent + file;
    if (!cache.has(edge)) cache.set(edge, new Map());
    const resolved = cache.get(edge)!;
    const targets = new Set([...requested].filter((n) => !resolved.has(n)));
    if (!targets.size) return resolved;
    const cuts = [...merges.keys()].filter((sha) => sha !== tip || tip === parent);
    if (tip !== parent) cuts.push(`${tip} ${parent}`);
    writeFileSync(grafts, cuts.length ? cuts.join("\n") + "\n" : "");
    const hits = blame(dir, b.base, tip, file, targets, grafts);
    // null means this parent did not supply the line. Leave contested hits
    // on the merge SHA itself, which cannot receive credit.
    const atMerges = [];
    for (const [n, hit] of hits) {
      if (hit.sha === tip && tip !== parent) resolved.set(n, null);
      else {
        resolved.set(n, hit);
        if (merges.has(hit.sha)) atMerges.push({ n, hit });
      }
    }
    for (const group of Map.groupBy(atMerges, ({ hit }) => hit.sha + hit.path).values()) {
      const { sha, path: mergePath } = group[0]!.hit;
      const coords = new Set(group.map(({ hit }) => hit.line));
      const choices = merges.get(sha)!.map((p) => segment(sha, p, mergePath, coords));
      for (const { n, hit } of group) {
        const origins = choices.map((m) => m.get(hit.line)).filter((v): v is Hit => !!v);
        const first = origins[0];
        if (first && origins.every((v) => v.sha === first.sha && v.line === first.line && v.path === first.path)) {
          resolved.set(n, first);
        }
      }
    }
    return resolved;
  }
  return segment(b.merge, b.head, path, lines);
}

// `blame --reverse` stops at the FIRST removal. If A removes a line, it
// comes back and B removes it again, only B's deletion landed. Start at the
// head and follow absence of this exact base coordinate back through Git's
// snapshot diffs. Stop where it was present in the parent. Require a second
// witness: that commit's own patch must remove that parent coordinate.
function removal(b: AvailableBranch, parentsByCommit: Parents, changes: Changes, path: string, line: number): Hit | undefined {
  const head = b.head;
  if (position(changes(b.base, head).get(path), line) !== null) return;
  // Both parents may inherit the SAME earlier deletion (samples#1).
  // Follow the DAG to convergence rather than voting by parent order.
  const pending = [head], seen = new Set<string>();
  let hit: Hit | undefined;
  while (pending.length) {
    const sha = pending.pop()!;
    if (seen.has(sha)) continue;
    seen.add(sha);
    const parents = parentsByCommit.get(sha);
    if (!parents?.length) return;
    let inherited = false;
    for (const parent of parents) {
      const file = changes(b.base, parent).get(path);
      const prior = position(file, line);
      if (prior === undefined) return;
      if (prior === null) {
        inherited = true;
        pending.push(parent);
      } else if (parents.length === 1) {
        const before = file?.after ?? path;
        if (hit || !changes(parent, sha).get(before)?.deleted.has(prior)) return;
        hit = { sha, path: before, line: prior };
      }
    }
    if (parents.length > 1 && !inherited) return; // removal happened on a merge
  }
  return hit;
}

/** One landing, with caches bounded to that landing. Child hits replace their
 * parent's assignment, never add a second copy of the child diff. */
export function traceLanding(dir: string, root: AvailableBranch, byMerge: Map<string, AvailableBranch>): Landing {
  const scratch = mkdtempSync(join(tmpdir(), "landing-"));
  try {
    return trace(dir, root, byMerge, join(scratch, "parents"));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function trace(dir: string, root: AvailableBranch, byMerge: Map<string, AvailableBranch>, grafts: string): Landing {
  const diffs = new Map<string, ReturnType<typeof diff>>();
  function changes(from: string, to: string) {
    const key = `${from}:${to}`;
    if (!diffs.has(key)) diffs.set(key, diff(dir, from, to));
    return diffs.get(key)!;
  }
  // One set of indexes per PR, shared by both sides of every file.
  const branches = new Map<string, ReturnType<typeof index>>();
  function index(b: AvailableBranch) {
    const parents: Parents = new Map();
    for (const row of git(dir, ["rev-list", "--parents", b.head, `^${b.base}`]).trim().split("\n")) {
      const [oid, ...ps] = row.split(" ");
      if (oid) parents.set(oid, ps);
    }
    const before = changes(b.base, b.merge);
    const after = new Map([...before.values()].map((f) => [f.after, f]));
    const eligible = new Set(b.commits.filter((c) => !c.replay).map((c) => c.sha));
    const merges = new Map([...parents].filter(([, ps]) => ps.length > 1));
    return { parents, merges, before, after, eligible };
  }

  const sources = new Map<string, LineSource>();
  const result: Landing = { added: 0, deleted: 0, sources: [] };
  type Task = { b: AvailableBranch; path: string; side: Side; lines: Set<number>; via: number[] };
  const work: Task[] = [];
  for (const f of changes(root.base, root.merge).values()) {
    for (const side of ["added", "deleted"] as const) {
      result[side] += f[side].size;
      if (f[side].size) work.push({ b: root, path: side === "added" ? f.after : f.before, side, lines: f[side], via: [] });
    }
  }
  while (work.length) {
    const { b, path, lines, side, via } = work.pop()!;
    if (!branches.has(b.merge)) branches.set(b.merge, index(b));
    const { parents, merges, before, after, eligible } = branches.get(b.merge)!;
    const file = (side === "added" ? after : before).get(path);
    const targets = new Set([...lines].filter((n) => file?.[side].has(n)));
    const hits = side === "added" ? additions(dir, b, merges, grafts, path, targets) : undefined;
    const children = new Map<string, Task>();
    for (const n of lines) {
      const hit = hits ? hits.get(n) : targets.has(n) && removal(b, parents, changes, path, n);
      const source = hit && eligible.has(hit.sha) ? hit.sha : null;
      const child = source && source !== b.merge ? byMerge.get(source) : undefined;
      if (hit && child) {
        if (child === root || via.includes(child.number)) throw new Error(`Cycle at PR #${child.number}`);
        const key = `${child.number}:${hit.path}`;
        if (!children.has(key)) children.set(key, { b: child, path: hit.path, side, lines: new Set(), via: [...via, child.number] });
        children.get(key)!.lines.add(hit.line);
      } else {
        const key = `${via.join(",")}:${source}`;
        if (!sources.has(key)) sources.set(key, { via, source, added: 0, deleted: 0 });
        sources.get(key)![side]++;
      }
    }
    for (const task of children.values()) work.push(task);
  }
  result.sources = [...sources.values()];
  for (const side of ["added", "deleted"] as const) {
    if (result[side] !== result.sources.reduce((n, s) => n + s[side], 0)) throw new Error(`Lost ${side} lines on #${root.number}`);
  }
  return result;
}
