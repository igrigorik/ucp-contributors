import { expect, test } from "bun:test";
import { assertFresh } from "./check-freshness.ts";

test("the independent probe fails after two missed daily collections", () => {
  const at = "2026-11-12T15:15:48.004Z";
  const deadline = Date.parse(at) + 48 * 3_600_000;
  expect(() => assertFresh(at, deadline - 1)).not.toThrow();
  expect(() => assertFresh(at, deadline)).toThrow(/refresh overdue/);
  for (const bad of [undefined, null, "garbage", "2026", "2026-12-01T00:00:00.000Z"]) {
    expect(() => assertFresh(bad, deadline)).toThrow(/acquisition.finishedAt/);
  }
});
