// Pair join/leave events into play sessions.
// Pass events from ALL log files in chronological order so sessions can span files.
export function buildSessions(events) {
  const open = new Map(); // player -> joinedAt
  const sessions = [];

  const push = (player, joinedAt, leftAt, endedBy) => {
    sessions.push({
      sessionKey: `${player}|${joinedAt.toISOString()}`,
      player,
      joinedAt,
      leftAt,
      durationSec: leftAt ? Math.round((leftAt - joinedAt) / 1000) : null,
      endedBy,
    });
  };

  for (const e of events) {
    if (e.type === 'join') {
      // join while already "online" means we missed a leave (crash / truncated log)
      if (open.has(e.player)) push(e.player, open.get(e.player), null, 'unknown');
      open.set(e.player, e.ts);
    } else if (e.type === 'leave' && open.has(e.player)) {
      push(e.player, open.get(e.player), e.ts, 'leave');
      open.delete(e.player);
    } else if (e.type === 'server_stop') {
      for (const [p, at] of open) push(p, at, e.ts, 'server_stop');
      open.clear();
    } else if (e.type === 'server_start') {
      // a fresh start with players still "online" means the server crashed
      for (const [p, at] of open) push(p, at, null, 'unknown');
      open.clear();
    }
  }
  // still online at the end of the data
  for (const [p, at] of open) push(p, at, null, 'open');
  return sessions;
}
