import { fbGet } from './firebase.js';

// Shared runtime state (kept in its own file so modules do not import each other in circles).
export const botStats = {
  messages: 0,
  online: 0,
  pairs: 0,
  startedAt: Date.now(),
  ownerJid: '',
  linked: 0,
  errors: 0,
  runtimeErrors: [],
  totalOnline: 0,      // bots online on ALL servers (from the shared Firebase registry)
  serversOnline: 0,
  totalsAt: 0
};

const SERVER_ID = String(process.env.SERVER_ID || process.env.RAILWAY_SERVICE_NAME || process.env.HOSTNAME || `server-${process.pid}`).replace(/[^\w.-]/g, '_');
const LIVE_MS = 75000;   // a server that has not sent a heartbeat for 75 s is treated as offline (same rule as the dashboard)
let refreshing = false;

// Adds up the online bots of every live server. This server always uses its own live number; the others come from their heartbeat.
export async function refreshTotals() {
  if (refreshing) return;
  refreshing = true;
  try {
    const all = Object.values((await fbGet('servers')) || {});
    const now = Date.now();
    let total = botStats.online, servers = botStats.online > 0 ? 1 : 0;
    for (const x of all) {
      if (!x || x.id === SERVER_ID) continue;
      if (now - Number(x.at || 0) >= LIVE_MS) continue;
      const n = Number(x.bots || 0);
      if (n > 0) { total += n; servers++; }
    }
    botStats.totalOnline = total; botStats.serversOnline = servers; botStats.totalsAt = now;
  } catch { /* Firebase unreachable: the menu falls back to this server's own count */ }
  finally { refreshing = false; }
}

// What the menu shows. Never blocks: returns the last known total and refreshes it in the background when it is getting old.
export function onlineSummary() {
  if (Date.now() - botStats.totalsAt > 10000) refreshTotals();
  const fresh = Date.now() - botStats.totalsAt < 120000;
  const total = fresh ? Math.max(botStats.totalOnline, botStats.online) : botStats.online;
  const servers = fresh ? Math.max(botStats.serversOnline, botStats.online > 0 ? 1 : 0) : (botStats.online > 0 ? 1 : 0);
  return { total, servers };
}
