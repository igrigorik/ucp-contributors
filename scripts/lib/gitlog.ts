// Pure parsing of `git log` output.
//
// This lives in lib/ rather than in pull.ts for one reason: pull.ts clones
// repositories at module scope, so importing a function from it to test that
// function would run a network fetch. Parsers are the part most worth testing —
// they turn an untyped text format into every downstream number — so they need
// to be importable without side effects.
import type { BranchCommit, Commit } from "./types.ts";

/**
 * `Co-authored-by: Name <email>` declarations.
 *
 * The source grammar is ONE physical line, anywhere in the message body:
 * `Co-authored-by:` at column 0 (any casing), optional spaces/tabs, a non-empty
 * name, optional spaces/tabs, `<email>`, optional trailing spaces/tabs, end of
 * line. Nothing may span a newline: `[ \t]` rather than `\s`, and the email
 * class excludes `\n`, so a broken line can never borrow the next line's text.
 *
 * Deliberately broader than Git's strict terminal-trailer parser: a squash merge
 * often stacks the branch's commit messages, so declarations sit mid-message,
 * not only in the final paragraph. Quoted (`> `), indented, and mid-sentence
 * text does not match. There is no Markdown parsing, so a standalone exact line
 * inside a fenced code block DOES match -- a known, accepted limitation.
 *
 * Only the email is kept: it is the identity key that joins to a contributor
 * record, whereas the display name is free text spelled differently per commit.
 */
const TRAILER = /^co-authored-by:[ \t]*(.+?)[ \t]*<([^>\n]+)>[ \t]*$/gim;

/**
 * The commit's subject line — the first line of the body, per git convention.
 *
 * Kept because the activity log needs something readable per commit: a bare sha
 * is a link with no reason to click it. The full body is deliberately NOT kept;
 * it can run to hundreds of lines and the log shows one row per event.
 */
export function subject(body: string): string {
  return (body ?? "").split("\n", 1)[0]!.trim();
}

export function coauthors(body: string): string[] {
  // A Set because a trailer duplicated in one body must credit one person once.
  // Lowercased for the same reason emails are lowercased at every other
  // boundary: `A@b.com` and `a@b.com` are one identity, and treating them as two
  // would split a person's credits across two records.
  const found = new Set<string>();
  // The group is only optional to the type system — TRAILER cannot match without
  // it. Skipping rather than asserting means editing that regex can never turn a
  // credit into a crash mid-run, which for a pipeline that walks six repos is
  // the difference between one lost trailer and no output at all.
  for (const [, , email] of body.matchAll(TRAILER)) {
    if (email) found.add(email.trim().toLowerCase());
  }
  return [...found];
}

// An empty field starts each commit. Git terminates the header and each
// numstat entry with NUL (-z). Only the first stat has a leading newline.
// Fixed header arity lets the body contain tabs, newlines, SOH or nothing.
export const LOG_ARGS = [
  "log", "--no-ext-diff", "--no-textconv", "--no-merges", "--numstat", "-z",
  "--format=%x00%H%x00%aE%x00%aN%x00%aI%x00%B",
];

export function* logEntries(out: string): Generator<BranchCommit & { body: string }> {
  const fields = out.split("\0");
  if (fields.pop() !== "") throw new Error("Truncated git log: expected final NUL");
  let i = 0;
  while (i < fields.length) {
    if (fields[i++] !== "" || i + 5 > fields.length) throw new Error("Malformed git log header");
    const sha = fields[i++]!, email = fields[i++]!, name = fields[i++]!, at = fields[i++]!, body = fields[i++]!;
    if (!/^[0-9a-f]{40}$/.test(sha) || !at) throw new Error("Malformed git log commit");
    const files: BranchCommit["files"] = [];
    while (i < fields.length && fields[i] !== "") {
      const stat = /^\n?(\d+|-)\t(\d+|-)\t(.*)$/s.exec(fields[i++]!);
      if (!stat || (stat[1] === "-") !== (stat[2] === "-")) throw new Error(`Bad numstat in ${sha}`);
      // With -z, a rename is counts + empty path + literal old and new
      // paths. Parsing Git's display form gave docs//versioning.md on #183.
      let path = stat[3]!;
      if (!path) {
        if (!fields[i++] || !fields[i]) throw new Error(`Truncated rename in ${sha}`);
        path = fields[i++]!;
      }
      files.push(stat[1] === "-" ? [null, null, path] : [Number(stat[1]), Number(stat[2]), path]);
    }
    yield { sha, email: email.toLowerCase(), name, at, body, files };
  }
}

/** Keep only aggregate volume and credit evidence on the default branch. */
export function parseLog(repo: string, out: string): Commit[] {
  const commits: Commit[] = [];
  for (const { sha, email, name, at, body, files } of logEntries(out)) {
    const co = coauthors(body);
    let added = 0, deleted = 0;
    for (const [a, d] of files) {
      added += a ?? 0;
      deleted += d ?? 0;
    }
    commits.push({
      repo, sha: sha.slice(0, 12), email, name, date: at.slice(0, 10),
      subject: subject(body), added, deleted, files: files.length,
      ...(co.length ? { coauthors: co } : {}),
    });
  }
  return commits;
}
