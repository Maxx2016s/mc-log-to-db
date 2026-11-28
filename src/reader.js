import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseLog } from './parser.js';
import { buildSessions } from './sessions.js';

const iso = (d) => d.toISOString().slice(0, 10);

// Rolled logs are named 2026-11-28-1.log(.gz) -> the date is in the name
export function dateFromFilename(file) {
  const m = path.basename(file).match(/^(\d{4}-\d{2}-\d{2})-\d+\.log(?:\.gz)?$/);
  return m ? m[1] : null;
}

export function readLogFile(file) {
  const buf = fs.readFileSync(file);
  return (file.endsWith('.gz') ? zlib.gunzipSync(buf) : buf).toString('utf8');
}

// Parse one file. Date priority: explicit option > date in filename > file mtime (latest.log).
export function parseFile(file, opts = {}) {
  let date = opts.date, dateMode = 'start';
  if (!date) {
    date = dateFromFilename(file);
    if (!date) {
      // latest.log: mtime is the END of the log, so we count back over midnight rollovers
      date = iso(fs.statSync(file).mtime);
      dateMode = 'end';
    }
  }
  return parseLog(readLogFile(file), { ...opts, date, dateMode, source: path.basename(file) });
}

// Parse many files, merge, sort by time, build sessions.
export function parseFiles(files, opts = {}) {
  const events = [];
  let skipped = 0;
  for (const f of files) {
    const r = parseFile(f, opts);
    events.push(...r.events);
    skipped += r.skipped;
  }
  events.sort((a, b) => a.ts - b.ts); // stable sort keeps same-second lines in file order
  return { events, sessions: buildSessions(events), skipped };
}

// Quick in-memory summary (used by the `stats` command, no DB needed)
export function summarize({ events, sessions }) {
  const byType = {}, killers = {}, causes = {}, playtime = {};
  for (const e of events) {
    byType[e.type] = (byType[e.type] ?? 0) + 1;
    if (e.type === 'death') {
      causes[e.cause] = (causes[e.cause] ?? 0) + 1;
      if (e.killer) killers[e.killer] = (killers[e.killer] ?? 0) + 1;
    }
  }
  for (const s of sessions) if (s.durationSec != null) playtime[s.player] = (playtime[s.player] ?? 0) + s.durationSec;
  const top = (o, n = 5) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n);
  return { byType, topKillers: top(killers), topCauses: top(causes), playtimeSec: top(playtime, 10) };
}
