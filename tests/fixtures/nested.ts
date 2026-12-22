// In check-pr.sh's disposable project this stands in for pull-github.ts. Only
// GitHub is simulated: the PR refs, squash objects, acquisition and seal are real.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadRepos } from "./lib/data.ts";

const cwd = process.env.FIXTURE_ORIGIN!;
const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
function commit(parent: string, who: string, message: string, text: string) {
  writeFileSync(join(cwd, "lines"), text);
  git("add", "lines");
  return git("-c", `user.name=${who}`, "-c", `user.email=${who}@example.invalid`,
    "commit-tree", git("write-tree"), "-p", parent, "-m", message);
}

const repo = loadRepos()[0]!.name;
const base = commit(git("rev-parse", "HEAD"), "ci", "base", "old\nkeep\n");
const first = "child\nintermediate\nkeep\n";
const final = "child\nparent\nkeep\n";
const writer = commit(base, "branch-only", "write", first);
await Bun.write("raw/editor-oid", writer);
const inner = commit(base, "ci", "squash #3", first);
const middle = commit(base, "ci", "squash #2", first);
const head = commit(middle, "ci", "replace one child line", final);
const landing = commit(base, "ci", "squash #1", final);
git("update-ref", "refs/heads/main", landing);
const items = {};
for (const [number, tip, sha] of [[1, head, landing], [2, inner, middle], [3, writer, inner]]) {
  git("update-ref", `refs/pull/${number}/head`, String(tip));
  items[`${repo}#${number}`] = { repo, number, sha, author: "ci", kind: "pr", title: `PR ${number}`,
    state: "landed", at: "2026-01-01T00:00:00Z", endedAt: "2026-01-02T00:00:00Z" };
}
await Bun.write("raw/items.json", JSON.stringify(items));
await Bun.write("raw/logins.json", JSON.stringify({ "ci@example.invalid": "ci" }));
await Bun.write("raw/profiles.json", "{}");
// Two accounts for one reviewer, plus the opener's self-review through
// another account. All three notes are writing; only one is a review pair.
const reviews = ["editor", "editor-work", "ci-alt"].map((login, i) => ({
  kind: "review", login, repo, number: 1, at: `2026-01-01T0${i + 1}:00:00Z`, id: i + 1, chars: 8,
}));
await Bun.write("raw/github.jsonl", reviews.map((r) => JSON.stringify(r)).join("\n") + "\n");
