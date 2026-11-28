// Insert rows that don't exist yet, in batches.
// Prisma's createMany({ skipDuplicates }) isn't supported on MongoDB, so we check keys first.
async function insertNew(model, rows, key, batchSize) {
  let inserted = 0;
  for (let i = 0; i < rows.length; i += batchSize) {
    const chunk = rows.slice(i, i + batchSize);
    const existing = await model.findMany({
      where: { [key]: { in: chunk.map((r) => r[key]) } },
      select: { [key]: true },
    });
    const seen = new Set(existing.map((r) => r[key]));
    const fresh = chunk.filter((r) => !seen.has(r[key]));
    if (fresh.length) await model.createMany({ data: fresh });
    inserted += fresh.length;
  }
  return { inserted, skipped: rows.length - inserted };
}

// Save events + sessions using YOUR PrismaClient (models McEvent and McSession, see `mc-log-to-db schema`).
// Safe to run repeatedly: events dedupe on eventKey, sessions are upserted on sessionKey
// (so a session that was "open" last run gets closed when the later log arrives).
export async function saveToPrisma(prisma, { events, sessions }, { batchSize = 500 } = {}) {
  const ev = await insertNew(prisma.mcEvent, events, 'eventKey', batchSize);

  let sessionsWritten = 0;
  for (const s of sessions) {
    await prisma.mcSession.upsert({ where: { sessionKey: s.sessionKey }, create: s, update: s });
    sessionsWritten++;
  }
  return { eventsInserted: ev.inserted, eventsSkipped: ev.skipped, sessionsWritten };
}
