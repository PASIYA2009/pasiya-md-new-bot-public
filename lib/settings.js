import { readStore, writeStore, loadStore } from './store.js';
import { currentSessionId, isMainSession } from './session-context.js';
import { config } from '../config.js';
import { fbGet } from './firebase.js';

// The AI key and the AI mode belong to ONE linked WhatsApp number each: the main bot keeps the old store names,
// every other linked number gets its own (secrets_<id>, aiprefs_<id>).
const scoped = (name) => (isMainSession() ? name : `${name}_${currentSessionId()}`);

export const defaults = {
  mode: 'public',
  replyMode: 'number',    // 'both' = number + button | 'button' = buttons only | 'number' = numbers only (.replymode) 
  buttonMode: false,      // legacy flag, kept in sync with replyMode (true unless 'number')
  fakeQuote: true,
  autoReact: true,
  premiumSticker: false,  // send a saved sticker instead of the emoji auto react
  premiumStickerWhere: 'public', // public (everywhere) | private (own chat) | inboxonly | grouponly
  premiumStickerCount: '1',     // stickers per message: '1'..'5' | 'random'
  premiumStickerOrder: 'random', // random | order (one after another, as saved)
  premiumStickerStyle: 'reaction', // reaction (on the message) | chat (sticker reply)
  premiumStickerFor: 'normal',  // normal (ordinary messages, commands keep the emoji) | all | commands
  premiumStickerCollect: 'all', // save premium stickers from: all | mine | off
  premiumStickerFrom: 'both',   // both | mine (own 20 favourites) | shared (collected by all bots)
  autoTyping: false,
  onlineVisibility: 'hidden', // hidden | everyone | owner
  statusSeen: true,
  statusReact: true,
  botName: 'PASIYA MD',
  maxSessions: Math.max(1, Number(process.env.MAX_SESSIONS || 6)),
  serverLimits: {},
  botLogo: './media/pasiya-md.jpg',
  reaction: '✨',
  reactions: {},          // per-command reaction overrides
  aiName: '',             // name of the AI assistant ('' = PASIYA AI) - changed from the web panel
  aiGroups: false,        // AI auto-reply also answers in groups (web panel)
  statusEmoji: '',        // emoji(s) for status auto react, e.g. "❤️ 😍 🔥" ('' = the default heart-style pool)
  statusEmojiRandom: true, // true = a different emoji from the list each time | false = always the first one
  antiDelete: true,       // send deleted messages to the bot inbox
  welcomeOn: false,       // .welcome greeting for new private chats
  autoReply: false,       // .autoreply keyword replies
  newYearOn: false,       // .newyear auto reply (2027-01-01 to 01-03)
  csongCaption: '',       // extra text appended to .csong channel posts
  csongChannel: '',       // default channel jid for .csong with media (set with .csongch)
  csongChannelName: ''
};
// Settings every linked number can change for ITSELF (via WhatsApp commands or the web panel).
// Everything else (server limits, bot logo, cookies...) stays shared and is controlled by the main owner only.
export const USER_KEYS = ['mode', 'replyMode', 'buttonMode', 'fakeQuote', 'autoReact', 'premiumSticker', 'premiumStickerWhere', 'premiumStickerCount', 'premiumStickerOrder', 'premiumStickerStyle', 'premiumStickerFor', 'premiumStickerCollect', 'premiumStickerFrom', 'autoTyping', 'onlineVisibility', 'statusSeen', 'statusReact', 'botName', 'reaction', 'reactions', 'channelReactions', 'csongCaption', 'csongChannel', 'csongChannelName', 'aiMode', 'aiName', 'aiGroups', 'statusEmoji', 'statusEmojiRandom', 'antiDelete', 'welcomeOn', 'autoReply', 'newYearOn'];
const pickUser = (o = {}) => Object.fromEntries(Object.entries(o).filter(([k, v]) => USER_KEYS.includes(k) && v !== undefined));
const userStore = (id) => `settings_${id}`;
const isMainId = (id) => id === config.sessionId;

// loadSettings()      = the main bot's settings (called once at start-up)
// loadSettings(<id>)  = the AI key + AI mode of one linked number (called when that number connects)
export function loadSettings(id) {
  if (id) return Promise.all([loadStore(`secrets_${id}`, {}), loadStore(`aiprefs_${id}`, {}), loadStore(userStore(id), {}), loadStore(`greet_${id}`, {}), loadStore(`autoreply_${id}`, {}), loadStore(`newyear_${id}`, {})]);
  return Promise.all([loadStore('settings', defaults), loadStore('aiprefs', {}), loadStore(`greet_${config.sessionId}`, {}), loadStore(`autoreply_${config.sessionId}`, {}), loadStore(`newyear_${config.sessionId}`, {})]);
}

export const AI_MODES = ['off', 'cmd', 'chat', 'both'];   // off | .ai only | normal chat only | both
export function getAiMode() {
  const own = getSettings().aiMode;                      // set from the web panel
  if (AI_MODES.includes(own)) return own;
  const m = readStore(scoped('aiprefs'), {}).mode;       // older value saved by the removed .aimode command
  return AI_MODES.includes(m) ? m : 'cmd';
}
export const getAiName = () => String(getSettings().aiName || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 30) || 'PASIYA AI';
export function setAiMode(mode) {
  const name = scoped('aiprefs');
  writeStore(name, { ...readStore(name, {}), mode });
}
function normalize(stored) {
  const s = { ...defaults, ...stored };
  if (!['hidden', 'everyone', 'owner'].includes(s.onlineVisibility)) s.onlineVisibility = 'hidden';
  // Older saved settings only had buttonMode: map it to the new reply mode.
  if (!['both', 'button', 'number'].includes(stored.replyMode)) s.replyMode = stored.buttonMode ? 'both' : 'number';
  return s;
}
// The main bot reads the global store. A linked number reads the global store with its own overrides on top.
export function getSettings() {
  const base = readStore('settings', defaults);
  if (isMainSession()) return normalize(base);
  return normalize({ ...base, ...pickUser(readStore(userStore(currentSessionId()), {})) });
}
export function updateSettings(patch) {
  if (isMainSession()) {
    const next = { ...getSettings(), ...patch };
    writeStore('settings', next);
    return next;
  }
  const name = userStore(currentSessionId());
  writeStore(name, { ...readStore(name, {}), ...pickUser(patch) });
  return getSettings();
}

// ── used by the web panel (no WhatsApp session context, the id is passed in) ──
const viewOf = (own) => normalize({ ...readStore('settings', defaults), ...pickUser(own) });
async function ownFromFirebase(id) {
  try { return (await fbGet(`data/${userStore(id)}`)) || {}; } catch { return readStore(userStore(id), {}); }
}
export async function readUserSettings(id) {
  return isMainId(id) ? normalize(readStore('settings', defaults)) : viewOf(await ownFromFirebase(id));
}
export async function saveUserSettings(id, patch) {
  const clean = pickUser(patch);
  if (isMainId(id)) { const next = { ...getSettings(), ...clean }; writeStore('settings', next); return normalize(next); }
  const next = { ...pickUser(await ownFromFirebase(id)), ...clean };
  writeStore(userStore(id), next);
  return viewOf(next);
}
// Pull web-panel changes into memory on the server that runs these numbers.
export const refreshUserSettings = (ids) => Promise.all(ids.map((id) => loadStore(userStore(id), {}).catch(() => {})));

// Secrets (AI API key) live in their own store so they are never mixed with normal settings.
export const loadSecrets = () => loadStore('secrets', {});
export const getSecret = (k) => String(readStore(scoped('secrets'), {})[k] || '');
export function setSecret(k, v) {
  const name = scoped('secrets');
  const next = { ...readStore(name, {}) };
  if (v) next[k] = v; else delete next[k];
  writeStore(name, next);
}
