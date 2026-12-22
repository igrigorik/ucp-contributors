import { FULL_OID } from "./branches.ts";
import { requestGitHub, strictData, type Fetch } from "./github.ts";
import { bareLogin } from "./identity.ts";
import type { BranchCommit } from "./types.ts";

/** One bounded query per batch, not one per PR appearance. Missing user or
 * object is an explicit null; an incomplete response is not negative evidence. */
export function acquireAccounts(repo: string, commits: BranchCommit[], bridge: Record<string, string>,
  fetch: Fetch = (query, vars) => strictData(requestGitHub(query, vars), `${repo} branch authors`)) {
  const pending = commits.filter((c) => !c.replay && !bridge[c.email]);
  const groups = [...Map.groupBy(pending, (c) => c.sha)];
  for (let start = 0; start < groups.length; start += 50) {
    const batch = groups.slice(start, start + 50);
    const fields = batch.map(([sha], i) => {
      if (!FULL_OID.test(sha)) throw new Error("Invalid branch commit id");
      return `c${i}:object(oid:"${sha}"){... on Commit{oid author{user{id login}}}}`;
    });
    const data = fetch(`query($repo:String!){repository(owner:"Universal-Commerce-Protocol",name:$repo){${fields.join(" ")}}}`, { repo });
    for (const [i, [sha, copies]] of batch.entries()) {
      const obj = data?.repository?.[`c${i}`];
      const user = obj === null || obj?.author === null ? null : obj?.author?.user;
      if ((obj !== null && obj?.oid !== sha) || (user !== null &&
          (typeof user?.id !== "string" || !user.id || typeof user.login !== "string" || !bareLogin(user.login)))) {
        throw new Error(`Incomplete or mismatched GitHub author: ${repo}@${sha}`);
      }
      for (const c of copies) c.account = user && { id: user.id, login: bareLogin(user.login) };
    }
  }
}
