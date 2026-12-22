import { expect, test } from "bun:test";
import { assertFresh, summaryUrl } from "./check-freshness.ts";

test("the probe preserves the deployed site path with or without a final slash", () => {
  for (const site of ["https://stats.example.org", "https://fork.example.org/new-name", "https://example.org/a/b"]) {
    expect(summaryUrl(site).href).toBe(site + "/data/summary.json");
    expect(summaryUrl(site + "/").href).toBe(site + "/data/summary.json");
  }
});

test("the probe requires an explicit site base, not a relative path or dashboard link", () => {
  for (const site of [undefined, "", "stats/", "file:///stats", "https://user@host", "https://host/?x", "https://host/#/repos"]) {
    expect(() => summaryUrl(site)).toThrow();
  }
});

test("the independent probe fails after two missed daily collections", () => {
  const at = "2026-11-12T15:15:48.004Z";
  const deadline = Date.parse(at) + 48 * 3_600_000;
  expect(() => assertFresh(at, deadline - 1)).not.toThrow();
  expect(() => assertFresh(at, deadline)).toThrow(/refresh overdue/);
  for (const bad of [undefined, null, "garbage", "2026", "2026-12-01T00:00:00.000Z"]) {
    expect(() => assertFresh(bad, deadline)).toThrow(/acquisition.finishedAt/);
  }
});
