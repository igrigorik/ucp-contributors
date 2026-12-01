#!/usr/bin/env bash
# Exercise the normal git-only build and stage, without depending on upstream HEAD
# or writing fixture data into the developer's raw/, site/data/ or _site/.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/project" "$tmp/remotes"
cd "$root"
rsync -a --exclude=/site/data data package.json scripts site "$tmp/project/"
ln -s "$root/node_modules" "$tmp/project/node_modules"
cd "$tmp/project"

# verify requires that a seat links to a measured contributor. Add one synthetic
# identity to the scratch copy instead of depending on a real person's aliases
# never changing. Load the actual PR data first (including duplicate-key checks).
bun -e '
  import { loadContributors, loadRepos } from "./scripts/lib/data.ts";
  const people = loadContributors();
  if ("ci-fixture" in people) throw Error("fixture slug collision");
  people["ci-fixture"] = { emails: ["ci@example.invalid"], rosterNames: ["Fixture Member"] };
  await Bun.write("data/contributors.json5", JSON.stringify(people));
  console.log(loadRepos().map(r => r.name).join("\n"));
' > "$tmp/repos"

# Keep URL rewriting process-local and deny every transport except file. A
# missed rewrite must fail, never fall back to a live GitHub clone.
export GIT_CONFIG_GLOBAL="$tmp/gitconfig" GIT_CONFIG_NOSYSTEM=1 GIT_ALLOW_PROTOCOL=file
git config --global url."file://$tmp/remotes/".insteadOf 'https://github.com/Universal-Commerce-Protocol/'
git init -q -b main "$tmp/origin"
cp "$root/tests/fixtures/MAINTAINERS.md" "$tmp/origin/MAINTAINERS.md"
printf '\n## Fixture Council\n\nName | Company\n--- | ---\nFixture Member | Example\n' >> "$tmp/origin/MAINTAINERS.md"
git -C "$tmp/origin" add MAINTAINERS.md
export GIT_AUTHOR_DATE=2026-01-01T00:00:00Z GIT_COMMITTER_DATE=2026-01-01T00:00:00Z
git -C "$tmp/origin" -c user.name='Fixture Member' -c user.email=ci@example.invalid commit -qm 'Fixture activity'
while IFS= read -r repo; do ln -s "$tmp/origin" "$tmp/remotes/$repo.git"; done < "$tmp/repos"
ln -s "$tmp/origin" "$tmp/remotes/.github.git"
bun run build
bun run stage
