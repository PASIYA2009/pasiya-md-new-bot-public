// Removes servers that no longer exist (old Hostless / Railway deploys) from Firebase and hands their sessions to live servers.
const LIVE_MS = 90 * 1000;          // heartbeat newer than this = usable destination
const DEAD_MS = 10 * 60 * 1000;     // heartbeat older than this = safe to remove

// Pure planning step (no database writes).
export function planCleanup({ servers = {}, history = {}, registry = {}, limits = {}, selfId, now = Date.now() }) {
  const age = (id) => (id === selfId ? 0 : servers[id] ? now - Number(servers[id].at || 0) : Infinity);
  const known = new Set([...Object.keys(servers), ...Object.keys(history), ...Object.keys(limits),
    ...Object.values(registry).map((r) => String(r?.serverId || '')).filter(Boolean)]);
  const dead = [...known].filter((id) => age(id) > DEAD_MS).sort();
  const deadSet = new Set(dead);
  const live = [...new Set([selfId, ...Object.keys(servers)])].filter((id) => age(id) < LIVE_MS).map((id) => {
    const assigned = Object.values(registry).filter((r) => r && !r.main && r.serverId === id).length;
    return { id, priority: Number(servers[id]?.priority || 100), max: Number(limits[id] || servers[id]?.maxSessions || 6),
      used: Math.max(assigned, Number(servers[id]?.usedSessions || 0)) };
  }).sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

  const moves = []; let waiting = 0;
  for (const [key, r] of Object.entries(registry)) {
    if (!r || r.main || r.pending || (r.serverId && !deadSet.has(r.serverId))) continue;
    const free = live.filter((s) => s.used < s.max).sort((a, b) => a.used / a.max - b.used / b.max || a.priority - b.priority)[0];
    if (!free) { waiting++; continue; }
    free.used++;
    moves.push({ key, from: r.serverId || '', to: free.id });
  }
  return { dead, live: live.map((s) => s.id), moves, waiting };
}
