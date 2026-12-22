// The git side of `pull-branches`: probes, the one recovery fetch, and the
// branch walk. Separate from lib/branches.ts, which is pure and imported by
// derive; separate from the script so each rule can be pinned against a real
// throwaway repository in a test.
//
// The distinction everything here preserves is between git answering "no" and
// git being broken. A missing object, an empty ref query and a missing ref are
// expected answers and are returned quietly -- they used to print a `fatal:`
// line per pull request to stderr. Anything else throws with git's own words,
// because a broken mirror that reads as "absent" is how a walk silently records
// zero lines for work that exists.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { LOG_ARGS, logEntries } from "./gitlog.ts";
import type { BranchCommit } from "./types.ts";

const MAX_BUFFER = 512 * 1024 * 1024;

// Measure without the operator's attributes, mailmap, textconv or diff
// preferences. Transport (clone/fetch) still needs local URL configuration.
const MEASURE = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_ATTR_NOSYSTEM: "1", GIT_NO_REPLACE_OBJECTS: "1", LC_ALL: "C" };

// Histogram and Myers differed on 119 commits at identical heads.
const DIFF_CONFIG = ["-c", "diff.algorithm=myers", "-c", "diff.renames=true",
  "-c", "diff.renameLimit=0", "-c", "diff.context=3", "-c", "core.quotePath=false"];

export const git = (dir: string, args: string[]): string =>
  execFileSync("git", [...DIFF_CONFIG, ...args], { cwd: dir, encoding: "utf8", maxBuffer: MAX_BUFFER,
    env: MEASURE, stdio: ["ignore", "pipe", "pipe"] });

/** Transport honors the operator's URL rewrites. Object recovery, below,
 * is intentionally separate and always anonymous. */
export function transport(dir: string | undefined, command: "clone" | "ls-remote" | "fetch", ...args: string[]) {
  return execFileSync("git", [command, ...args], { cwd: dir, encoding: "utf8", maxBuffer: MAX_BUFFER });
}

/** Return the exact revision to measure, including for the council roster. */
export function refreshMirror(dir: string, name: string, url: string): string {
  const reuse = existsSync(dir);
  process.stdout.write(`${reuse ? "fetch" : "clone"}  ${name} ... `);
  if (!reuse) {
    transport(undefined, "clone", "--bare", "--quiet", url, dir);
  } else {
    // Fetch updates tips, not the bare clone's symbolic HEAD. Do not publish
    // a stale but internally consistent snapshot after a default rename.
    const remote = transport(dir, "ls-remote", "--symref", "origin", "HEAD")
      .match(/^ref: (refs\/heads\/\S+)\s+HEAD$/m)?.[1];
    if (!remote || remote !== git(dir, ["symbolic-ref", "HEAD"]).trim()) {
      throw new Error(`${name}: mirror HEAD does not match the remote default; refresh the mirror before acquiring`);
    }
    transport(dir, "fetch", "--prune", "--quiet", "origin", "+refs/heads/*:refs/heads/*");
  }
  return git(dir, ["rev-parse", "--verify", "HEAD^{commit}"]).trim();
}

/**
 * A yes/no git question. Exit 0 is yes and exit 1 is no -- the documented
 * contract of `rev-parse --verify --quiet` -- and
 * every other status is a real error, thrown rather than read as "no".
 */
export function probe(dir: string, args: string[]): boolean {
  const res = spawnSync("git", args, { cwd: dir, encoding: "utf8", maxBuffer: MAX_BUFFER });
  if (res.status === 0) return true;
  if (res.status === 1) return false;
  throw new Error(`git ${args.join(" ")} failed in ${dir} (exit ${res.status ?? res.signal}): ${res.stderr?.trim() || res.error?.message}`);
}

export const hasCommit = (dir: string, oid: string) => probe(dir, ["rev-parse", "--verify", "--quiet", `${oid}^{commit}`]);
export const hasRef = (dir: string, ref: string) => probe(dir, ["rev-parse", "--verify", "--quiet", ref]);
/** Only for squashes without a default-branch path. Sort the full names
 * before stripping the namespace: :short changes when a tag and branch
 * share a name. Never count a synthesized PR ref as a destination. */
export function sideRef(dir: string, merge: string, head: string): string | undefined {
  const refs = git(dir, ["for-each-ref", `--contains=${merge}`, "--sort=refname",
    "--format=%(objectname) %(refname)", "refs/heads", "refs/tags"]);
  for (const row of refs.split("\n")) {
    const [tip, ref] = row.split(" ");
    if (ref && tip !== head) return ref.replace(/^refs\/(heads|tags)\//, "");
  }
  return undefined;
}

/** The only origin a merge object is fetched from: a public GitHub repository over https. */
export const isPublicGitHubUrl = (url: string) => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(url);

/**
 * What a server says when it does not have, or will not serve, an object by id.
 * Matched on git's message because the exit status (128) is the same one a DNS
 * failure or a refused connection produces, and those are not absences.
 */
const REFUSED = /not our ref|couldn't find remote ref|no such remote ref/i;

/**
 * One attempt to fetch a commit the mirror lacks, by full id, from `url`.
 *
 *   "fetched"  the object is now present.
 *   "refused"  the server answered that it has no such object to give.
 *   throws     anything else -- network, auth, a non-public URL, a fetch that
 *              claimed success and left no object -- because recording those as
 *              "unfetchable" would turn an outage into a permanent-looking fact.
 *
 * Anonymous by construction: global and system git config are bypassed (so no
 * credential helper and no `insteadOf` rewrite to ssh can apply) and prompting
 * is off. No ref is written, so nothing about the mirror's refs -- and nothing
 * the acquisition seal records about them -- changes.
 */
export function fetchCommit(
  dir: string, url: string, oid: string, allowUrl: (url: string) => boolean = isPublicGitHubUrl,
): "fetched" | "refused" {
  if (!/^[0-9a-f]{40}$/.test(oid)) throw new Error(`fetchCommit: ${oid} is not a full object id`);
  if (!allowUrl(url)) throw new Error(`fetchCommit: refusing to fetch from ${url}, which is not a public GitHub https URL`);
  const res = spawnSync("git", ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", url, oid], {
    cwd: dir, encoding: "utf8", maxBuffer: MAX_BUFFER,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
  });
  if (res.status === 0) {
    if (!hasCommit(dir, oid)) throw new Error(`fetch of ${oid} from ${url} succeeded but the commit is still absent`);
    return "fetched";
  }
  if (REFUSED.test(res.stderr ?? "")) return "refused";
  throw new Error(`fetch of ${oid} from ${url} failed (exit ${res.status ?? res.signal}): ${res.stderr?.trim() || res.error?.message}`);
}

/** The commit a squash was applied to. A merge commit without one cannot be walked. */
export function firstParent(dir: string, oid: string): string {
  const out = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${oid}^1`], { cwd: dir, encoding: "utf8" });
  if (out.status === 0) return out.stdout.trim();
  throw new Error(`${oid} has no resolvable first parent in ${dir} (exit ${out.status}): ${out.stderr?.trim()}`);
}

export const prRef = (number: number) => `refs/remotes/pr/${number}`;

/**
 * `git log -p | git patch-id --stable` emits one `<patch-id> <commit>` line per
 * commit in a single pass — 0.27s for 273 commits, against roughly four minutes
 * for a `git show | git patch-id` loop over the same set.
 *
 * A commit with an empty diff produces no line at all, so absence here means
 * "nothing to compare", never "no match". `pipefail`, because without it a
 * failing `git log` is masked by `patch-id` succeeding on empty input -- which
 * reads as "no replays" rather than as an error.
 */
export function patchIds(dir: string, revs: string[]): Map<string, string> {
  const out = execFileSync(
    "bash",
    ["-c", `set -o pipefail; git ${DIFF_CONFIG.join(" ")} log --no-ext-diff --no-textconv -p --no-merges --format='%H' ${revs.map((r) => `'${r}'`).join(" ")} | git patch-id --stable`],
    { cwd: dir, encoding: "utf8", maxBuffer: MAX_BUFFER, env: MEASURE, stdio: ["ignore", "pipe", "pipe"] },
  );
  const byCommit = new Map<string, string>();
  for (const line of out.split("\n")) {
    const [pid, commit] = line.split(" ");
    if (pid && commit) byCommit.set(commit, pid);
  }
  return byCommit;
}

/**
 * One `git log` call per pull request; the numstat rows follow each header.
 *
 * Strict. The pull request's head ref must exist and the log must succeed: this
 * used to return `[]` on any failure, which recorded "this branch has no
 * commits" -- a measured zero -- for a branch that simply could not be read,
 * and for a delivery it also emptied the range that decides which other pull
 * requests are its components.
 */
export function branchCommits(dir: string, number: number, base: string, ref = prRef(number)): BranchCommit[] {
  if (!hasRef(dir, ref)) throw new Error(`#${number}: head ref ${ref} is missing in ${dir}, so its branch cannot be walked`);
  const commits: BranchCommit[] = [];
  const out = git(dir, [...LOG_ARGS, ref, "--not", base]);
  for (const { body, ...commit } of logEntries(out)) commits.push(commit);
  return commits;
}
