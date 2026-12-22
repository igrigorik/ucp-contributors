#!/usr/bin/env bun
// Clone/refresh the measured repos and flatten their history into
// raw/commits.jsonl. Git only: no API, no token, no rate limit.
import { writeFileSync } from "node:fs";
import { ensureDir, loadRepos, p } from "./lib/data.ts";
import { git, refreshMirror } from "./lib/branchgit.ts";
import { LOG_ARGS, parseLog } from "./lib/gitlog.ts";
import type { Commit } from "./lib/types.ts";

// One log pass measures volume. Pull-branches traces the editors separately.
const repos = loadRepos();
ensureDir(p("raw/repos"));
const all: Commit[] = [];

for (const { name, url } of repos) {
  const dir = p("raw/repos", `${name}.git`);
  const head = refreshMirror(dir, name, url);
  const commits = parseLog(name, git(dir, [...LOG_ARGS, head]));
  all.push(...commits);
  const authors = new Set(commits.map((c) => c.email)).size;
  console.log(`${commits.length} commits, ${authors} identities`);
}

all.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
writeFileSync(p("raw/commits.jsonl"), all.map((c) => JSON.stringify(c)).join("\n") + "\n");

const identities = new Set(all.map((c) => c.email)).size;
console.log(`\nwrote raw/commits.jsonl — ${all.length} commits, ${identities} identities`);
