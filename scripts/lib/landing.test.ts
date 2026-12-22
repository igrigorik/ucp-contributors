import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { branchCommits, git } from "./branchgit.ts";
import { carriers, type AvailableBranch } from "./branches.ts";
import { receipts } from "./credits.ts";
import type { Commit } from "./types.ts";
import { traceLanding } from "./landing.ts";

// These fixtures spawn real Git processes. Keep the larger budget local to
// this file: the six-layer history alone takes dozens of separate Git calls.
const history = (name: string, run: () => void) => test(name, run, 30_000);
let dir: string;
const run = (...args: string[]) => git(dir, args).trim();
const rows = new Map<string, AvailableBranch>();
beforeEach(() => {
  rows.clear();
  dir = mkdtempSync(join(tmpdir(), "landing-"));
  run("init", "-q", "-b", "main");
  run("config", "user.name", "Test");
  run("config", "user.email", "test@example.invalid");
  run("config", "commit.gpgsign", "false");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function commit(who: string, content: string, file = "text") {
  writeFileSync(join(dir, file), content);
  run("add", "-A");
  run("commit", "--allow-empty", "-qm", who, "--author", `${who} <${who}@example.invalid>`);
  return run("rev-parse", "HEAD");
}
function squash(number: number, base: string, head: string, content: string, file = "text"): AvailableBranch {
  run("checkout", "-q", "--detach", base);
  const merge = commit(`Opener${number}`, content, file);
  const b: AvailableBranch = { number, repo: "sample", status: "available", merge, head, base,
    dest: number === 1 ? "main" : "unreachable", via: null, commits: branchCommits(dir, number, base, head) };
  rows.set(merge, b);
  return b;
}

history("900 additions, 800 rewritten before landing; a child removal of unlanded text does not count", () => {
  const base = commit("Base", "");
  const original = Array.from({ length: 900 }, (_, i) => `A${i}\n`);
  const text = original.map((s, i) => i < 100 ? s : `B${i}\n`).join("");
  const a = commit("A", original.join(""));
  const b = commit("B", text);
  const child = squash(2, a, b, text);
  const outer = squash(1, base, child.merge, text);
  const result = traceLanding(dir, outer, rows);
  expect(result.added).toBe(900);
  expect(result.deleted).toBe(0);
  expect(result.sources).toContainEqual({ via: [], source: a, added: 100, deleted: 0 });
  expect(result.sources).toContainEqual({ via: [2], source: b, added: 800, deleted: 0 });
});

history("sibling squashes keep their own paths when only part of the first survives", () => {
  const base = commit("Base", "a\nb\nc\n");
  const left = commit("Left", "A\nB\nc\n");
  const first = squash(2, base, left, "A\nB\nc\n");
  const right = commit("Right", "A\nnew\nC\n");
  const second = squash(3, first.merge, right, "A\nnew\nC\n");
  const outer = squash(1, base, second.merge, "A\nnew\nC\n");
  const result = traceLanding(dir, outer, rows);
  // Right replaces B (not in the landing base), so Left still removed b.
  expect(result.sources).toContainEqual({ via: [2], source: left, added: 1, deleted: 2 });
  expect(result.sources).toContainEqual({ via: [3], source: right, added: 2, deleted: 1 });
  expect(result.sources).toHaveLength(2);
});

history("a rewrite travels through arbitrarily nested squashes, in both directions", () => {
  const base = commit("Base", "old\nkeep\n");
  const text = "new\nkeep\n";
  const writer = commit("Writer", text);
  let tip = writer;
  for (let n = 6; n >= 1; n--) tip = squash(n, base, tip, text).merge;
  const via = carriers([...rows.values()]);
  for (const row of rows.values()) if (row.number > 1) expect(via.get(row.merge)).toBe(row.number - 1);
  const root = rows.get(tip)!;
  root.landing = traceLanding(dir, root, rows);
  expect(root.landing).toEqual({ added: 1, deleted: 1,
    sources: [{ via: [2, 3, 4, 5, 6], source: writer, added: 1, deleted: 1 }] });
  for (const r of rows.values()) {
    if (r !== root) { r.dest = "component"; r.via = via.get(r.merge)!; }
  }
  const c: Commit = { repo: root.repo, sha: tip.slice(0, 12), added: 1, deleted: 1, files: 1,
    date: "2026-12-01", email: "opener@example.invalid", name: "Opener", subject: "squash" };
  const credit = () => receipts([c], [...rows.values()], (email) => email.split("@")[0]);
  expect(credit().get(c)?.receipt.writers).toEqual([["writer", 1, 1]]);
  expect(receipts([c], [...rows.values()], () => undefined).get(c)?.receipt.unlinked).toEqual({ added: 1, deleted: 1 });
  c.deleted++;
  expect(credit).toThrow("deleted mismatch");
  c.deleted--;
  const s = root.landing.sources[0]!;
  s.via.pop();
  s.source = [...rows.values()].find((r) => r.number === 6)!.merge;
  expect(credit).toThrow("stops at a nested squash");
  s.source = writer;
  expect(credit).toThrow("not an eligible branch commit");
});

history("before/after paths cross a rename and shifted coordinates inside a child squash", () => {
  const unchanged = "alpha\nbeta\ngamma\ndelta\nepsilon\n";
  const base = commit("Original", unchanged + "old\n");
  run("mv", "text", "renamed path");
  const parent = commit("Parent", "prefix\n" + unchanged + "old\n", "renamed path");
  const text = "prefix\n" + unchanged + "new\n";
  const writer = commit("Child", text, "renamed path");
  run("checkout", "-q", "--detach", parent);
  const child = commit("ChildOpener", text, "renamed path");
  run("checkout", "-q", "--detach", base);
  run("mv", "text", "renamed path");
  const main = commit("Opener", text, "renamed path");
  const outer: AvailableBranch = { number: 1, repo: "sample", status: "available", merge: main, head: child, base,
    dest: "main", via: null, commits: branchCommits(dir, 1, base, child) };
  rows.set(main, outer);
  rows.set(child, { ...outer, number: 2, merge: child, head: writer, base: parent,
    dest: "component", via: 1, commits: branchCommits(dir, 2, parent, writer) });
  const result = traceLanding(dir, outer, rows);
  expect(result.sources).toContainEqual({ via: [2], source: writer, added: 1, deleted: 1 });
  expect(result.sources).toContainEqual({ via: [], source: parent, added: 1, deleted: 0 });
  expect(result.sources).toHaveLength(2);
});

history("a rename, missing final newline and binary change do not invent edits", () => {
  const base = commit("Original", "abc\ndef\nghi\njkl\nold");
  run("mv", "text", "new path");
  writeFileSync(join(dir, "binary"), Buffer.from([0, 1, 2]));
  const head = commit("Editor", "abc\ndef\nghi\njkl\nnew", "new path");
  const b: AvailableBranch = { number: 1, repo: "sample", status: "available", merge: head, head, base,
    dest: "main", via: null, commits: branchCommits(dir, 1, base, head) };
  expect(traceLanding(dir, b, new Map([[head, b]]))).toEqual({ added: 1, deleted: 1,
    sources: [{ via: [], source: head, added: 1, deleted: 1 }] });
});

history("a rename between the branch head and landing keeps its author", () => {
  const base = commit("Original", "original\n");
  const head = commit("Writer", "contents\n", "draft");
  run("checkout", "-q", "--detach", base);
  const merge = commit("Integrator", "contents\n", "final");
  const b: AvailableBranch = { number: 1, repo: "sample", status: "available", merge, head, base,
    dest: "main", via: null, commits: branchCommits(dir, 1, base, head) };
  expect(traceLanding(dir, b, rows).sources).toEqual([{ via: [], source: head, added: 1, deleted: 0 }]);
});

history("a type change has one raw record but two patches", () => {
  const base = commit("Original", "one\ntwo\n");
  unlinkSync(join(dir, "text"));
  symlinkSync("target", join(dir, "text"));
  const head = commit("Writer", "", "target");
  const b: AvailableBranch = { number: 1, repo: "sample", status: "available", merge: head, head, base,
    dest: "main", via: null, commits: branchCommits(dir, 1, base, head) };
  expect(traceLanding(dir, b, rows)).toEqual({ added: 1, deleted: 2,
    sources: [{ via: [], source: head, added: 1, deleted: 2 }] });
});

history("a reverted deletion goes to the final remover, not the first remover or the old author", () => {
  const base = commit("Original", "keep\nremove\n");
  commit("First", "keep\n");
  commit("Restore", "keep\nremove\n");
  const last = commit("Last", "keep\n");
  const b = squash(1, base, last, "keep\n");
  expect(traceLanding(dir, b, rows).sources).toEqual([{ via: [], source: last, added: 0, deleted: 1 }]);
});

history("landing drift shifts both coordinates; integration-only lines and replay are not guessed", () => {
  const fork = commit("Original", "a\nb\nc\nd\ne\n");
  const author = commit("Author", "a\nb\nC\nd\ne\n");
  run("checkout", "-q", "--detach", fork);
  const base = commit("Other", "prefix\na\nb\nc\nd\ne\n");
  const b = squash(1, base, author, "prefix\na\nb\nC\nd\ne\nintegration\n");
  const result = traceLanding(dir, b, rows);
  expect(result.sources).toContainEqual({ via: [], source: author, added: 1, deleted: 1 });
  expect(result.sources).toContainEqual({ via: [], source: null, added: 1, deleted: 0 });
  b.commits[0]!.replay = true;
  expect(traceLanding(dir, b, rows).sources).toEqual([{ via: [], source: null, added: 2, deleted: 1 }]);
});

history("an update merge above a child carries the child's path and line, not the merge's", () => {
  const context = "one\ntwo\nthree\nfour\nfive\nsix\n";
  const fork = commit("Original", context + "old\n");
  const text = context + "new\n";
  const writer = commit("Writer", text);
  const child = squash(2, fork, writer, text);
  run("checkout", "-q", "--detach", fork);
  run("mv", "text", "renamed");
  const base = commit("Other", "prefix\n" + context + "old\n", "renamed");
  run("checkout", "-q", "--detach", child.merge);
  run("merge", "--no-edit", base);
  const update = run("rev-parse", "HEAD");
  expect(run("show", "HEAD:renamed")).toBe(("prefix\n" + text).trim());
  const outer = squash(1, base, update, "prefix\n" + text, "renamed");
  expect(outer.commits.map((c) => c.sha)).toEqual([child.merge]);
  expect(traceLanding(dir, outer, rows)).toEqual({ added: 1, deleted: 1,
    sources: [{ via: [2], source: writer, added: 1, deleted: 1 }] });
});

history("a nested merge cannot choose between independent authors of identical text", () => {
  const base = commit("Base", "start\n");
  const common = commit("Common", "start\nshared\n");
  const text = "start\nshared\nsame\n";
  const left = commit("Left", text);
  run("checkout", "-q", "--detach", common);
  const right = commit("Right", text);
  for (const [a, b] of [[left, right], [right, left]] as const) {
    run("checkout", "-q", "--detach", a);
    run("merge", "--no-edit", b);
    const child = squash(2, base, run("rev-parse", "HEAD"), text);
    const outer = squash(1, base, child.merge, text);
    const { sources } = traceLanding(dir, outer, rows);
    expect(sources).toContainEqual({ via: [2], source: common, added: 1, deleted: 0 });
    expect(sources).toContainEqual({ via: [2], source: null, added: 1, deleted: 0 });
  }
});

// Construct a resolved merge with precise parent order and result tree.
function joinHistory(content: string, ...parents: string[]) {
  writeFileSync(join(dir, "text"), content);
  run("add", "text");
  const tree = run("write-tree");
  run("restore", "--source=HEAD", "--staged", "--worktree", "text");
  return run("commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", "join");
}

history("an original and its squash agree only after expansion; both paths witness one edit", () => {
  const base = commit("Base", "old\nkeep\n");
  const text = "new\nkeep\n";
  const writer = commit("Writer", text);
  const child = squash(2, base, writer, text);
  child.dest = "component";
  child.via = 1;
  for (const pair of [[writer, child.merge], [child.merge, writer]]) {
    const outer = squash(1, base, joinHistory(text, ...pair), text);
    outer.landing = traceLanding(dir, outer, rows);
    expect(outer.landing.sources).toEqual([{ via: [], alternatives: [[2]], source: writer, added: 1, deleted: 1 }]);
    const c: Commit = { repo: outer.repo, sha: outer.merge.slice(0, 12), added: 1, deleted: 1, files: 1,
      date: "2026-12-01", email: "opener@example.invalid", name: "Opener", subject: "squash" };
    const credit = () => receipts([c], [outer, child], (email) => email).get(c)!.receipt;
    expect(credit().writers).toEqual([["writer@example.invalid", 1, 1]]);
    expect(credit().components).toEqual([2]);
    outer.landing.sources[0]!.alternatives = [[3]];
    expect(credit).toThrow("invalid source path");
    outer.landing.sources[0]!.alternatives = [[]];
    expect(credit).toThrow("invalid alternative");
    child.commits[0]!.replay = true;
    expect(traceLanding(dir, outer, rows).sources).toEqual([{ via: [], source: null, added: 1, deleted: 1 }]);
    delete child.commits[0]!.replay;
  }
});

history("only the disputed coordinates collect multiple routes, even through a second squash", () => {
  const base = commit("Base", "old\nkeep\n");
  const text = "new\nkeep\n";
  const writer = commit("Writer", text);
  const inner = squash(3, base, writer, text);
  const middle = squash(2, base, inner.merge, text);
  run("checkout", "-q", "--detach", writer);
  const updated = text + "after\n";
  const later = commit("Later", updated);
  const outer = squash(1, base, joinHistory(updated, later, inner.merge, middle.merge), updated);
  const { sources } = traceLanding(dir, outer, rows);
  expect(sources).toHaveLength(2);
  expect(sources).toContainEqual({ via: [], source: later, added: 1, deleted: 0 });
  expect(sources).toContainEqual({ via: [], alternatives: [[3], [2, 3]], source: writer, added: 1, deleted: 1 });
});

history("a third independent edit by the same person vetoes two agreeing histories", () => {
  const base = commit("Base", "old\n");
  const writer = commit("Writer", "new\n");
  const child = squash(2, base, writer, "new\n");
  run("checkout", "-q", "--detach", base);
  commit("Other", "old\n");
  const other = commit("Writer", "new\n");
  const outer = squash(1, base, joinHistory("new\n", writer, child.merge, other), "new\n");
  expect(traceLanding(dir, outer, rows).sources).toEqual([{ via: [], source: null, added: 1, deleted: 1 }]);
});

history("different original lines in the same file and SHA do not agree", () => {
  const base = commit("Base", "");
  const writer = commit("Writer", "a\nsame\nb\nc\nsame\nd\n");
  const left = commit("Left", "a\nsame\nb\n");
  run("checkout", "-q", "--detach", writer);
  const right = commit("Right", "c\nsame\nd\n");
  const child = squash(2, base, right, "c\nsame\nd\n");
  expect(run("blame", "-L2,2", "--porcelain", left, "--", "text")).toStartWith(writer + " 2 ");
  expect(run("blame", "-L2,2", "--porcelain", right, "--", "text")).toStartWith(writer + " 5 ");
  const outer = squash(1, base, joinHistory("same\n", left, child.merge), "same\n");
  expect(traceLanding(dir, outer, rows).sources).toEqual([{ via: [], source: null, added: 1, deleted: 0 }]);
});

history("squash drift cannot prove equivalence even if a disputed line itself matches", () => {
  const base = commit("Base", "old\n");
  const writer = commit("Writer", "new\n");
  const child = squash(2, base, writer, "new\nextra\n");
  const outer = squash(1, base, joinHistory("new\n", writer, child.merge), "new\n");
  expect(traceLanding(dir, outer, rows).sources).toEqual([{ via: [], source: null, added: 1, deleted: 1 }]);
});

history("two parents inheriting the same deletion are not two removers", () => {
  const base = commit("Original", "old\n");
  const editor = commit("Editor", "");
  const left = commit("Left", "left", "a");
  run("checkout", "-q", "--detach", editor);
  commit("Right", "right", "b");
  run("merge", "--no-edit", left);
  const b = squash(1, base, run("rev-parse", "HEAD"), "");
  expect(traceLanding(dir, b, rows).sources).toEqual([{ via: [], source: editor, added: 0, deleted: 1 }]);
});

history("an update merge follows the deleting parent, but two deleting parents are ambiguous", () => {
  const base = commit("Original", "line\n");
  const a = commit("A", "");
  for (const independent of [false, true]) {
    run("checkout", "-q", "--detach", base);
    const other = independent ? commit("Other", "") : commit("Other", "new", "another");
    run("checkout", "-q", "--detach", a);
    run("merge", "--no-edit", other);
    const b = squash(1, base, run("rev-parse", "HEAD"), "");
    expect(traceLanding(dir, b, rows).sources).toEqual([{ via: [], source: independent ? null : a, added: 0, deleted: 1 }]);
  }
});
