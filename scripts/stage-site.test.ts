import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REQUIRED_ASSETS, REQUIRED_DATA, stageSite } from "./stage-site.ts";

let dir: string;
let src: string;
let dest: string;

const put = (rel: string, body = "x") => writeFileSync(join(src, rel), body);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "stage-site-"));
  src = join(dir, "site");
  dest = join(dir, "_site");
  mkdirSync(join(src, "data"), { recursive: true });
  for (const f of REQUIRED_ASSETS) put(f);
  put("index.html", readFileSync(new URL("../site/index.html", import.meta.url), "utf8"));
  for (const f of REQUIRED_DATA) put(`data/${f}`, "{}");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const staged = () => [
  ...readdirSync(dest).filter((f) => f !== "data"),
  ...readdirSync(join(dest, "data")).map((f) => `data/${f}`),
].sort();

const index = (dir: string) => readFileSync(join(dir, "index.html"), "utf8");
const actions = {
  GITHUB_ACTIONS: "true", GITHUB_SERVER_URL: "https://code.example.org/",
  GITHUB_REPOSITORY: "new-owner/renamed.repo", GITHUB_SHA: "abcde".repeat(8),
};

test("stage binds source links to the building repository, independently of the Pages host", () => {
  const original = index(src);
  stageSite(src, dest, actions);
  const base = "https://code.example.org/new-owner/renamed.repo";
  expect(index(dest).match(/href="https:.*?"/g)).toEqual([
    `href="${base}"`,
    `href="${base}/blob/${actions.GITHUB_SHA}/docs/README.md"`,
    `href="${base}/blob/HEAD/docs/CONTRIBUTING.md"`,
    `href="${base}/blob/HEAD/docs/GOVERNANCE.md"`,
  ]);
  expect(index(dest)).toContain('href="#/how-we-count?section=overview"');
  expect(index(src)).toBe(original);

  stageSite(src, dest, { GITHUB_REPOSITORY: "fork/dashboard" });
  expect(index(dest)).toContain('href="https://github.com/fork/dashboard/blob/HEAD/docs/README.md"');
  expect(index(dest)).not.toContain(base);
  stageSite(src, dest, {});
  expect(index(dest)).toBe(original);
  expect(index(dest)).not.toContain('href="https:');
});

test("reject invalid publishing metadata before replacing the previous site", () => {
  stageSite(src, dest, actions);
  const previous = index(dest);
  for (const invalid of [
    { GITHUB_REPOSITORY: "" }, { GITHUB_REPOSITORY: "org/.." }, { GITHUB_REPOSITORY: 'org/bad"' },
    { GITHUB_SHA: undefined }, { GITHUB_SHA: "main" },
    { GITHUB_SERVER_URL: "https://user@code.example.org" }, { GITHUB_SERVER_URL: 'https://bad"host' },
  ]) {
    expect(() => stageSite(src, dest, { ...actions, ...invalid })).toThrow(/GitHub Actions|GITHUB_/);
  }
  put("index.html", "<footer></footer>");
  expect(() => stageSite(src, dest, actions)).toThrow(/marker/);
  expect(index(dest)).toBe(previous);
});

test("a missing imported module blocks publication", () => {
  rmSync(join(src, "labels.js"));
  expect(() => stageSite(src, dest)).toThrow(/missing labels.js/);
});

test("stages public assets and generated data, and never a test file", () => {
  put("lib.test.ts");
  put(".DS_Store");
  put("data/items.json", "[]");
  const { skipped } = stageSite(src, dest);
  expect(staged()).toEqual([
    ...REQUIRED_ASSETS,
    ...[...REQUIRED_DATA, "items.json"].map((f) => `data/${f}`),
  ].sort());
  expect(skipped).toEqual([".DS_Store", "lib.test.ts"]);
});

test("refuses an unrecognized top-level file rather than publishing it", () => {
  put("notes.ts");
  expect(() => stageSite(src, dest)).toThrow(/unrecognized file notes\.ts/);
  expect(existsSync(dest)).toBe(false);
});

test("refuses hidden files and unknown subdirectories", () => {
  put(".env");
  expect(() => stageSite(src, dest)).toThrow(/\.env/);
  rmSync(join(src, ".env"));
  mkdirSync(join(src, "drafts"));
  expect(() => stageSite(src, dest)).toThrow(/drafts/);
});

test("refuses an unrecognized generated file", () => {
  put("data/raw-dump.json");
  expect(() => stageSite(src, dest)).toThrow(/data\/raw-dump\.json/);
});

test("refuses symlinks, which could point outside site/", () => {
  symlinkSync("/etc/hosts", join(src, "hosts.html"));
  expect(() => stageSite(src, dest)).toThrow(/not a regular file/);
});

test("fails when derive has not run", () => {
  rmSync(join(src, "data", "summary.json"));
  expect(() => stageSite(src, dest)).toThrow(/missing data\/summary\.json/);
});

test("replaces a previous stage instead of merging into it", () => {
  mkdirSync(dest);
  writeFileSync(join(dest, "stale.js"), "x");
  stageSite(src, dest);
  expect(existsSync(join(dest, "stale.js"))).toBe(false);
});

test("refuses a destination inside the source", () => {
  expect(() => stageSite(src, join(src, "out"))).toThrow(/overlap/);
});
