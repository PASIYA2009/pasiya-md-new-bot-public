import { config } from './config.js';
import { startWebServer } from './lib/web.js';
import { bootBot, flushAuth } from './lib/connection.js';
import { loadSettings, loadSecrets } from './lib/settings.js';
import { loadStickers } from './lib/premium-sticker.js';
import { loadGroups } from './lib/groups.js';
import { loadCookies } from './lib/cookies.js';
import { flushStores } from './lib/store.js';
import { startJanitor } from './lib/janitor.js';
import { loadBotImage } from './lib/handler.js';
import { botStats } from './lib/stats.js';
import { fbSet } from './lib/firebase.js';

function recordRuntimeError(error) {
  botStats.errors = (botStats.errors || 0) + 1;
  const entry = { at: Date.now(), message: String(error?.message || error).slice(0, 500), serverId: process.env.SERVER_ID || process.env.HOSTNAME || 'server', botId: process.env.SESSION_ID || 'main' };
  botStats.runtimeErrors = [...(botStats.runtimeErrors || []), entry].slice(-100);
  fbSet(`runtimeErrors/${Date.now()}-${process.pid}`, entry).catch(() => {});
}


// Nothing may ever kill the process (Railway would restart-loop).
process.on('unhandledRejection', (e) => { recordRuntimeError(e); console.error('⚠️ unhandledRejection:', e?.stack || e); });
process.on('uncaughtException', (e) => { recordRuntimeError(e); console.error('⚠️ uncaughtException:', e?.stack || e); });

// Railway sends SIGTERM on every redeploy: save the session + settings first, then exit.
let closing = false;
async function shutdown(sig) {
  if (closing) return;
  closing = true;
  console.log(`${sig} received, saving data before exit...`);
  setTimeout(() => process.exit(0), 5000).unref?.();
  try { await flushAuth(); await flushStores(); } catch {}
  process.exit(0);
}
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => shutdown(sig));

console.log('🚀 PASIYA MD build v1.48 (low RAM/CPU) (baileys 7.1.0, Android)');
startWebServer(); // start first so Railway's health check passes immediately
startJanitor();
// On a Railway redeploy the OLD container is still running for a few seconds and saves its latest WhatsApp keys when it gets SIGTERM.
// If the NEW one loads the session before that, it starts with stale keys and cannot decrypt commands. So wait a bit first.
const BOOT_DELAY_MS = Number(process.env.BOOT_DELAY_MS ?? (process.env.RAILWAY_ENVIRONMENT ? 15000 : 0));
(async () => {
  if (BOOT_DELAY_MS > 0) {
    console.log(`⏳ Waiting ${Math.round(BOOT_DELAY_MS / 1000)}s so the old deploy can save its session first...`);
    await new Promise((r) => setTimeout(r, BOOT_DELAY_MS));
  }
  await loadSettings();
  await loadStickers(config.sessionId);
  await loadSecrets();
  await loadGroups();
  await loadCookies();
  await loadBotImage();
  console.log(`📦 Settings loaded | session id: ${config.sessionId}`);
  await bootBot();
})().catch((e) => console.error('❌ PASIYA MD failed to start:', e?.stack || e));

