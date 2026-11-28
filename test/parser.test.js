import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseLog, parseLine, classify } from '../src/parser.js';
import { buildSessions } from '../src/sessions.js';
import { summarize } from '../src/reader.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const sample = fs.readFileSync(path.join(here, 'fixtures', 'sample.log'), 'utf8');
const parse = (opts = {}) => parseLog(sample, { date: '2026-11-28', ...opts });
const find = (events, type) => events.filter((e) => e.type === type);

test('parseLine splits time, thread, level and message', () => {
  const p = parseLine('[09:10:02] [Server thread/INFO]: Steve joined the game');
  assert.deepEqual(p, { secs: 9 * 3600 + 10 * 60 + 2, thread: 'Server thread', level: 'INFO', msg: 'Steve joined the game' });
  assert.equal(parseLine('\tat net.minecraft.server.Main.main(Main.java:1)'), null);
});

test('non-log lines (stack traces) are skipped, not turned into events', () => {
  const { events, skipped } = parse();
  assert.equal(skipped, 1);
  assert.equal(events.length, 21);
});

test('chat is not mistaken for a death', () => {
  const chat = find(parse().events, 'chat');
  assert.equal(chat.length, 2); // includes the [Not Secure] one
  assert.equal(chat[0].data.message, 'was slain by lag, lol');
});

test('deaths: killer, weapon, cause and pvp flag', () => {
  const deaths = find(parse().events, 'death');
  assert.equal(deaths.length, 5); // includes the duplicated fall line
  assert.deepEqual([deaths[0].player, deaths[0].cause, deaths[0].killer, deaths[0].data.pvp], ['Steve', 'slain', 'Zombie', false]);
  assert.equal(deaths[1].cause, 'shot');
  assert.deepEqual([deaths[2].killer, deaths[2].data.weapon, deaths[2].data.pvp], ['Alex', 'Diamond Sword', true]);
  assert.deepEqual([deaths[3].cause, deaths[3].killer], ['fall', null]);
  assert.equal(deaths[4].cause, 'fall');
});

test('login keeps coordinates and drops the IP unless asked', () => {
  const noIp = find(parse().events, 'login')[0];
  assert.deepEqual(noIp.data, { entityId: 101, x: 12.5, y: 64, z: -30.25 });
  const withIp = find(parse({ keepIp: true }).events, 'login')[0];
  assert.equal(withIp.data.ip, '203.0.113.7');
});

test('advancements, commands, server lifecycle', () => {
  const { events } = parse();
  assert.deepEqual(find(events, 'advancement').map((e) => e.data.kind), ['advancement', 'challenge']);
  assert.equal(find(events, 'command')[0].data.command, '/gamemode creative');
  assert.equal(find(events, 'server_start')[0].data.version, '1.20.4');
  assert.equal(find(events, 'server_ready')[0].data.startupSec, 3.456);
  assert.equal(find(events, 'server_stop').length, 1);
});

test('identical lines in the same second get distinct eventKeys', () => {
  const { events } = parse();
  const falls = events.filter((e) => e.cause === 'fall');
  assert.equal(falls.length, 2);
  assert.notEqual(falls[0].eventKey, falls[1].eventKey);
  assert.equal(new Set(events.map((e) => e.eventKey)).size, events.length);
});

test('eventKey does not depend on the source file name', () => {
  const a = parse({ source: 'latest.log' }).events.map((e) => e.eventKey);
  const b = parse({ source: '2026-11-28-1.log' }).events.map((e) => e.eventKey);
  assert.deepEqual(a, b);
});

test('timezone offset shifts timestamps to UTC (IST = +330)', () => {
  const utc = parse().events[0].ts.toISOString();
  const ist = parse({ tzOffsetMinutes: 330 }).events[0].ts.toISOString();
  assert.equal(utc, '2026-11-28T09:00:01.000Z');
  assert.equal(ist, '2026-11-28T03:30:01.000Z');
});

test('sessions pair join/leave and close open ones on server stop', () => {
  const sessions = buildSessions(parse().events);
  const steve = sessions.find((s) => s.player === 'Steve');
  const alex = sessions.find((s) => s.player === 'Alex');
  assert.equal(steve.durationSec, 12 * 60 - 2); // 09:10:02 -> 09:22:00
  assert.equal(steve.endedBy, 'leave');
  assert.equal(alex.durationSec, 19 * 60); // 09:11 -> 09:30
});

test('a join without a leave becomes an unknown-ended session, and one still online stays open', () => {
  const log = [
    '[10:00:00] [Server thread/INFO]: Sam joined the game',
    '[10:30:00] [Server thread/INFO]: Sam joined the game',
  ].join('\n');
  const { events } = parseLog(log, { date: '2026-11-28' });
  const sessions = buildSessions(events);
  assert.deepEqual(sessions.map((s) => s.endedBy), ['unknown', 'open']);
  assert.equal(sessions[0].durationSec, null);
});

test('midnight rollover: start-date mode moves forward a day', () => {
  const log = [
    '[23:59:00] [Server thread/INFO]: Sam joined the game',
    '[00:01:00] [Server thread/INFO]: Sam left the game',
  ].join('\n');
  const { events } = parseLog(log, { date: '2026-11-28', dateMode: 'start' });
  assert.equal(events[0].ts.toISOString(), '2026-11-28T23:59:00.000Z');
  assert.equal(events[1].ts.toISOString(), '2026-11-29T00:01:00.000Z');
  assert.equal(buildSessions(events)[0].durationSec, 120);
});

test('midnight rollover: end-date mode (latest.log mtime) counts back', () => {
  const log = [
    '[23:59:00] [Server thread/INFO]: Sam joined the game',
    '[00:01:00] [Server thread/INFO]: Sam left the game',
  ].join('\n');
  const { events } = parseLog(log, { date: '2026-11-29', dateMode: 'end' });
  assert.equal(events[0].ts.toISOString(), '2026-11-28T23:59:00.000Z');
  assert.equal(events[1].ts.toISOString(), '2026-11-29T00:01:00.000Z');
});

test('unknown messages become type "other" instead of being dropped', () => {
  assert.equal(classify('Preparing spawn area: 42%').type, 'other');
});

test('summarize totals deaths and playtime', () => {
  const { events } = parse();
  const s = summarize({ events, sessions: buildSessions(events) });
  assert.equal(s.byType.death, 5);
  assert.deepEqual(s.topKillers[0], ['Zombie', 1]);
  // slain (Zombie, Alex) and fall (twice) tie at 2, so check by name rather than rank
  assert.deepEqual(Object.fromEntries(s.topCauses), { slain: 2, fall: 2, shot: 1 });
});

test('parseLog requires a date', () => {
  assert.throws(() => parseLog(sample), /date/);
});
