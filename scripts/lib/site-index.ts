// Pages can use an unrelated domain. Resolve repository links before serving
// the page, not from the browser location or a possibly private clone URL.
export function siteIndex(html: string, env: NodeJS.ProcessEnv): string {
  const { GITHUB_ACTIONS, GITHUB_REPOSITORY: repo, GITHUB_SERVER_URL: server, GITHUB_SHA: sha } = env;
  if (GITHUB_ACTIONS === "true" && (!repo || !server || !sha)) {
    throw new Error("missing GitHub Actions repository or revision metadata");
  }
  if (!repo) return html; // A local preview needs neither Git nor a remote.

  const base = new URL(server ?? "https://github.com");
  if (base.protocol !== "https:" || !/^[a-z0-9.-]+$/.test(base.hostname) || base.href !== `${base.origin}/`) {
    throw new Error("expected an HTTPS origin for GITHUB_SERVER_URL");
  }
  if (!/^[\w-]+\/[\w.-]+$/.test(repo) || /\/\.{1,2}$/.test(repo)) throw new Error("invalid GITHUB_REPOSITORY");
  if (sha !== undefined && !/^[a-f0-9]{40}$/i.test(sha)) throw new Error("invalid GITHUB_SHA");

  const marker = "<!-- repository links -->";
  if (!html.includes(marker)) throw new Error("missing repository links marker in index.html");
  const source = `${base.origin}/${repo}`;
  // Architecture describes this build. Correction and governance instructions
  // should follow the current default branch, even if it changes name.
  return html.replace(marker, ` ·
    <a class="link" href="${source}">Source</a> ·
    <a class="link" href="${source}/blob/${sha ?? "HEAD"}/docs/README.md">Architecture</a> ·
    <a class="link" href="${source}/blob/HEAD/docs/CONTRIBUTING.md">Correct a record</a> ·
    <a class="link" href="${source}/blob/HEAD/docs/GOVERNANCE.md">Governance sources</a>`);
}
