import { createHash } from 'node:crypto';

// [12:34:56] [Server thread/INFO]: message
// Forge/Paper style adds an optional extra bracket: [..] [minecraft/MinecraftServer]: message
const LINE_RE = /^\[(\d{2}):(\d{2}):(\d{2})\] \[([^/\]]+)\/([A-Z]+)\](?: \[[^\]]*\])?: (.*)$/;

// Death messages that name a killer: "Steve was slain by Zombie using Iron Sword"
// order matters: more specific rules must come before generic ones
const KILLER_RULES = [
  [/^was slain by (.+?)(?: using (.+))?$/, 'slain'],
  [/^was shot by (.+?)(?: using (.+))?$/, 'shot'],
  [/^was fireballed by (.+?)(?: using (.+))?$/, 'fireball'],
  [/^was blown up by (.+?)(?: using (.+))?$/, 'explosion'],
  [/^was pummeled by (.+?)(?: using (.+))?$/, 'pummeled'],
  [/^was impaled by (.+?)(?: using (.+))?$/, 'impaled'],
  [/^was squashed by (.+?)(?: using (.+))?$/, 'squashed'],
  [/^was skewered by (.+?)(?: using (.+))?$/, 'skewered'],
  [/^was killed by (?!magic$)(.+?)(?: using (.+))?$/, 'killed'],
  [/^was stung to death by (.+)$/, 'stung'],
  [/^was struck by lightning whilst fighting (.+)$/, 'lightning'],
  [/^was doomed to fall by (.+?)(?: using (.+))?$/, 'fall'],
  [/^burned to death whilst fighting (.+)$/, 'burned'],
  [/^drowned whilst trying to escape (.+)$/, 'drowned'],
  [/^tried to swim in lava to escape (.+)$/, 'lava'],
  [/^didn't want to live in the same world as (.+)$/, 'killed'],
];

// Death messages with no killer
const CAUSE_RULES = [
  [/^fell from a high place$/, 'fall'],
  [/^fell off (?:a ladder|some vines|some weeping vines|some twisting vines|scaffolding)$/, 'fall'],
  [/^hit the ground too hard$/, 'fall'],
  [/^fell out of the world$/, 'void'],
  [/^was doomed to fall$/, 'fall'],
  [/^drowned$/, 'drowned'],
  [/^burned to death$/, 'burned'],
  [/^went up in flames$/, 'burned'],
  [/^walked into (?:fire|a fire)/, 'burned'],
  [/^tried to swim in lava$/, 'lava'],
  [/^suffocated in a wall$/, 'suffocated'],
  [/^was squished too much$/, 'suffocated'],
  [/^starved to death$/, 'starved'],
  [/^withered away$/, 'wither'],
  [/^froze to death$/, 'frozen'],
  [/^was pricked to death$/, 'cactus'],
  [/^was poked to death by a sweet berry bush$/, 'berry_bush'],
  [/^blew up$/, 'explosion'],
  [/^was blown up by .+$/, 'explosion'],
  [/^experienced kinetic energy$/, 'kinetic'],
  [/^discovered the floor was lava$/, 'lava'],
  [/^was struck by lightning$/, 'lightning'],
  [/^was killed by magic$/, 'magic'],
  [/^was killed by even more magic$/, 'magic'],
  [/^was impaled on a stalagmite$/, 'stalagmite'],
  [/^was skewered by a falling stalactite$/, 'stalactite'],
  [/^was squashed by a falling (?:anvil|block)$/, 'falling_block'],
  [/^was roasted in dragon breath$/, 'dragon_breath'],
  [/^died$/, 'unknown'],
];

const NAME = '(\\w{1,16})';
const RE = {
  chat: /^(?:\[Not Secure\] )?<([^>]{1,32})> (.*)$/,
  serverMsg: /^\[(Server|Rcon)\] (.*)$/,
  login: new RegExp(`^${NAME}\\[/?([^\\]]*)\\] logged in with entity id (\\d+) at \\(([-\\d.]+), ([-\\d.]+), ([-\\d.]+)\\)$`),
  join: new RegExp(`^${NAME} joined the game$`),
  leave: new RegExp(`^${NAME} left the game$`),
  lost: new RegExp(`^${NAME} lost connection: (.*)$`),
  advancement: new RegExp(`^${NAME} has (made the advancement|completed the challenge|reached the goal) \\[(.+)\\]$`),
  command: new RegExp(`^${NAME} issued server command: (.*)$`),
  start: /^Starting minecraft server version (.+)$/,
  ready: /^Done \(([\d.,]+)s\)!/,
  stop: /^Stopping (?:the )?server/,
  deathHead: new RegExp(`^${NAME} (.+)$`),
};

// Split one raw line into time + thread + level + message (null if it isn't a log line)
export function parseLine(line) {
  const m = LINE_RE.exec(line);
  if (!m) return null;
  const [, hh, mm, ss, thread, level, msg] = m;
  return { secs: +hh * 3600 + +mm * 60 + +ss, thread, level, msg };
}

// Turn a message into { type, player, cause, killer, data } (type 'other' if unknown)
export function classify(msg, { keepIp = false } = {}) {
  let m;
  const base = { player: null, cause: null, killer: null, data: {} };

  // chat first: a player typing "was slain by" must not count as a death
  if ((m = RE.chat.exec(msg))) return { ...base, type: 'chat', player: m[1], data: { message: m[2] } };
  if ((m = RE.serverMsg.exec(msg))) return { ...base, type: 'server_message', data: { from: m[1], message: m[2] } };

  if ((m = RE.login.exec(msg))) {
    const data = { entityId: +m[3], x: +m[4], y: +m[5], z: +m[6] };
    if (keepIp) data.ip = m[2].replace(/:\d+$/, ''); // IPs are personal data, so off by default
    return { ...base, type: 'login', player: m[1], data };
  }
  if ((m = RE.join.exec(msg))) return { ...base, type: 'join', player: m[1] };
  if ((m = RE.leave.exec(msg))) return { ...base, type: 'leave', player: m[1] };
  if ((m = RE.lost.exec(msg))) return { ...base, type: 'disconnect', player: m[1], data: { reason: m[2] } };
  if ((m = RE.advancement.exec(msg))) {
    const kind = { 'made the advancement': 'advancement', 'completed the challenge': 'challenge', 'reached the goal': 'goal' }[m[2]];
    return { ...base, type: 'advancement', player: m[1], data: { kind, name: m[3] } };
  }
  if ((m = RE.command.exec(msg))) return { ...base, type: 'command', player: m[1], data: { command: m[2] } };
  if ((m = RE.start.exec(msg))) return { ...base, type: 'server_start', data: { version: m[1] } };
  if ((m = RE.ready.exec(msg))) return { ...base, type: 'server_ready', data: { startupSec: parseFloat(m[1].replace(',', '.')) } };
  if (RE.stop.test(msg)) return { ...base, type: 'server_stop' };

  // deaths: "<player> <death text>"
  if ((m = RE.deathHead.exec(msg))) {
    const [, player, rest] = m;
    for (const [re, cause] of KILLER_RULES) {
      const d = re.exec(rest);
      if (d) return { ...base, type: 'death', player, cause, killer: d[1], data: { weapon: d[2] ?? null, text: rest } };
    }
    for (const [re, cause] of CAUSE_RULES) {
      if (re.test(rest)) return { ...base, type: 'death', player, cause, data: { text: rest } };
    }
  }
  return { ...base, type: 'other', data: { message: msg } };
}

// Parse a whole log into events.
//   date          'YYYY-MM-DD' the log belongs to (logs only contain HH:MM:SS)
//   dateMode      'start' = date is the first day of the log (rolled files), 'end' = date is the last day (latest.log mtime)
//   tzOffsetMinutes  server local time offset from UTC (IST = 330); default 0
export function parseLog(text, { date, dateMode = 'start', tzOffsetMinutes = 0, keepIp = false, source = 'log' } = {}) {
  if (!date) throw new Error('parseLog needs a `date` (YYYY-MM-DD): log lines only contain a time of day');
  const [y, mo, d] = date.split('-').map(Number);

  // pass 1: split lines, count midnight rollovers (time of day going backwards)
  const parsed = [];
  let skipped = 0, rollovers = 0, prev = -1;
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const p = parseLine(line);
    if (!p) { skipped++; return; } // stack traces, wrapped lines, etc.
    if (prev !== -1 && p.secs < prev) rollovers++;
    prev = p.secs;
    parsed.push({ ...p, lineNo: i + 1, raw: line });
  });

  // pass 2: assign absolute timestamps
  let dayOffset = dateMode === 'end' ? -rollovers : 0;
  let last = -1;
  const seen = new Map(); // identical lines in the same second need distinct keys
  const players = new Set();
  const events = [];

  for (const p of parsed) {
    if (last !== -1 && p.secs < last) dayOffset++;
    last = p.secs;
    const ts = new Date(Date.UTC(y, mo - 1, d + dayOffset) + p.secs * 1000 - tzOffsetMinutes * 60000);
    const c = classify(p.msg, { keepIp });

    // pvp flag: killer is a player we've seen join in this log (best effort)
    if (c.type === 'join' || c.type === 'login') players.add(c.player);
    if (c.type === 'death' && c.killer) c.data.pvp = players.has(c.killer);

    // key is independent of the file name, so latest.log and its rolled copy don't double-import
    const base = `${ts.toISOString()}|${p.thread}|${p.msg}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const eventKey = createHash('sha1').update(`${base}|${n}`).digest('hex').slice(0, 24);

    events.push({
      eventKey, ts, type: c.type, player: c.player, cause: c.cause, killer: c.killer,
      level: p.level, thread: p.thread, data: c.data, raw: p.raw, source, lineNo: p.lineNo,
    });
  }
  return { events, skipped };
}
