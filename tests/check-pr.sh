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
  if ("ci-fixture" in people || "ci-editor" in people) throw Error("fixture slug collision");
  people["ci-fixture"] = { emails: ["ci@example.invalid"], logins: ["ci", "ci-alt"], rosterNames: ["Fixture Member"] };
  people["ci-editor"] = { name: "Editor", logins: ["editor", "editor-work"], emails: ["editor@example.invalid"] };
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

# A grandchild writes two lines and removes one. The parent replaces one
# addition. Neither the intermediate text nor the two squash authors get
# extra credit. Only replace the network overlay inside the disposable project.
cp "$root/tests/fixtures/nested.ts" scripts/pull-github.ts
# Only the otherwise unknown grandchild author should need a lookup.
cat > "$tmp/gh" <<'SH'
#!/usr/bin/env bash
set -eu
oid=$(<raw/editor-oid)
[[ "$*" == *"c0:object(oid:\"$oid\")"* && "$*" != *"c1:object"* ]]
printf '{"data":{"repository":{"c0":{"oid":"%s","author":{"user":{"id":"U1","login":"Editor"}}}}}}\n' "$oid"
SH
chmod +x "$tmp/gh"
PATH="$tmp:$PATH" FIXTURE_ORIGIN="$tmp/origin" bun run build:full
bun run stage
bun -e '
  import assert from "node:assert/strict";
  import { loadRepos } from "./scripts/lib/data.ts";
  const repo = loadRepos()[0].name;
  const items = await Bun.file("_site/data/items.json").json();
  const pr = n => items[repo+"#"+n];
  assert.deepEqual([pr(3).d, pr(3).v, pr(2).d, pr(2).v], ["component", 2, "component", 1]);
  assert.deepEqual(pr(1).l.components, [2, 3]);
  assert.deepEqual([...pr(1).l.writers].sort(), [["ci-editor", 1, 1], ["ci-fixture", 1, 0]]);
  const people = await Bun.file("_site/data/people.json").json();
  const editor = people.find(p => p.slug === "ci-editor");
  assert.deepEqual([editor.commits, editor.added, editor.deleted], [0, 1, 1]);
  const { events } = await Bun.file("_site/data/events.json").json();
  assert.deepEqual(events.filter(e => e.k === "review").map(e => [e.p, e.i]), [["ci-editor", 1]]);
  assert.equal(events.filter(e => e.k === "reviewnote").length, 3);
  // Move the removal without changing editor order or either total.
  const [a, b] = pr(1).l.writers;
  [a[2], b[2]] = [b[2], a[2]];
  await Bun.write("site/data/items.json", JSON.stringify(items));
'
expect_failure() {
  if bun run verify > "$tmp/mutation" 2>&1 || ! grep -q "$1" "$tmp/mutation"; then
    cat "$tmp/mutation" >&2
    echo "expected verify to reject: $1" >&2
    exit 1
  fi
}
expect_failure 'landing editor receipt'
cp _site/data/items.json site/data/items.json
bun -e '
  const log = await Bun.file("_site/data/events.json").json();
  delete log.events.find(e => e.k === "reviewnote").i;
  await Bun.write("site/data/events.json", JSON.stringify(log));
'
expect_failure 'event attribution or anchor'
cp _site/data/events.json site/data/events.json
bun run verify

# Updating branch tips alone does not move a bare mirror's symbolic HEAD.
git -C "$tmp/origin" branch -m renamed
for task in pull pull:council; do
  if bun run "$task" > "$tmp/default" 2>&1 || ! grep -q 'mirror HEAD does not match' "$tmp/default"; then
    cat "$tmp/default" >&2
    exit 1
  fi
done
