// Tells the owner on WhatsApp what was changed from the web panel, and loads the new files right away.
import { config } from '../config.js';
import { takeWebChanges, getSettings } from './settings.js';
import { runInSession } from './session-context.js';
import { getOpenSockets } from './connection.js';
import { loadBotImage, getBotImage } from './bot-logo.js';
import { prepareMedia, syncAutoCall } from './auto-call.js';

const NAMES = { mode: 'Bot Mode', replyMode: 'Reply Mode', botName: 'Bot Name', botLogo: 'Bot Logo', callAudio: 'Voice Call Audio', callVideo: 'Video Call Video', callNumbers: 'Call Numbers', callMode: 'Auto Call Mode', autoVoiceCall: 'Auto Voice Call', autoVideoCall: 'Auto Video Call' };
const label = (k) => NAMES[k] || k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
const show = (k, v) => (['botLogo', 'callAudio', 'callVideo'].includes(k) ? (v ? 'file' : 'none') : typeof v === 'boolean' ? (v ? 'ON ✅' : 'OFF ❌') : typeof v === 'object' ? 'updated' : String(v || '-'));

export function checkWebChanges(id) {
  const S = getOpenSockets().find((x) => x.id === id);
  if (!S?.phone) return Promise.resolve();
  return runInSession({ id, ownerJid: () => `${S.phone}@s.whatsapp.net` }, async () => {
    const changes = takeWebChanges();
    if (!changes.length) return;
    const to = `${S.phone}@s.whatsapp.net`;
    const lines = changes.map((c) => (['botLogo', 'callAudio', 'callVideo'].includes(c.key)
      ? `• ${label(c.key)}: ${c.after ? (c.before ? 'replaced' : 'added') : 'removed'}`
      : `• ${label(c.key)}: ${show(c.key, c.before)} ➜ *${show(c.key, c.after)}*`));
    const text = `🌐 *WEB SETTINGS CHANGED*\n\n${lines.join('\n')}`;
    const changed = new Set(changes.map((c) => c.key));
    await loadBotImage();
    const logo = changed.has('botLogo') ? getBotImage() : null;
    await S.sock.sendMessage(to, logo ? { image: logo, caption: text } : { text });
    for (const [key, isVideo] of [['callAudio', false], ['callVideo', true]]) {
      if (!changed.has(key) || !getSettings()[key]) continue;
      try { await prepareMedia(isVideo, getSettings()); await S.sock.sendMessage(to, { text: `✅ ${label(key)} is loaded on the bot and ready for calls.` }); }
      catch (e) { await S.sock.sendMessage(to, { text: `❌ ${label(key)} could not be loaded: ${String(e?.message || e).slice(0, 150)}\nSet it again with *.autocall set*.` }); }
    }
    await syncAutoCall();
  }).catch((e) => console.error(`⚠️ [${id}] web change notice failed:`, e?.message || e));
}
export const checkAllWebChanges = () => Promise.all(getOpenSockets().map((s) => checkWebChanges(s.id)));
export const mainId = config.sessionId;
