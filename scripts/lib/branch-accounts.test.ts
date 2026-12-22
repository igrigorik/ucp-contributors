import { expect, test } from "bun:test";
import { acquireAccounts } from "./branch-accounts.ts";
import { identities } from "./identity.ts";
import type { AvailableBranch, BranchCommit } from "./types.ts";

const commit = (n: number): BranchCommit => ({ sha: n.toString(16).padStart(40, "0"), email: "branch@example.org",
  files: [], name: "Not evidence", at: "2026-01-01" });
const account = { id: "U1", login: "editor" };

test("author.user is bound to each missing full OID, once per repo, in bounded batches", () => {
  const rows = Array.from({ length: 51 }, (_, i) => commit(i));
  const copy = commit(2), known = { ...commit(52), email: "known" }, replay = { ...commit(53), replay: true };
  const sizes: number[] = [];
  acquireAccounts("example", [...rows, copy, known, replay], { known: "account" }, (query, vars) => {
    expect(vars.repo).toBe("example");
    const ids = [...query.matchAll(/object\(oid:"([a-f0-9]{40})"\)/g)];
    sizes.push(ids.length);
    return { repository: Object.fromEntries(ids.map(([, oid], i) => [`c${i}`,
      { oid, author: { user: i ? { ...account, login: "Editor" } : null } }])) };
  });
  expect(sizes).toEqual([50, 1]);
  expect(rows[0]!.account).toBeNull();
  expect(copy.account).toEqual(account);
  expect(known.account).toBeUndefined();
  expect(replay.account).toBeUndefined();
});

test("an absent object is not a partial or mismatched API response", () => {
  const c = commit(1);
  acquireAccounts("repo", [c], {}, () => ({ repository: { c0: null } }));
  expect(c.account).toBeNull();
  for (const c0 of [undefined, { oid: c.sha }, { oid: c.sha, author: { user: {} } },
    { oid: commit(2).sha, author: { user: account } }]) {
    expect(() => acquireAccounts("repo", [c], {}, () => ({ repository: { c0 } }))).toThrow(/mismatched/);
  }
});

test("only unanimous branch evidence can link an existing profile, without teaching trailers or overriding owners", () => {
  const { personOfEmail, branchPeople } = identities({ owner: { emails: ["owned"] } }, null);
  const email = commit(1).email;
  const resolve = (second: BranchCommit["account"], published = "login:editor") => branchPeople([
    { status: "available", commits: [{ ...commit(1), account }, { ...commit(2), account: second },
      { ...commit(3), email: "owned", account }] } as AvailableBranch,
  ], [published]);
  expect(resolve(account)(email)).toBe("login:editor");
  expect(resolve(account)("owned")).toBe("owner");
  expect(resolve(account, "other")(email)).toBe(`email:${email}`);
  expect(resolve({ ...account, id: "U2" })(email)).toBe(`email:${email}`);
  expect(resolve(null)(email)).toBe(`email:${email}`);
  expect(() => resolve(undefined)).toThrow(/re-run acquire/);
  expect(personOfEmail(email)).toBe(`email:${email}`);
});

test("a curated profile created by line credit cannot retroactively qualify a second branch address", () => {
  const { branchPeople } = identities({ owner: { logins: ["editor"] } }, null);
  const participants = new Set<string>();
  const c = { ...commit(1), account };
  const editor = branchPeople([{ status: "available", commits: [c] } as AvailableBranch], participants);
  participants.add("owner");
  expect(editor(c.email)).toBe(`email:${c.email}`);
});
