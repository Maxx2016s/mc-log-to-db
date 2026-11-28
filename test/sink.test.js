import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseLog } from '../src/parser.js';
import { buildSessions } from '../src/sessions.js';
import { saveToPrisma } from '../src/sink-prisma.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const sample = fs.readFileSync(path.join(here, 'fixtures', 'sample.log'), 'utf8');

// tiny in-memory stand-in for the parts of PrismaClient the sink uses
function fakePrisma() {
  const events = [], sessions = [];
  return {
    events, sessions,
    mcEvent: {
      findMany: async ({ where }) => events.filter((e) => where.eventKey.in.includes(e.eventKey)).map((e) => ({ eventKey: e.eventKey })),
      createMany: async ({ data }) => { events.push(...data); },
    },
    mcSession: {
      upsert: async ({ where, create, update }) => {
        const i = sessions.findIndex((s) => s.sessionKey === where.sessionKey);
        if (i === -1) sessions.push({ ...create }); else sessions[i] = { ...sessions[i], ...update };
      },
    },
  };
}

const load = () => {
  const { events } = parseLog(sample, { date: '2026-11-28' });
  return { events, sessions: buildSessions(events) };
};

test('first import inserts everything, second import inserts nothing new', async () => {
  const db = fakePrisma();
  const r1 = await saveToPrisma(db, load(), { batchSize: 5 }); // small batch to exercise chunking
  assert.equal(r1.eventsInserted, 21);
  assert.equal(r1.eventsSkipped, 0);
  assert.equal(db.events.length, 21);

  const r2 = await saveToPrisma(db, load(), { batchSize: 5 });
  assert.equal(r2.eventsInserted, 0);
  assert.equal(r2.eventsSkipped, 21);
  assert.equal(db.events.length, 21);
  assert.equal(db.sessions.length, 2); // upserted, not duplicated
});

test('an open session gets closed when a later import brings the leave event', async () => {
  const db = fakePrisma();
  const part1 = parseLog('[10:00:00] [Server thread/INFO]: Sam joined the game', { date: '2026-11-28' }).events;
  await saveToPrisma(db, { events: part1, sessions: buildSessions(part1) });
  assert.equal(db.sessions[0].endedBy, 'open');

  const all = parseLog(
    '[10:00:00] [Server thread/INFO]: Sam joined the game\n[10:05:00] [Server thread/INFO]: Sam left the game',
    { date: '2026-11-28' },
  ).events;
  await saveToPrisma(db, { events: all, sessions: buildSessions(all) });
  assert.equal(db.sessions.length, 1);
  assert.equal(db.sessions[0].endedBy, 'leave');
  assert.equal(db.sessions[0].durationSec, 300);
});
