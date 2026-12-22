#!/usr/bin/env bun
// Clone/refresh the measured repos and flatten their history into
// raw/commits.jsonl. Git only: no API, no token, no rate limit.
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { ensureDir, loadRepos, p } from "./lib/data.ts";
import { git as measure } from "./lib/branchgit.ts";
import { LOG_ARGS, parseLog } from "./lib/gitlog.ts";
import type { Commit } from "./lib/types.ts";

const git = (args: string[], cwd?: string) =>
  execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

// One log pass measures volume. Pull-branches traces the editors separately.
const repos = loadRepos();
ensureDir(p("raw/repos"));
const all: Commit[] = [];

for (const { name, url } of repos) {
  const dir = p("raw/repos", `${name}.git`);
  if (existsSync(dir)) {
    process.stdout.write(`fetch  ${name} ... `);
    // Fetch updates branch tips, not a bare clone's symbolic HEAD. A default
    // branch rename would otherwise publish a stale but balanced history.
    const remote = git(["ls-remote", "--symref", "origin", "HEAD"], dir).match(/^ref: (refs\/heads\/\S+)\s+HEAD$/m)?.[1];
    if (!remote || remote !== git(["symbolic-ref", "HEAD"], dir).trim()) {
      throw new Error(`${name}: mirror HEAD does not match the remote default; refresh the mirror before acquiring`);
    }
    git(["fetch", "--prune", "--quiet", "origin", "+refs/heads/*:refs/heads/*"], dir);
  } else {
    process.stdout.write(`clone  ${name} ... `);
    git(["clone", "--bare", "--quiet", url, dir]);
  }

  const commits = parseLog(name, measure(dir, LOG_ARGS));
  all.push(...commits);
  const authors = new Set(commits.map((c) => c.email)).size;
  console.log(`${commits.length} commits, ${authors} identities`);
}

all.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
writeFileSync(p("raw/commits.jsonl"), all.map((c) => JSON.stringify(c)).join("\n") + "\n");

const identities = new Set(all.map((c) => c.email)).size;
console.log(`\nwrote raw/commits.jsonl — ${all.length} commits, ${identities} identities`);
