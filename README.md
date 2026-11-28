# mc-log-to-db

Turn Minecraft (Java) server logs into structured events and play sessions, and store them in a database through Prisma. Zero runtime dependencies; Prisma is optional.

```
latest.log  ->  events (join, leave, death, chat, advancement, ...)  ->  sessions  ->  your DB
```

## Install

```bash
npm install mc-log-to-db
```

Needs Node 18.3+.

## Try it without a database

```bash
npx mc-log-to-db stats logs/latest.log
npx mc-log-to-db parse logs/2026-11-28-1.log.gz > events.jsonl
```

## Save to a database (Prisma + MongoDB)

1. Print the models and paste them into your `schema.prisma`:

   ```bash
   npx mc-log-to-db schema
   ```

2. Generate the client and push the indexes:

   ```bash
   npx prisma generate
   npx prisma db push
   ```

3. Import (pass files oldest to newest):

   ```bash
   DATABASE_URL="mongodb+srv://..." npx mc-log-to-db import logs/2026-11-27-1.log.gz logs/latest.log --tz-offset 330
   ```

Imports are idempotent: run them again, or import `latest.log` and later its rolled copy, and nothing is duplicated.

### From code

```js
import { PrismaClient } from '@prisma/client';
import { parseFiles, saveToPrisma } from 'mc-log-to-db';

const prisma = new PrismaClient();
const data = parseFiles(['logs/latest.log'], { tzOffsetMinutes: 330 });
console.log(await saveToPrisma(prisma, data));
```

## Options

| Option | Meaning |
| --- | --- |
| `--date YYYY-MM-DD` | Date of the log. Default: from the filename (`2026-11-28-1.log`), else the file's modified date |
| `--tz-offset <min>` | Server timezone offset from UTC, e.g. `330` for IST. Default `0` |
| `--keep-ip` | Store player IPs. Off by default because IPs are personal data |
| `--batch <n>` | Insert batch size. Default `500` |

Log lines only contain a time of day, so the date comes from the filename or `--date`. Midnight rollovers inside a file are detected automatically.

## Event types

`join`, `leave`, `login` (entity id and coordinates), `disconnect` (reason), `chat`, `death` (`cause`, `killer`, `data.weapon`, `data.pvp`), `advancement` (`data.kind` is advancement, challenge or goal), `command`, `server_start`, `server_ready`, `server_stop`, `server_message`, and `other` for everything else (kept, never dropped).

## Query cookbook (Prisma)

```js
// who dies the most?
await prisma.mcEvent.groupBy({
  by: ['player'], where: { type: 'death' }, _count: { _all: true },
  orderBy: { _count: { player: 'desc' } }, take: 5,
});

// what kills people?
await prisma.mcEvent.groupBy({ by: ['killer'], where: { type: 'death', killer: { not: null } }, _count: { _all: true } });

// total playtime per player (seconds)
await prisma.mcSession.groupBy({ by: ['player'], _sum: { durationSec: true } });

// everything one player did, newest first
await prisma.mcEvent.findMany({ where: { player: 'Steve' }, orderBy: { ts: 'desc' }, take: 50 });
```

The schema indexes `(type, ts)`, `(player, type)` and `killer`. To see them working, run a query in `mongosh` with `.explain("executionStats")` before and after `db push`, and compare `COLLSCAN` with `IXSCAN`.

## Limitations

- Vanilla, Paper, Spigot and Forge log formats are handled. Heavily modified logs may land in `other`.
- Death messages are matched against the known English vanilla set. Modded or translated messages are stored as `other`.
- The `data.pvp` flag is best effort: a killer counts as a player only if their join appears in the logs you pass in.
- The Prisma sink checks existing keys before inserting because `createMany({ skipDuplicates })` is not supported on MongoDB.

## License

MIT
