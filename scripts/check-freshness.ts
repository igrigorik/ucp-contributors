// Run from an independent scheduler: a stopped deploy cron cannot alert on itself.
export function assertFresh(finishedAt: unknown, now = Date.now()): void {
  const collected = typeof finishedAt === "string" ? Date.parse(finishedAt) : NaN;
  if (!Number.isFinite(collected) || new Date(collected).toISOString() !== finishedAt || collected > now + 5 * 60_000) {
    throw new Error("published acquisition.finishedAt is missing, malformed or in the future");
  }
  if (now - collected >= 48 * 3_600_000) throw new Error(`refresh overdue; last acquisition: ${finishedAt}`);
}

if (import.meta.main) {
  try {
    const response = await fetch("https://igrigorik.github.io/ucp-contributors/data/summary.json", {
      cache: "no-store", signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`published summary: HTTP ${response.status}`);
    // Re-deriving old inputs moves generatedAt but does not mean the sources were checked.
    const finishedAt = (await response.json()).acquisition?.finishedAt;
    assertFresh(finishedAt);
    console.log(`Last acquisition: ${finishedAt}`);
  } catch (error) {
    console.error(`Freshness check failed: ${error}`);
    process.exitCode = 1;
  }
}
