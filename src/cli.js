#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseFiles, summarize } from './reader.js';
import { saveToPrisma } from './sink-prisma.js';

const HELP = `mc-log-to-db - turn Minecraft server logs into database events

Usage:
  mc-log-to-db parse  <logs...> [options]   print events as JSON lines
  mc-log-to-db stats  <logs...> [options]   print a quick summary (no DB needed)
  mc-log-to-db import <logs...> [options]   save to your DB via Prisma (needs DATABASE_URL)
  mc-log-to-db schema                       print the Prisma models to paste into schema.prisma

Pass log files in chronological order. Supports latest.log and rolled *.log / *.log.gz files.

Options:
  --date <YYYY-MM-DD>     date for the log (default: from filename, else file mtime)
  --tz-offset <minutes>   server timezone offset from UTC, e.g. 330 for IST (default 0)
  --keep-ip               store player IPs (off by default, they are personal data)
  --batch <n>             insert batch size for import (default 500)
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    date: { type: 'string' },
    'tz-offset': { type: 'string', default: '0' },
    'keep-ip': { type: 'boolean', default: false },
    batch: { type: 'string', default: '500' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

const [cmd, ...files] = positionals;

if (!cmd || values.help || cmd === 'help') {
  console.log(HELP);
  process.exit(0);
}

if (cmd === 'schema') {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const schema = fs.readFileSync(path.join(here, '..', 'prisma', 'schema.prisma'), 'utf8');
  // only print the models, so it can be pasted into an existing schema
  console.log(schema.slice(schema.indexOf('model ')));
  process.exit(0);
}

if (!['parse', 'stats', 'import'].includes(cmd) || files.length === 0) {
  console.error(HELP);
  process.exit(1);
}

const opts = {
  date: values.date,
  tzOffsetMinutes: Number(values['tz-offset']),
  keepIp: values['keep-ip'],
};
const result = parseFiles(files, opts);
console.error(`parsed ${result.events.length} events, ${result.sessions.length} sessions (${result.skipped} non-log lines skipped)`);

if (cmd === 'parse') {
  for (const e of result.events) console.log(JSON.stringify(e));
} else if (cmd === 'stats') {
  console.log(JSON.stringify(summarize(result), null, 2));
} else {
  // load @prisma/client from the user's project, since the generated client lives there
  const req = createRequire(path.join(process.cwd(), 'noop.js'));
  let PrismaClient;
  try {
    ({ PrismaClient } = req('@prisma/client'));
  } catch {
    console.error('Could not load @prisma/client from this project. Run `npx prisma generate` first.');
    process.exit(1);
  }
  const prisma = new PrismaClient();
  try {
    const r = await saveToPrisma(prisma, result, { batchSize: Number(values.batch) });
    console.error(`events inserted: ${r.eventsInserted}, already present: ${r.eventsSkipped}, sessions written: ${r.sessionsWritten}`);
  } finally {
    await prisma.$disconnect();
  }
}
