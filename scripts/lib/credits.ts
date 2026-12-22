// Offline: follow only the sealed PR graph, never a local ref. The Git walk
// measures edits, not people: changing a contributor alias needs no new fetch.
import { carriers, isAvailable } from "./branches.ts";
import type { BranchRecord, Commit } from "./types.ts";

export type Lines = { added: number; deleted: number };
export type Receipt = {
  writers: [string, number, number][];
  unresolved: Lines;
  unlinked: Lines;
  components: number[];
};
export const zeroLines = (): Lines => ({ added: 0, deleted: 0 });
export function addLines(to: Lines, from: Lines) {
  to.added += from.added;
  to.deleted += from.deleted;
}

/** Match one main delivery to exactly one counted commit. A component's
 * own diff is not a second event, even when it has several carriers. */
export function receipts(commits: Commit[], records: BranchRecord[], person: (email: string) => string | undefined) {
  const spine = new Map(commits.map((c) => [`${c.repo}:${c.sha}`, c]));
  if (spine.size !== commits.length) throw new Error("ambiguous abbreviated commit id");
  const result = new Map<Commit, { key: string; receipt: Receipt }>();
  const available = records.filter(isAvailable);
  for (const repo of new Set(available.map((b) => b.repo))) {
    const rows = available.filter((b) => b.repo === repo);
    const via = carriers(rows);
    const squashes = new Set(rows.map((b) => b.merge));
    const byNumber = new Map(rows.map((b) => [b.number, b]));
    for (const b of rows) {
      const key = `${repo}#${b.number}`;
      const commit = spine.get(`${repo}:${b.merge.slice(0, 12)}`);
      if (via.get(b.merge) !== (b.dest === "component" ? b.via : undefined)) throw new Error(`${key}: incorrect carrier`);
      if (b.dest !== "main") {
        if (commit || b.landing) throw new Error(`${key}: non-delivery carries a landing`);
        continue;
      }
      const landing = b.landing;
      if (!commit || !landing || result.has(commit)) throw new Error(`${key}: missing or duplicate landing; re-run acquire`);
      const total = zeroLines();
      const writers = new Map<string, Lines>();
      const components = new Set<number>();
      const unresolved = zeroLines(), unlinked = zeroLines();
      for (const s of landing.sources) {
        if (![s.added, s.deleted].every((n) => Number.isSafeInteger(n) && n >= 0) || !(s.added || s.deleted)) {
          throw new Error(`${key}: invalid source counts`);
        }
        addLines(total, s);
        const routes = [s.via, ...(s.alternatives ?? [])];
        if (s.alternatives && (!s.source || !s.alternatives.length ||
            new Set(routes.map((r) => r.join(","))).size !== routes.length)) {
          throw new Error(`${key}: invalid alternative source paths`);
        }
        let email: string | undefined;
        for (const route of routes) {
          let branch = b;
          const seen = new Set([b.number]);
          for (const number of route) {
            const child = byNumber.get(number);
            if (!child || seen.has(number) || !branch.commits.some((c) => c.sha === child.merge && !c.replay)) {
              throw new Error(`${key}: invalid source path via #${number}`);
            }
            seen.add(number);
            components.add(number);
            branch = child;
          }
          if (s.source === null) continue;
          const source = branch.commits.find((c) => c.sha === s.source && !c.replay);
          if (!source) throw new Error(`${key}: source is not an eligible branch commit`);
          if (source.sha !== branch.merge && squashes.has(source.sha)) {
            throw new Error(`${key}: source stops at a nested squash`);
          }
          if (email !== undefined && email !== source.email) throw new Error(`${key}: inconsistent source author`);
          email = source.email;
        }
        if (email === undefined) { addLines(unresolved, s); continue; }
        const pid = person(email);
        if (!pid) { addLines(unlinked, s); continue; }
        if (!writers.has(pid)) writers.set(pid, zeroLines());
        addLines(writers.get(pid)!, s);
      }
      for (const side of ["added", "deleted"] as const) {
        if (total[side] !== commit[side] || total[side] !== landing[side]) {
          throw new Error(`${key}: ${side} mismatch: attributed ${total[side]}, diff ${landing[side]}, spine ${commit[side]}`);
        }
      }
      const receipt: Receipt = { unresolved, unlinked, components: [...components].sort((a, b) => a - b),
        writers: [...writers].map(([pid, n]) => [pid, n.added, n.deleted]) };
      result.set(commit, { key, receipt });
    }
  }
  return result;
}
