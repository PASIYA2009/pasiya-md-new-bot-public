import os from 'os';
import { readFileSync, statSync, createWriteStream, mkdirSync, copyFileSync } from 'fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { botStats, onlineSummary } from './stats.js';
import { currentSession, currentSessionId, isMainSession, currentOwnerJid } from './session-context.js';
import { convertToVoice, cleanup } from './downloader.js';
import { ytInfo as ytInfoApi, safeName, classifyYtError, ytDiagnose, ytThumbnail } from './youtube.js';   // search / info only
import { downloadSongFile, downloadVideoFile } from './pasiya-yt.js';                                      // .song / .play / .video downloads = PASIYA API
import { captureViewOnce, getCaptured, deliver as deliverViewOnce, captureNow, release as releaseViewOnce } from './viewonce.js';
import { rememberMessage, revokedId, revokedFromUpdates, reportDeleted } from './antidelete.js';
import { handleStatusEvent } from './status.js';
import { makePaper, PAPER_TTL } from './paper.js';
import { makeSettings, SETTINGS_TTL } from './settings-cmd.js';
import { fetchToFile as downloadToFile, convertMedia, cleanupMedia } from './media.js';
import { downloadWhatsAppMedia, cleanupWa, videoToSticker, getMediaMessage, getContextInfo, getQuotedMessage, unwrap, toSticker, videoToAudioSticker } from './whatsapp-media.js';
import { askAI, aiKeyInfo, testAiKey, identityAnswer, parseActions, AI_RUNNABLE, aiName } from './ai.js';
import { webSearch } from './search.js';
import { scrapeMediaFire, isMediaFireUrl } from '../scrapers/mediafire.js';
import { isHttpUrl } from '../scrapers/document.js';
import { getGroupSettings, updateGroupSettings } from './groups.js';
import { getGreet, setGreet, firstContact } from './greet.js';
import { runNewYear, runNewYear2, newYearGreet } from './newyear.js';
import { runNewYear3, newYear3Reply, newYear3Active } from './newyear3.js';
import { sendCard, parseCardInput } from './cards.js';
import { runGame, GAMES } from './games.js';
import { EMOJI_CATEGORY_LIST, runEmojiMix, resolveCategory, emojiMixListText } from './emojimix.js';
import { blockEntry, changeBlock, blockText } from './sticker-block.js';
import { getCricket } from './cricket.js';
import { listReplies, parsePairs, addReplies, removeReply, clearReplies, findReply, MAX_REPLIES } from './autoreply.js';
import { parsePoll, sendPoll } from './poll.js';
import { postStatus, loadAudience, addNumbers, replaceAudience, clearAudience, extractNumbers, watchStatusAcks, contactList, saveContacts, saveChoice, loadBook, resyncContacts, learnContact } from './status-post.js';
import { addStatusSchedule, listStatusSchedules, cancelStatusSchedule } from './status-scheduler.js';
import { getSettings, updateSettings, loadSettings, refreshUserSettings, setSecret, getAiMode, setAiMode } from './settings.js';
import { callReport, prepareMedia, setCallMedia, syncAutoCall, callNumbers, saveNumbers, cleanNumber, MAX_NUMBERS, MAX_SOURCE_BYTES } from './auto-call.js';
import { getBotImage, loadBotImage, setBotLogo, resetBotLogo, MAX_LOGO_BYTES } from './bot-logo.js';
import { issueWebPassword } from './user-auth.js';
import { saveCookies, clearCookies, cookiesInfo } from './cookies.js';
import { isFacebookUrl } from '../scrapers/facebook.js';
import { isTikTokUrl } from '../scrapers/tiktok.js';
import { heavy } from './limiter.js';
import { sendButtons, sendCopyCard, sendMenuCard, buttonTest, buttonNodeVariant, setButtonNodeVariant, NODE_VARIANTS, getLastButtonError, buttonImageOn, setButtonImage, setButtonQuote } from './buttons.js';
import { getSocialInfo, downloadSocialVideo, downloadSocialAudio, downloadTikTokVideo, cleanupSocial } from './social-downloader.js';
import { Readable, Transform, PassThrough } from 'stream';
import { pipeline } from 'node:stream/promises';
import { sendSoundSticker } from './sound-sticker.js';
import { getNews, getWeather, getSlWeather, NEWS_SOURCES } from './news.js';
import { cacheMessage } from './msg-cache.js';
import { phSearch, phDetails, phDownload, xnxxSearch, xnxxDetails, xnxxDownload, xnxxBlockedQuery, youxSearch, youxDetails, youxDownload, cleanupAdult, nsfwEnabled, nsfwInGroups } from './adult.js';   // 18+ (.ph, .xnxx, .youx)
import { csSearch, csDetails, csDirect, csTitle, CS_REFERER } from './cinesubz.js';   // .cinesubz movies
import { bsSearch, bsDetails, bsDirect, bsTitle, BS_REFERER } from './baiscopes.js';   // .baiscopes movies
import { parseLogoInput, makeLogos } from './logo.js';   // .logo
import { parseNic } from './nic.js';   // .nic
import { ssSearch, ssDetails, ssDirect, ssTitle, QRE, SS_REFERER } from './sinhalasub.js';
import { helpText, isEnglishArg } from './help.js';
import { MENUS, TITLES, MAIN_LABELS, buttonTextToId, CATEGORIES, OWNER_ONLY, ALIASES, COMMANDS, LEGACY_SETTING_COMMANDS, reactionFor } from './menus.js';
import { stickerAllowedHere, sendPremiumSticker, findSticker, addSticker, removeSticker, clearStickers, ownStickers, stickerCount, sharedCount, clearShared, MAX_SHARED, autoCapture, isOrdinaryMessage, mayReact, MAX_STICKERS } from './premium-sticker.js';
import { followChannel, parseChannelLink, reactToChannelPost, resolveChannel, numericId } from './channels.js';
import { handleChannelPost, createJob, getJob, processJobs } from './channel-tools.js';
import { parseChannelInput, postSongToChannel, postMediaToChannel } from './channel-song.js';
import { gptAnswer, makeQr, shortenUrl, ttsFile, rmFile, gdriveResolve } from './pasiya-api.js';
import { parseCurrency, convertCurrency, webCheck, searchWallpapers, wallpaperGrid, aiImage, coderAnswer, findMediaLink, igDetails, mediaDownload, streamableInfo, wikiSearch } from './pasiya-tools.js';
import { sansBold, sansBoldItalic, greetingFor } from './fancy.js';

export { botStats };

const footer = config.footer;
const fetchToFile = downloadToFile;   // download a URL to a temp file (see media.js)

/* ───────────────────────── small helpers ───────────────────────── */

import { expandIds, learnPair, lidOf } from './jid.js';
const jidNum = (j) => String(j || '').split('@')[0].split(':')[0];

// Live statuses are remembered for 24 h (latest 300) so .save still works when the quoted reply carries no media data.
const statusCache = new Map();
function rememberStatus(message) {
  const id = message?.key?.id;
  if (!id || !message?.message) return;
  statusCache.set(id, message);
  if (statusCache.size > 120) statusCache.delete(statusCache.keys().next().value);
}
const isGroup = (jid) => String(jid).endsWith('@g.us');
const onoff = (v) => (v ? 'ON ✅' : 'OFF ❌');

// Reply mode (Settings ➜ Reply Mode):  both = number + button | button = buttons only | number = numbers only
const replyMode = () => getSettings().replyMode || 'number';
const showButtons = () => replyMode() !== 'number';
const AI_MODE_NAMES = { off: 'OFF ❌', cmd: '.ai ONLY', chat: 'NORMAL CHAT ONLY', both: '.ai + NORMAL CHAT' };
const AI_MODE_CYCLE = ['cmd', 'chat', 'both', 'off'];
function parseAiMode(v) {
  const s = String(v || '').trim().toLowerCase();
  if (/^(off|disable|disabled|0|no|false)$/.test(s)) return 'off';
  if (/^(ai|cmd|command|dot|\.ai|1|on|enable|true)$/.test(s)) return 'cmd';
  if (/^(chat|normal|normalchat|only|2)$/.test(s)) return 'chat';
  if (/^(both|all|ai\+chat|3)$/.test(s)) return 'both';
  return null;
}
const REPLY_MODE_NAMES = { both: 'NUMBER + BUTTON', button: 'BUTTON ONLY', number: 'NUMBER ONLY' };
const bullet = (i, label) => `${i} ➜ ${label}`;   // numbers are always shown, so nobody is stuck if the buttons do not show on a phone
function howTo(range = '') {
  const m = replyMode();
  if (m === 'button') return '👇 *TAP THE BUTTON BELOW*\nPress *SELECT* and choose an option.';
  if (m === 'both') return `🔢 *REPLY WITH THE NUMBER*${range ? ` (${range})` : ''}\n👇 …or tap the button below.`;
  return `🔢 *REPLY WITH THE NUMBER*${range ? ` (${range})` : ''}`;
}
function parseReplyMode(v) {
  const s = String(v || '').trim().toLowerCase();
  if (['1', 'both', 'number+button', 'number + button', 'numberbutton'].includes(s)) return 'both';
  if (['2', 'button', 'buttons', 'button only'].includes(s)) return 'button';
  if (['3', 'number', 'numbers', 'number only'].includes(s)) return 'number';
  return null;
}

function tsOf(message) {
  const t = message?.messageTimestamp;
  if (t == null) return 0;
  return typeof t === 'object' && typeof t.toNumber === 'function' ? t.toNumber() : Number(t) || 0;
}

function parseOnOff(v) {
  const s = String(v || '').trim();
  if (/^(on|enable|true|1|yes)$/i.test(s)) return true;
  if (/^(off|disable|false|0|no)$/i.test(s)) return false;
  return null;
}

// Every id/number that can identify the sender (WhatsApp may use a phone JID or a LID).
function senderCandidates(message, jid) {
  const k = message?.key || {};
  const list = [k.participant, k.participantAlt, k.participantPn, k.participantLid, k.senderPn, k.remoteJidAlt, message?.participant, isGroup(jid) ? null : jid];
  return expandIds(list.filter(Boolean));   // + the LID / phone-number counterpart of each id
}

// JID of the WhatsApp number that is running THIS message (each linked number is its own bot with its own owner).
function selfJid() { return currentSession() ? currentOwnerJid() : botStats.ownerJid; }

function ownerNumbers() {
  // OWNER_NUMBER from the env only counts for the main bot; a linked user owns just their own number.
  const set = new Set(isMainSession() ? String(config.ownerNumber || '').split(',').map(x => x.replace(/\D/g, '')).filter(Boolean) : []);
  for (const n of expandIds([selfJid()])) set.add(n);   // owner's phone number AND the owner's LID
  return set;
}

// Settings shared by every linked number (YouTube cookies = one file for the whole server): only the main bot's owner may change them.
// The AI key and the AI mode are per linked number, so every owner can change their own.
const MAIN_ONLY = new Set(['cookies', 'ytcheck']);
const mainOnlyBlocked = (action) => MAIN_ONLY.has(action) && !isMainSession();

function isOwner(message, jid) {
  if (message?.key?.fromMe) return true;
  const nums = ownerNumbers();
  return senderCandidates(message, jid).some(n => nums.has(n));
}

// These work ONLY for the numbers in OWNER_NUMBER (env), not for every linked number.
const ENV_OWNER_ONLY = new Set(['followchannel', 'channelreact', 'aikey', 'cookies', 'ytcheck', 'buttontest']);
function isEnvOwner(message, jid) {
  const nums = new Set(String(config.ownerNumber || '').split(',').map((x) => x.replace(/\D/g, '')).filter(Boolean));
  // fromMe: the sender is the bot's own number (jid is then the OTHER person, so it must not be checked)
  const ids = message?.key?.fromMe ? expandIds([selfJid()].filter(Boolean)) : senderCandidates(message, jid);
  return [...ids].some((n) => nums.has(n));
}

// .creact : OWNER_NUMBER, the main bot number and CREACT_NUMBERS may use every bot.
// Every other bot owner may use the bots whose owners joined with ".creact join".
function canCreact(message, jid) {
  if (isEnvOwner(message, jid)) return true;
  if (!message?.key?.fromMe) return false;   // typed by the bot number itself
  if (isMainSession()) return true;
  const allowedBots = String(process.env.CREACT_NUMBERS || '').split(',').map((x) => x.replace(/\D/g, '')).filter(Boolean);
  return [...expandIds([selfJid()].filter(Boolean))].some((n) => allowedBots.includes(String(n).replace(/\D/g, '')));
}

// The bot's own chat ("Message yourself" on the bot number). WhatsApp may use the phone JID or the LID for it.
function isSelfChat(jid, fromMe) {
  if (!fromMe || isGroup(jid)) return false;
  const me = selfJid();
  if (!me) return false;
  const n = jidNum(jid);
  return jidNum(me) === n || [...expandIds([me])].some((x) => jidNum(x) === n);
}

// Bot mode (same names as the web panel / .settings):
//   public    -> everywhere
//   private   -> ONLY the bot number's own chat (nobody else, no groups, no other chats)
//   inboxonly -> every private chat, never in groups (not even for the owner)
//   grouponly -> groups only (not even the owner in private chats, except .settings in the own chat so the owner can switch back)
function allowed(settings, jid, owner, selfChat = false, action = '') {
  if (action === 'save' && owner) return true;
  switch (settings.mode) {
    case 'private': return selfChat;
    case 'inboxonly': return !isGroup(jid);
    case 'grouponly': return isGroup(jid) || (selfChat && (action === 'settings' || action === 'apply' || action === 'autocall' || action === 'status' || action === 'statusadd'));
    default: return true;
  }
}

// One state per (chat + person) so two people in one group never mix up their menu replies.
// The key must be the SAME for the search message and the number / button reply, whichever id form (LID or phone JID) WhatsApp used for each of them.
// Before, the first of the sorted ids was used: it changed as soon as the LID <-> phone pair was learned, so the pending song / video choice was lost
// ("nothing happens after I send the number"). Now: the sender's LID if known, else the first id as delivered; a private chat ignores the chat jid form.
function sessionKey(message, jid) {
  const k = message?.key || {};
  const raw = [k.participant, k.participantAlt, k.participantPn, k.participantLid, k.senderPn, k.remoteJidAlt, message?.participant, isGroup(jid) ? null : jid].filter(Boolean);
  if (k.fromMe) return `${jid}|me`;
  const who = (raw.map((j) => lidOf(j)).find(Boolean) || String(raw[0] || 'x').split('@')[0].split(':')[0]);
  return isGroup(jid) ? `${jid}|${who}` : `dm|${who}`;
}

/* ───────────────────────── bot image ───────────────────────── */

export { loadBotImage };

/* ───────────────────────── per-user state (menus, prompts, choices) ───────────────────────── */

const TTL = { status: 10 * 60e3, medialink: 10 * 60e3, wall: 10 * 60e3, menu: 5 * 60e3, input: 5 * 60e3, download: 10 * 60e3, search: 10 * 60e3, movie: 10 * 60e3, paper: PAPER_TTL, settings: SETTINGS_TTL };
const sessions = new Map();

function getState(key) {
  const s = sessions.get(key);
  if (!s) return null;
  if (Date.now() - s.at > (TTL[s.kind] || 5 * 60e3)) { sessions.delete(key); return null; }
  return s;
}
function setState(key, s) { sessions.set(key, { ...s, at: Date.now() }); }
function clearState(key) { sessions.delete(key); }
setInterval(() => { for (const k of [...sessions.keys()]) getState(k); }, 5 * 60e3).unref?.();

/* ───────────────────────── message de-duplication ───────────────────────── */

const sentIds = new Set();   // messages the bot sent itself (never treat them as commands)
const seenIds = new Set();   // messages already handled (WhatsApp sometimes delivers twice)
function remember(set, id) { set.add(id); if (set.size > 800) set.delete(set.values().next().value); }

/* ───────────────────────── panels / texts ───────────────────────── */

function uptime() {
  let s = Math.floor((Date.now() - botStats.startedAt) / 1000);
  const d = Math.floor(s / 86400); s %= 86400;
  const h = Math.floor(s / 3600); s %= 3600;
  const m = Math.floor(s / 60); s %= 60;
  return `${d}d ${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
}

// Railway servers run in UTC, so the greeting/clock must be computed in the owner's timezone (default Sri Lanka).
const TZ = process.env.BOT_TIMEZONE || 'Asia/Colombo';
function localTime(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(date).reduce((o, p) => (o[p.type] = p.value, o), {});
  const hour = Number(parts.hour) % 24;
  const h12 = hour % 12 || 12;
  return { hour, date: `${parts.year}-${parts.month}-${parts.day}`, time: `${String(h12).padStart(2, '0')}:${parts.minute}:${parts.second} ${hour < 12 ? 'AM' : 'PM'}` };
}

const durText = (d) => (typeof d === 'number' || /^\d+$/.test(String(d || ''))) ? formatDuration(d) : (d || 'N/A');

function statusLine() {
  const now = localTime();
  const hour = now.hour;
  const g = greetingFor(hour);
  const greet = `${g.en.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())} ${g.icon}`;
  const mem = process.memoryUsage();
  const ram = `${Math.round(mem.rss / 1024 / 1024)} MB`;
  const total = `${Math.round(os.totalmem() / 1024 / 1024)} MB`;
  return `╭─「 🌟 *STATUS PANEL* 」
┃ 🔮 ${greet}
┃ ⏰ ${now.time}
┃ 📆 ${now.date}
┃ 🤖 *Bot:* ${getSettings().botName}
┃ 🟢 *Status:* ${botStats.online ? 'ONLINE' : 'OFFLINE'}
┃ ⚡ *Uptime:* ${uptime()}
┃ 🧠 *RAM:* ${ram} / ${total}
┃ 💻 *CPU:* ${os.cpus().length} cores
┃ 🖥️ *Platform:* ${os.platform()}
╰──────────────●`;
}

// ───────── menu design (box + fancy fonts + time based greeting) ─────────
const BAR = '━'.repeat(20);
function menuBox({ title, lines, greeting = false, info = [], note = '', mark = '⌬ ' }) {
  const out = [`┏${BAR}┓`, `┃      ${sansBold(title)}`, `┣${BAR}┫`];
  if (greeting) {
    const g = greetingFor(localTime().hour);
    out.push(`┃  ${g.icon} ${sansBoldItalic(g.en)}`, `┃  ${g.si}`, `┣${BAR}┫`);
  }
  if (info.length) out.push(...info.map((l) => `┃  ${l}`), `┣${BAR}┫`);
  out.push('┃', ...lines.map((l) => `┃  ${mark}${l}`), '┃');
  if (note) out.push(`┣${BAR}┫`, `┃  ${note}`);
  out.push(`┗${BAR}┛`);
  return out.join('\n');
}
const itemLine = (i, label) => `${sansBold(String(i + 1))}. ${sansBoldItalic(label)}`;

function sysLines(full = false) {
  const now = localTime();
  const ram = `${Math.round(process.memoryUsage().rss / 1024 / 1024)} MB`;
  const l = [`⏰ ${now.time}`, `📆 ${now.date}`, `⚡ Uptime: ${uptime()}`, `🧠 RAM: ${ram}${full ? ` / ${Math.round(os.totalmem() / 1024 / 1024)} MB` : ''}`, `🤖 Bots online: ${onlineSummary().total}`];
  if (full) l.push(`💻 CPU: ${os.cpus().length} cores`, `🖥️ Platform: ${os.platform()}`);
  else l.push(`📦 Commands: ${COMMANDS.size}`);
  return l;
}

// Any plain panel that starts with a "🏓 *TITLE*" heading is drawn in the same box style.
function boxify(text) {
  if (!text || /[┏╭┃]/.test(text)) return text;
  const lines = text.split(footer).join('').replace(/\s+$/, '').split('\n');
  const m = lines[0].match(/^([^\p{L}\p{N}*]*)\*([^*\n]{1,40})\*\s*$/u);
  if (!m) return text;
  const body = lines.slice(1);
  while (body.length && !body[0].trim()) body.shift();
  const out = [`┏${BAR}┓`, `┃  ${`${m[1].trim()} ${sansBold(m[2])}`.trim()}`, `┣${BAR}┫`, '┃', ...body.map((l) => (l.trim() ? `┃  ${l}` : '┃')), '┃', `┗${BAR}┛`];
  return `${out.join('\n')}\n\n${footer}`;
}

function mainMenu() {
  const s = getSettings();
  const lines = MENUS.main.map(([id, , name], i) => itemLine(i, MAIN_LABELS[id] || name));
  const how = replyMode() === 'number' ? '🔢 Reply with a number.' : '🔢 Reply with a number, or tap *SELECT* on the button below.';
  const info = sysLines();
  return `${menuBox({ title: s.botName, lines, greeting: true, info })}\n\n${how}\n\n${footer}`;
}

function menuText(cat) {
  const lines = MENUS[cat].map(([, , name], i) => itemLine(i, name));
  const note = cat === 'ai' ? 'Use: .ai your question' : cat === 'adult' ? '🔞 Adults only (18+). Use: .ph or .pornhub <name>' : '';
  const title = `${cat} menu`;
  const back = `\n\n${sansBold('0')} ➜ 📋 Main menu`;
  return `${menuBox({ title, lines, note })}${back}\n\n${footer}`;
}

const OWNER_INFO = {
  name: 'PASIDU ESHAN', location: 'Anuradhapura, Sri Lanka', role: 'Web Developer · Software Creator',
  skills: ['HTML', 'CSS', 'JavaScript', 'PHP', 'MySQL', 'Python'],
  website: 'https://pasiyaofc.vercel.app', whatsapp: 'https://wa.me/94741500792'
};
function ownerCard(isOwnerUser) {
  const o = OWNER_INFO;
  const lines = [`👤 *Name:* ${o.name}`, `📍 *Location:* ${o.location}`, `💼 *Role:* ${o.role}`, `🧠 *Skills:* ${o.skills.join(' · ')}`, `🌐 *Website:* ${o.website}`, `🤖 *Bot:* ${getSettings().botName}`];
  return `${menuBox({ title: 'owner', lines, mark: '' })}\n\n${footer}`;
}

function settingStatus(id) {
  const s = getSettings();
  switch (id) {
    case 'public': case 'private': case 'grouponly': return s.mode === id ? '✅' : '';
    case 'autoreact': return onoff(s.autoReact);
    case 'autotyping': return onoff(s.autoTyping);
    case 'statusseen': return onoff(s.statusSeen);
    case 'statusreact': return onoff(s.statusReact);
    case 'replymode': return REPLY_MODE_NAMES[s.replyMode] || '';
    case 'fakequote': return onoff(s.fakeQuote);
    case 'botname': return s.botName;
    case 'cookies': return cookiesInfo().count ? 'SET ✅' : 'NOT SET ❌';
    case 'aikey': return aiKeyInfo().set ? 'SET ✅' : 'NOT SET ❌';
    case 'aimode': return AI_MODE_NAMES[getAiMode()];
    default: return '';
  }
}

function settingsPanel() {
  const rows = MENUS.settings.map(([id, icon, name], i) => {
    const st = settingStatus(id);
    const isMode = ['public', 'private', 'grouponly'].includes(id);
    return `┃ ${replyMode() === 'button' ? '▫️' : `${i + 1}.`} ${icon} ${name}${st ? (isMode ? ` ${st}` : `: ${st}`) : ''}`;
  }).join('\n');
  return `╭─「 ⚙️ *SETTINGS* 」\n${rows}\n╰──────────────●\nMode and ON/OFF options change instantly.${replyMode() === 'button' ? '' : '\n\n0 ➜ 📋 Main menu'}\n\n${footer}`;
}

/* ───────────────────────── sending ───────────────────────── */

// Cosmetic "Meta AI" style quote card used for replies (toggle: .fakequote on|off)
function fakeQuote() {
  const name = getSettings().botName;
  return {
    key: { remoteJid: 'status@broadcast', fromMe: false, id: 'FAKE_META_ID_001', participant: '13135550002@s.whatsapp.net' },
    message: { contactMessage: { displayName: `@${name} 🧑‍💻`, vcard: `BEGIN:VCARD\nVERSION:3.0\nN:${name};;;;\nFN:${name}\nTEL;waid=13135550002:+1 313 555 0002\nEND:VCARD` } }
  };
}

const cardQuote = (q) => (getSettings().fakeQuote ? fakeQuote() : q);   // quote used on button cards (they go out through relayMessage, not the wrapped sendMessage)

// Website link shown just above the "powered by" footer on command replies (not on menus).
const BOT_LINK = 'https://pasiyaofc.vercel.app/bot';
export function addBotLink(jid, content) {
  if (/@(newsletter|broadcast)$/.test(String(jid))) return content;   // never on channel posts / status
  for (const k of ['text', 'caption']) {
    const v = content?.[k];
    const at = typeof v === 'string' ? v.lastIndexOf(footer) : -1;
    if (at >= 0 && !v.includes(BOT_LINK)) return { ...content, [k]: `${v.slice(0, at)}🔗 ${BOT_LINK}\n${v.slice(at)}` };
  }
  return content;
}

// Wraps the socket: swaps the quoted message for the fake card (when enabled) and remembers every message id
// the bot sends, so the bot can never react to / execute its own messages.
export function wrapSock(sock, original) {
  const fake = getSettings().fakeQuote;
  return new Proxy(sock, {
    get(target, prop) {
      if (prop === 'sendMessage') {
        return async (jid, content, opts) => {
          const { noLink, ...rest } = opts || {};
          const o = fake && rest.quoted === original ? { ...rest, quoted: fakeQuote() } : rest;
          const res = await target.sendMessage(jid, noLink ? content : addBotLink(jid, content), o);
          if (res?.key?.id) { remember(sentIds, res.key.id); if (res.message) cacheMessage(res.key.id, res.message); }   // answers WhatsApp's retry request -> no "Waiting for this message"
          return res;
        };
      }
      const v = target[prop];
      return typeof v === 'function' ? v.bind(target) : v;
    }
  });
}

// default (combined)  -> menu image + text + SELECT button in ONE message.
// MENU_CARD=safe      -> the normal text/image menu is ALWAYS sent first, then a small "tap SELECT" button card.
//                        If the button card does not show on a phone, the menu is still there and the numbers still work.
const MENU_CARD_COMBINED = String(process.env.MENU_CARD || 'combined').toLowerCase() !== 'safe';

async function sendPanel(sock, jid, caption, quoted, menu = null, isList = false) {
  if (!menu) caption = boxify(caption);
  const opts = { quoted, noLink: Boolean(menu) || isList };   // menus get no website link
  const sendPlain = async () => {
    try {
      return getBotImage()
        ? await sock.sendMessage(jid, { image: getBotImage(), caption }, opts)
        : await sock.sendMessage(jid, { text: caption }, opts);
    } catch (error) {
      console.error('Image panel failed:', error?.message || error);
      return sock.sendMessage(jid, { text: caption }, opts);
    }
  };
  if (menu && showButtons() && MENUS[menu]?.length) {
    const kind = menu === 'main' ? 'menu' : (menu === 'owner' || menu === 'settings') ? 'owner' : 'cmd';
    const rows = MENUS[menu].map(([id, icon, name]) => ({ id: `${kind}:${id}`, title: `${icon} ${name}` }));
    if (menu !== 'main') rows.push({ id: 'menu:menu', title: '📋 Main menu' });
    const heading = `${menu.toUpperCase()} MENU`;
    if (MENU_CARD_COMBINED) {
      const cardCaption = caption.split(footer).join('').replace(/\s+$/, '');   // the footer goes in WhatsApp's own footer line
      const res = await sendMenuCard(sock, jid, { caption: cardCaption, image: getBotImage(), heading, rows, footer, quoted: cardQuote(quoted), onSent: (id) => remember(sentIds, id), all: true });
      if (res.ok) {
        if (res.rest.length) await sendChoices(sock, jid, quoted, `${heading} (more)`, res.rest);   // a list holds 10 rows
        return;
      }
      console.error(`⚠️ Button card for the ${menu} menu could not be sent (${getLastButtonError()}) - sending the numbered text menu instead.`);
    } else {
      const sent = await sendPlain();   // the menu is always visible first
      try {
        const res = await sendMenuCard(sock, jid, { caption: '👇 *Tap SELECT to choose*', image: null, heading, rows, footer, quoted: cardQuote(quoted), onSent: (id) => remember(sentIds, id), all: true });
        if (res.ok && res.rest.length) await sendChoices(sock, jid, quoted, `${heading} (more)`, res.rest);
        else if (!res.ok) console.error(`⚠️ Button card for the ${menu} menu could not be sent (${getLastButtonError()}) - the numbered menu above still works.`);
      } catch (error) { console.error('Menu button card failed:', error?.message || error); }
      return sent;
    }
  }
  return sendPlain();
}

const say = (ctx, text) => ctx.sock.sendMessage(ctx.jid, { text }, { quoted: ctx.message });
// One message that is edited in place, instead of a new message for every step.
function liveMessage(ctx, key = null) {
  return async (text) => {
    if (key) { try { await ctx.sock.sendMessage(ctx.jid, { text, edit: key }); return key; } catch {} }
    key = (await say(ctx, text))?.key || null;
    return key;
  };
}
const PAIR_COOLDOWN = new Map();   // chat jid -> last .pair time
// Text with a copy button. false = buttons are off (NUMBER ONLY) or the card could not be sent: the caller sends plain text.
const copyCard = (ctx, body, code, label) => showButtons()
  && sendCopyCard(ctx.sock, ctx.jid, { body, footer, code, label, quoted: cardQuote(ctx.message), onSent: (id) => remember(sentIds, id) });
const panel = (ctx, text, menu) => sendPanel(ctx.sock, ctx.jid, text, ctx.message, menu);
// Paper menus: bot logo + text + tap buttons (button mode), or logo + numbered text (NUMBER ONLY). ALL rows go in ONE SELECT list (sections of 10).
async function sendPaperCard(ctx, caption, heading, rows) {
  const { sock, jid, message } = ctx;
  if (!showButtons()) return sendPanel(sock, jid, caption, message, null, true);
  const text = caption.split(footer).join('').replace(/\s+$/, '');   // the footer goes in WhatsApp's own footer line
  const onSent = (id) => remember(sentIds, id);
  try {
    if (buttonImageOn()) {
      const res = await sendMenuCard(sock, jid, { caption: text, image: getBotImage(), heading, rows, footer, quoted: cardQuote(message), onSent, all: true });
      if (res.ok) { if (res.rest.length) await sendChoices(sock, jid, message, `${heading} (more)`, res.rest); return; }
      console.error(`⚠️ Paper button card could not be sent (${getLastButtonError()}) - sending the numbered menu instead.`);
    } else {
      // button cards are text-only on this account: the logo + menu goes first, then the SELECT button card
      const sent = await sendPanel(sock, jid, caption, message, null, true);
      try {
        const res = await sendMenuCard(sock, jid, { caption: '👇 *Tap SELECT to choose*', image: null, heading, rows, footer, quoted: cardQuote(message), onSent, all: true });
        if (res.ok && res.rest.length) await sendChoices(sock, jid, message, `${heading} (more)`, res.rest);
      } catch (error) { console.error('Paper button card failed:', error?.message || error); }
      return sent;
    }
  } catch (error) { console.error('Paper menu card failed:', error?.message || error); }
  const sent = await sendPanel(sock, jid, caption, message, null, true);   // fallback: logo + numbered text, then plain buttons
  await sendChoices(sock, jid, message, heading, rows);
  return sent;
}
const paper = makePaper({ say, card: sendPaperCard, setState, clearState, footer, hint: () => howTo() });   // .paper (Education)
const settingsCmd = makeSettings({ say, card: sendPaperCard, setState, clearState, footer, hint: () => howTo() });   // .settings (owner): every web-panel setting from WhatsApp

// Tap buttons (Reply Mode: number + button / button only). Number replies keep working in every mode.
// If the buttons cannot be sent, a numbered text list is sent instead so nobody is ever stuck.
async function sendChoices(sock, jid, quoted, heading, rows, { menuRow = false } = {}) {
  if (!showButtons()) return false;
  const all = menuRow ? [...rows, { id: 'menu:menu', title: '📋 Main menu' }] : rows;
  const ok = await sendButtons(sock, jid, {
    heading, rows: all, footer, title: getSettings().botName,
    quoted: getSettings().fakeQuote ? fakeQuote() : quoted,
    onSent: (id) => remember(sentIds, id)
  });
  if (!ok) {
    const lines = rows.map((r, i) => `${i + 1} ➜ ${r.title}`).join('\n');
    try { await sock.sendMessage(jid, { text: `⚠️ Buttons are not supported on this chat/device.\n\n${lines}\n\n🔢 Reply with the number.` }, { quoted }); } catch {}
  }
  return ok;
}

async function sendMenuButtons(sock, jid, menu, quoted) {
  if (!showButtons()) return;
  const items = MENUS[menu];
  if (!items || !items.length) return;
  const kind = menu === 'main' ? 'menu' : (menu === 'owner' || menu === 'settings') ? 'owner' : 'cmd';
  return sendChoices(sock, jid, quoted, `${menu.toUpperCase()} MENU`, items.map(([id, icon, name]) => ({ id: `${kind}:${id}`, title: `${icon} ${name}` })), { menuRow: menu !== 'main' });
}

function canShowPresence(settings, owner) {
  const mode = ['hidden', 'everyone', 'owner'].includes(settings.onlineVisibility) ? settings.onlineVisibility : 'hidden';
  return mode === 'everyone' || (mode === 'owner' && Boolean(owner));
}
async function sendChatPresence(sock, jid, settings, owner, type) {
  if (!canShowPresence(settings, owner)) return;
  try { await sock.sendPresenceUpdate(type, jid); } catch {}
}
async function typing(sock, jid, settings, owner) {
  const mode = ['hidden', 'everyone', 'owner'].includes(settings.onlineVisibility) ? settings.onlineVisibility : 'hidden';
  // Re-apply the account-wide visibility after settings are changed on another API server.
  try { await sock.sendPresenceUpdate(mode === 'everyone' ? 'available' : 'unavailable'); } catch {}
  if (!settings.autoTyping || !canShowPresence(settings, owner)) return;
  try {
    await sock.sendPresenceUpdate('composing', jid);
    await new Promise(r => setTimeout(r, 450));
    await sock.sendPresenceUpdate('paused', jid);
  } catch {}
}

async function react(sock, jid, key, emoji) {
  // Baileys v7: the chat / sender can be a LID or a phone JID. Try the key as received first, then the same key addressed the other way.
  const alt = [];
  if (key?.remoteJidAlt) alt.push([key.remoteJidAlt, { ...key, remoteJid: key.remoteJidAlt }]);
  if (key?.participantAlt) alt.push([jid, { ...key, participant: key.participantAlt }]);
  const variants = [[jid, key], ...alt];
  let last;
  for (const [to, k] of variants) {
    try { await sock.sendMessage(to, { react: { text: emoji, key: k } }); return; }
    catch (error) { last = error; }
  }
  console.error(`Auto-react failed (${String(jid).split('@')[0]}):`, last?.message || last);
}

function extractText(message) {
  const m = unwrap(message?.message);
  if (!m) return '';
  let text = m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || m.documentMessage?.caption ||
    m.buttonsResponseMessage?.selectedButtonId || m.templateButtonReplyMessage?.selectedId || m.listResponseMessage?.singleSelectReply?.selectedRowId || '';
  const ir = m.interactiveResponseMessage;
  if (!text && ir) {
    let raw = ir.nativeFlowResponseMessage?.paramsJson || '';
    let p = {};
    try { p = JSON.parse(raw || '{}') || {}; } catch {}
    const picked = p.id || p.selectedId || p.selected_id || p.row_id || p.rowId || p.button_id || p.display_text || p.title || ir.body?.text || '';
    console.log(`🔘 button tap: name=${ir.nativeFlowResponseMessage?.name || '-'} params=${String(raw).slice(0, 160)} body=${String(ir.body?.text || '').slice(0, 60)}`);
    text = picked;
  }
  // if only the visible label came back (not our id), map it back to the right command
  if (text && (ir || m.listResponseMessage || m.buttonsResponseMessage || m.templateButtonReplyMessage) && !/^(menu|cmd|owner):[a-z]+$/i.test(String(text).trim()) && !/^\d+$/.test(String(text).trim())) {
    const mapped = buttonTextToId(text);
    if (mapped) text = mapped;
  }
  return String(text || '').trim();
}

function friendlyError(error, fallback = 'Unknown error') {
  const raw = String(error?.stderr || error?.message || fallback);
  const ytReason = classifyYtError(raw);
  if (ytReason === 'bot') {
    return '🤖 *YouTube temporarily rejected this server.*\nThe bot has paused further YouTube requests to avoid extending the restriction. Please wait for the cooldown to expire; changing player profiles or repeatedly retrying will not fix a datacenter-IP restriction.';
  }
  if (ytReason === 'rate-limit') {
    return '⏳ *YouTube rate limit reached.*\nRequests are temporarily paused. Please wait before trying again; repeated retries can extend the restriction.';
  }
  if (ytReason === 'cookies') {
    const have = cookiesInfo().count > 0;
    return `🍪 YouTube rejected the saved cookies. ${have ? 'The configured cookie file may be expired or invalid.' : 'No cookies are configured.'} The owner can remove or replace the cookie file with *.cookies* if a login is genuinely required. Never share a primary Google account password.`;
  }
  if (ytReason === 'age') return '🔞 This video is age-restricted. The owner must send logged-in YouTube cookies with *.cookies*.';
  if (ytReason === 'unavailable') return '🚫 This video is unavailable (removed, blocked in the server country, or a live/premiere that has not started).';
  if (/private video|login required|this video is private/i.test(raw)) return '🔒 This video is private or needs a login. Send cookies with *.cookies* if it is your own account.';
  if (/ENOENT/.test(raw) && /yt-dlp/i.test(raw)) return 'The downloader (yt-dlp) is not installed on the server.';
  if (/ffmpeg/i.test(raw) && /not installed/i.test(raw)) return 'ffmpeg is missing on the server. Run *npm install* again (it installs a bundled ffmpeg) or set FFMPEG_PATH.';
  return raw.replace(/^ERROR:\s*/i, '').slice(0, 300);
}

function formatViews(value) {
  if (value === undefined || value === null || value === 'N/A') return 'N/A';
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  return n.toLocaleString();
}

/* ───────────────────────── input prompts (so every menu number does something) ───────────────────────── */

const PROMPTS = {
  song: ['🎵 *SONG DOWNLOADER*', 'Send the *song name* or a YouTube link.\nExample: funk mandala'],
  play: ['▶️ *PLAY*', 'Send the *song name* or a YouTube link.'],
  video: ['🎬 *VIDEO DOWNLOADER*', 'Send the *video name* or a YouTube link.'],
  facebook: ['📘 *FACEBOOK DOWNLOADER*', 'Send a public *Facebook video link*.'],
  tiktok: ['🎵 *TIKTOK DOWNLOADER*', 'Send a *TikTok video link*.'],
  apk: ['📱 *APK DOWNLOADER*', 'Send a direct *APK download link*.'],
  cartoonlk: ['🧩 *CARTOONLK DOWNLOADER*', 'Send the *cartoon name* to search.\nExample: Ben 10'],
  sinhalasub: ['🍿 *SINHALASUB MOVIES*', 'Send the *movie name*.\nExample: spider man'],
  ph: ['🔞 *18+ PH VIDEO*', '⚠️ *Adults only (18+).*\nSend the *video name* to search.\nExample: yoga girl'],
  youx: ['🔞 *18+ YOUX VIDEO*', '⚠️ *Adults only (18+).*\nSend the *video name* to search.\nExample: milf'],
  xnxx: ['🔞 *18+ XNXX VIDEO*', '⚠️ *Adults only (18+).*\nSend the *video name* to search.\nExample: yoga girl'],
  cinesubz: ['🎞️ *CINESUBZ MOVIES*', 'Send the *movie name*.\nExample: avatar'],
  baiscopes: ['🎬 *BAISCOPES MOVIES*', 'Send the *movie name*.\nExample: spider man'],
  logo: ['🎨 *LOGO MAKER*', 'Send the *logo text*, and optionally the style after a *|*\nExample: Supun ofc\nExample: Supun ofc | anime\nExample: Supun ofc | gaming | dark red and gold, bold'],
  nic: ['🆔 *NIC CHECK*', 'Send a Sri Lankan *NIC number* to get the birthday, age and gender.\nExample: 861234567V or 198612300123'],
  gpt: ['🧠 *GPT*', 'Send your *question* or prompt.\nExample: Write a haiku about rain'],
  ttspech: ['🗣️ *TEXT TO SPEECH*', 'Send the *text* to turn into a voice message (Sinhala by default).\nExample: ආයුබෝවන්\nOther language: *.ttspech en Hello there*\nLanguages: si, en, ta, hi'],
  qr: ['🔳 *QR CODE*', 'Send the *text or link* to turn into a QR code.\nExample: https://example.com'],
  tinyurl: ['🔗 *TINYURL*', 'Send the *long link* to shorten.\nExample: https://example.com/a/very/long/link'],
  getdp: ['🖼️ *GET PROFILE PHOTO*', 'Send a *phone number* with the country code.\nExample: 94771234567'],
  mediafire: ['📁 *MEDIAFIRE DOWNLOADER*', 'Send a *MediaFire link*.'],
  nano: ['🍌 *NANO BANANA*', 'Describe the *picture* you want.\nExample: a cat astronaut on the moon'],
  aiimg: ['🎨 *AI IMAGE*', 'Describe the *picture* you want.\nExample: a cat astronaut on the moon'],
  coder: ['💻 *AI CODER*', 'Send your *coding question*.\nExample: Python function to reverse a string'],
  ig: ['📸 *INSTAGRAM DOWNLOADER*', 'Send a public *Instagram post / reel link*.'],
  streamable: ['📺 *STREAMABLE DOWNLOADER*', 'Send a *Streamable link*.'],
  wikipedia: ['📚 *WIKIPEDIA*', 'Send what to search.\nExample: Sigiriya'],
  cc: ['💱 *CURRENCY CONVERTER*', 'Send: *amount from to*\nExample: 100 USD LKR'],
  webcheck: ['🩺 *WEB CHECK*', 'Send a *website*.\nExample: facebook.com'],
  wallpaper: ['🌄 *WALLPAPER*', 'Send what to search.\nExample: nature'],
  wallpaper2: ['🏞️ *WALLPAPER 2*', 'Send what to search.\nExample: mountains'],
  gdrive: ['💽 *GOOGLE DRIVE DOWNLOADER*', 'Send a public *Google Drive file link*.'],
  document: ['📄 *DOCUMENT DOWNLOADER*', 'Send a direct *file link*.'],
  ai: ['🤖 *AI ASSISTANT*', 'Send your *question*.'],
  search: ['🔎 *WEB SEARCH*', 'Send what you want to *search*.'],
  thumbnail: ['🖼️ *YOUTUBE THUMBNAIL*', 'Send a YouTube video link.'],
  convert: ['🔄 *CONVERT*', 'Send: *<link> <format>*\nExample: https://site.com/a.mp4 mp3\n\nOr reply to a media message with *.convert mp3*\nFormats: mp3, m4a, wav, ogg, opus, mp4, webm, mkv, mov, jpg, png, webp'],
  kick: ['❌ *KICK*', 'Send the *number* to remove (example: 947XXXXXXXX).\nOr reply to the person\'s message with *.kick*'],
  add: ['➕ *ADD*', 'Send the *number* to add (example: 947XXXXXXXX).'],
  replymode: ['🔘 *REPLY MODE*', ''],
  botname: ['📝 *BOT NAME*', 'Send the *new bot name*.'],
  botlogo: ['🖼️ *BOT LOGO*', 'Send an *image link* (https://...jpg or png).\nOr send a photo with the caption *.apply logo*.'],
  followchannel: ['📡 *FOLLOW CHANNEL*', 'Send a WhatsApp channel link.'],
  csong: ['🎵 *CHANNEL SONG*', 'Send: *.csong song name* to post to your saved default channel.\nOr: *.csong <channel link> <song name>* to use another channel for this request.\n\n🎧 You can also send / reply to an audio or video with *.csong*.'],
  csongch: ['📌 *CSONG DEFAULT CHANNEL*', 'Send the WhatsApp *channel link* (or channel JID) once to save your default destination.\nThen use *.csong song name* without adding the link.\nSend *clear* to remove it. You can also use *.csongset*.'],
  jid: ['🆔 *JID FINDER*', 'Send a *phone number* (947XXXXXXXX), a *WhatsApp channel link* or a *group invite link*.\nOr send *.jid* alone to see the bot jid.'],
  csongcap: ['📝 *CHANNEL SONG CAPTION*', 'Send the extra caption text to add under the song details. Send *clear* to remove it.'],
  channelreact: ['❤️ *CHANNEL AUTO REACTION*', 'Send: <channel link> <emoji>'],
  postreact: ['💟 *REACT TO CHANNEL POST*', 'Send: <post link> <emoji>']
};

// what goes after the command name in the "how to use" card
const USAGE_ARG = {
  song: '<song name or link>', play: '<song name or link>', video: '<video name or link>', facebook: '<facebook link>', tiktok: '<tiktok link>',
  apk: '<apk link>', cartoonlk: '<cartoon name>', sinhalasub: '<movie name>', ph: '<video name>', xnxx: '<video name>', youx: '<video name>', cinesubz: '<movie name>', baiscopes: '<movie name>', logo: '<text> | <style>', nic: '<NIC number>', gpt: '<question>', ttspech: '<text>', qr: '<text or link>', tinyurl: '<long link>',
  getdp: '<number with country code>', mediafire: '<mediafire link>', gdrive: '<google drive link>', cc: '<amount> <from> <to>', wikipedia: '<search>', ig: '<instagram link>', streamable: '<streamable link>', nano: '<image description>', aiimg: '<image description>', coder: '<coding question>', webcheck: '<website>', wallpaper: '<search>', wallpaper2: '<search>', document: '<file link>', ai: '<question>', search: '<what to search>',
  thumbnail: '<youtube link>', convert: '<link> <format>', kick: '<number>', add: '<number>', botname: '<new name>', botlogo: '<image link>',
  followchannel: '<channel link>', csong: '[channel link] <song name>', csongch: '<channel link>', jid: '<number or link>', csongcap: '<caption>',
  channelreact: '<channel link> <emoji>', postreact: '<post link> <emoji>'
};

/* .apply - change this number's own bot name, AI name and bot logo (nothing else: the rest is in .settings) */
async function runApply(ctx, input) {
  const { sock, message } = ctx;
  const [head = '', ...rest] = String(input || '').trim().split(/\s+/);
  let sub = head.toLowerCase();
  if (sub === 'ai' && /^name$/i.test(rest[0] || '')) { rest.shift(); sub = 'ainame'; }   // ".apply ai name X"
  const value = rest.join(' ').trim();
  const media = getMediaMessage(message);
  const isImage = Boolean(media) && (media.type === 'image' || (media.type === 'document' && /^image\//i.test(String(media.content?.mimetype || ''))));
  const help = () => panel(ctx, `🛠️ *APPLY*\n\n🖼️ *Logo:* send / reply to a photo with *.apply logo*\n🔗 *.apply logo <image link>*\n♻️ *.apply logo reset*\n\n📝 *Bot name:* *.apply name My Bot*\n♻️ *.apply name reset*\n\n🤖 *AI name:* *.apply ainame My AI*\n♻️ *.apply ainame reset*\n\n⚙️ Other settings: *.settings*\n\nThese change *this bot number only*.\n\n${footer}`);

  if (sub === 'logo' || (!sub && isImage)) {
    if (/^(reset|default)$/i.test(value)) { resetBotLogo(); return say(ctx, '✅ Bot logo is back to the default.'); }
    if (!value && !isImage) return help();
    let file;
    try {
      file = value
        ? (await fetchToFile(value, { extension: '.jpg', maxBytes: MAX_LOGO_BYTES })).file
        : (await downloadWhatsAppMedia(sock, message, MAX_LOGO_BYTES)).file;
      await say(ctx, '⏳ Uploading the new logo...');
      const url = await setBotLogo(readFileSync(file));
      return panel(ctx, `✅ *BOT LOGO CHANGED*\n\n🔗 ${url}\n\n${footer}`);
    } catch (e) {
      return say(ctx, `❌ Bot logo update failed: ${e?.message || e}`);
    } finally { if (file) cleanupMedia(file); }
  }
  const key = { name: 'botName', botname: 'botName', ainame: 'aiName' }[sub];
  if (!key || !value) return help();
  const label = key === 'botName' ? 'Bot name' : 'AI name';
  if (/^(reset|default)$/i.test(value)) {
    updateSettings({ [key]: key === 'botName' ? 'PASIYA MD' : '' });
    return say(ctx, `✅ ${label} is back to *${key === 'botName' ? 'PASIYA MD' : 'PASIYA AI'}*.`);
  }
  const clean = value.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, key === 'botName' ? 40 : 30);
  if (!clean) return help();
  updateSettings({ [key]: clean });
  return say(ctx, `✅ ${label} ➜ *${clean}*`);
}

const callMediaType = (media) => {
  const mime = String(media?.content?.mimetype || '');
  return media?.type === 'video' || /^video\//i.test(mime) ? 'video' : media?.type === 'audio' || /^audio\//i.test(mime) ? 'audio' : '';
};
// audio -> voice calls, video -> video calls
async function saveCallMedia(ctx, type) {
  const label = type === 'video' ? 'Video call video' : 'Voice call audio';
  let file;
  try {
    await say(ctx, `⏳ Preparing and uploading the ${label.toLowerCase()}... (a long file takes a few minutes)`);
    file = (await downloadWhatsAppMedia(ctx.sock, ctx.message, MAX_SOURCE_BYTES)).file;
    await heavy(() => setCallMedia(type, file));
    await syncAutoCall();
    return say(ctx, `✅ ${label} saved (up to 5 minutes is played).`);
  } catch (e) {
    return say(ctx, `❌ Could not save it: ${String(e?.message || e).slice(0, 200)}`);
  } finally { if (file) cleanupWa(file); }
}

// vCards of contact card(s) shared in WhatsApp (the message itself or the one replied to)
function sharedContacts(message) {
  for (const m of [unwrap(message?.message), unwrap(getQuotedMessage(message)?.message)]) {
    const list = m?.contactsArrayMessage?.contacts || (m?.contactMessage ? [m.contactMessage] : []);
    if (list.length) return list.map((c) => c.vcard || '').join('\n');
  }
  return '';
}

/* .statusadd (contacts who may see it) + .status (photo / video to the bot number's status) */
async function runStatusPost(ctx, action, input) {
  const sid = currentSessionId();
  const text = String(input || '').trim();
  const media = getMediaMessage(ctx.message);
  const mime = String(media?.content?.mimetype || '');
  let file;
  try {
    await loadAudience(sid);
    if (action === 'statusclear') { clearAudience(sid); await saveChoice(sid, 'names', {}); return say(ctx, '✅ Status contact list cleared.'); }
    if (action === 'status' && /^(list|cancel)(?:\s+([a-f0-9-]+))?$/i.test(text)) {
      const [, op, id] = /^(list|cancel)(?:\s+([a-f0-9-]+))?$/i.exec(text);
      if (op.toLowerCase() === 'cancel') {
        if (!id) return say(ctx, '❌ ID eka denna: *.status cancel JOB_ID*');
        return say(ctx, cancelStatusSchedule(id) ? `🗑️ Schedule *${id}* cancelled.` : `❌ Schedule *${id}* hambune na.`);
      }
      const jobs = listStatusSchedules();
      if (!jobs.length) return say(ctx, '📭 Scheduled statuses naha.');
      return say(ctx, '🗓️ *SCHEDULED STATUSES*\n\n' + jobs.map(j => `• *${j.id}* — ${new Date(j.at).toLocaleString('en-GB', { timeZone: TZ })}\n  Contacts: ${j.audience?.length || 0}`).join('\n\n') + '\n\nCancel: *.status cancel JOB_ID*');
    }
    if (action === 'statusadd') {
      let result;
      const cards = sharedContacts(ctx.message);
      if (cards) {
        result = await addNumbers(ctx.sock, sid, extractNumbers(cards));
      } else if (media) {
        if (!/vcard|vcf|text/i.test(mime) && !/\.vcf$/i.test(String(media.content?.fileName || ''))) return say(ctx, '❌ Send your contacts as a *.vcf* file, then reply to it with *.statusadd*');
        file = (await downloadWhatsAppMedia(ctx.sock, ctx.message, 10 * 1048576)).file;
        const numbers = extractNumbers(readFileSync(file, 'utf8'));
        if (!numbers.length) return say(ctx, '❌ No phone numbers found in that file.');
        result = await replaceAudience(ctx.sock, sid, numbers);
        const cards = readFileSync(file, 'utf8').split(/END:VCARD/i);
        await saveContacts(sid, cards.flatMap((c) => extractNumbers(c).map((n) => [`${n}@s.whatsapp.net`, /^FN[^:\n]*:(.+)$/im.exec(c)?.[1]?.trim()])));
      } else {
        const numbers = extractNumbers(text);
        if (!numbers.length) return say(ctx, '📇 *STATUS CONTACTS*\n\n1. Share contacts to this chat (📎 ➜ Contact), then reply to them with *.statusadd*\n2. Or type: *.statusadd 0771234567, 0712345678*\n3. Or reply to a *.vcf* file with *.statusadd*');
        result = await addNumbers(ctx.sock, sid, numbers);
      }
      return say(ctx, `✅ Added: *${result.added}*\nNot on WhatsApp: ${result.invalid}\nTotal contacts: *${result.total}*\n\nNow reply to a photo / video with *.status*`);
    }
    const kind = media?.type === 'video' || /^video\//i.test(mime) ? 'video' : media?.type === 'image' || /^image\//i.test(mime) ? 'image' : '';
    if (!kind) return say(ctx, '❌ Reply to a *photo or video* with *.status caption*\n(Send a video as a *document* to keep the quality.)');
    const live = liveMessage(ctx);
    const msgKey = await live('🔄 Reading your contacts from WhatsApp...');
    await resyncContacts(ctx.sock);
    const contacts = await contactList(sid);
    if (!contacts.length) return say(ctx, '📇 No contacts found yet. Export your phone contacts as a *.vcf* file, send it here and reply to it with *.statusadd*, then try again.');
    const book = await loadBook(sid);
    setState(ctx.key, { kind: 'status', step: 'who', media: ctx.message, mediaKind: kind, caption: text, msgKey });
    await live(`📤 *WHO CAN SEE THIS STATUS?*\n\n*1* 👥 My contacts (${contacts.length})\n*2* 🚫 My contacts except... (${book.except?.length || 0} excluded)\n*3* ✅ Only share with... (${book.only?.length || 0} selected)\n\n*0* Cancel`);
    const rows = [{ id: '1', title: '👥 My contacts' }, { id: '2', title: '🚫 Except...' }, { id: '3', title: '✅ Only share with' }];
    return sendButtons(ctx.sock, ctx.jid, { heading: 'Choose who can see it', rows, footer, quoted: ctx.message, onSent: (id) => remember(sentIds, id) });
  } catch (e) {
    console.error('[poststatus]', e?.message || e);
    return say(ctx, `❌ ${String(e?.message || e).slice(0, 250)}`);
  } finally { if (file) cleanupWa(file); }
}

const PAGE = 40;
function contactPage(state) {
  const pages = Math.ceil(state.contacts.length / PAGE);
  const rows = state.contacts.slice(state.page * PAGE, (state.page + 1) * PAGE).map((c, i) => {
    const n = state.page * PAGE + i;
    return `${state.picked.has(c.jid) ? '☑️' : '▫️'} *${n + 1}.* ${c.name}`;
  });
  return `${state.mode === 'except' ? '🚫 *HIDE STATUS FROM*' : '✅ *ONLY SHARE WITH*'} (${state.picked.size} selected)\nPage ${state.page + 1}/${pages}\n\n${rows.join('\n')}\n\nReply numbers to select / unselect: *1,4,7-9*\n*next* / *back* = other pages\n*ok* = post now\n*0* = cancel`;
}

async function handleStatusReply(ctx, state, input) {
  const sid = currentSessionId();
  const v = input.trim().toLowerCase();
  if (v === '0') { clearState(ctx.key); return say(ctx, '❎ Status cancelled.'); }
  if (state.step === 'when') {
    if (v === 'now' || v === '1') return sendStatusNow(ctx, state, state.audience);
    if (v === 'schedule' || v === '2') {
      state.step = 'schedule-time'; setState(ctx.key, state);
      return liveMessage(ctx, state.msgKey)('⏰ *SCHEDULE STATUS*\n\nDate + time eka me format eken ewanna (Sri Lanka time):\n`2027-01-01 08:30`\n\n*0* Cancel');
    }
    return say(ctx, '❌ Reply *1* (Post now), *2* (Schedule) or *0* (Cancel).');
  }
  if (state.step === 'schedule-time') {
    const m = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})$/.exec(input.trim());
    if (!m) return say(ctx, '❌ Date/time format eka waradi. Example: `2027-01-01 08:30`');
    const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]), hour = Number(m[4]), minute = Number(m[5]);
    const valid = month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate() && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;
    const at = valid ? Date.parse(`${m[1]}-${m[2]}-${m[3]}T${String(hour).padStart(2,'0')}:${m[5]}:00+05:30`) : NaN;
    if (!Number.isFinite(at) || at <= Date.now() + 60000) return say(ctx, '❌ Valid future date/time ekak denna.');
    let downloaded;
    try {
      const live = liveMessage(ctx, state.msgKey);
      await live('💾 Scheduled status eka save karanawa...');
      downloaded = (await downloadWhatsAppMedia(ctx.sock, state.media, 100 * 1048576)).file;
      const dir = join(process.cwd(), 'data', 'status-scheduled'); mkdirSync(dir, { recursive: true });
      const id = randomUUID().slice(0, 8);
      const ext = state.mediaKind === 'video' ? '.mp4' : '.jpg';
      const file = join(dir, `${currentSessionId().replace(/[^a-z0-9_-]/gi,'_')}-${id}${ext}`);
      copyFileSync(downloaded, file);
      addStatusSchedule({ id, at, file, kind: state.mediaKind, caption: state.caption || '', audience: state.audience, selfJid: selfJid(), ownerJid: ctx.jid, tries: 0 });
      clearState(ctx.key);
      return live(`✅ *STATUS SCHEDULED*\n\nID: *${id}*\nDate: ${m[3]}/${m[2]}/${m[1]}\nTime: ${String(m[4]).padStart(2,'0')}:${m[5]} (Sri Lanka)\nContacts: ${state.audience.length}\n\nCancel: *.status cancel ${id}*\nList: *.status list*`);
    } catch (e) { return say(ctx, `❌ Schedule save failed: ${String(e?.message || e).slice(0,180)}`); }
    finally { if (downloaded) cleanupWa(downloaded); }
  }
  if (state.step === 'who') {
    const mode = { 1: 'all', 2: 'except', 3: 'only' }[v];
    if (!mode) return say(ctx, '❌ Reply with *1*, *2*, *3* or *0*.');
    const contacts = await contactList(sid);
    if (mode === 'all') return askStatusWhen(ctx, state, contacts.map((c) => c.jid));
    const saved = (await loadBook(sid))[mode] || [];
    Object.assign(state, { step: 'pick', mode, contacts, page: 0, picked: new Set(saved.filter((j) => contacts.some((c) => c.jid === j))) });
  } else if (v === 'next') state.page = Math.min(state.page + 1, Math.ceil(state.contacts.length / PAGE) - 1);
  else if (v === 'back') state.page = Math.max(state.page - 1, 0);
  else if (v === 'ok') {
    const list = state.contacts.filter((c) => (state.mode === 'only') === state.picked.has(c.jid)).map((c) => c.jid);
    if (!list.length) return say(ctx, '❌ Nobody would see it. Change your selection.');
    await saveChoice(sid, state.mode, [...state.picked]);
    return askStatusWhen(ctx, state, list);
  } else {
    for (const part of v.split(/[,\s]+/).filter(Boolean)) {
      const m = /^(\d+)(?:-(\d+))?$/.exec(part);
      if (!m) continue;
      for (let n = Number(m[1]); n <= Math.min(Number(m[2] || m[1]), state.contacts.length); n++) {
        const jid = state.contacts[n - 1]?.jid;
        if (jid && !state.picked.delete(jid)) state.picked.add(jid);
      }
    }
  }
  setState(ctx.key, state);
  return liveMessage(ctx, state.msgKey)(contactPage(state));
}

async function askStatusWhen(ctx, state, audience) {
  state.step = 'when'; state.audience = audience; setState(ctx.key, state);
  return liveMessage(ctx, state.msgKey)('⏰ *WHEN SHOULD I POST THIS STATUS?*\n\n*1* 🚀 Post now\n*2* 🗓️ Schedule for later\n\n*0* Cancel');
}

async function sendStatusNow(ctx, state, audience) {
  clearState(ctx.key);
  let file;
  const live = liveMessage(ctx);   // a new message under the tapped button
  try {
    watchStatusAcks(ctx.sock);
    await live('⏳ Preparing your status...');
    file = (await downloadWhatsAppMedia(ctx.sock, state.media, 100 * 1048576)).file;
    const r = await heavy(() => postStatus(ctx.sock, { file, kind: state.mediaKind, caption: state.caption, sessionId: currentSessionId(), selfJids: [selfJid()], audience, onProgress: (t) => live(t) }));
    return live(`${r.acked === false ? '⚠️ Sent, but WhatsApp did not confirm it. Check your status.' : '✅ *STATUS POSTED*'}\n\nContacts: ${audience.length}\nParts: ${r.parts}`);
  } catch (e) {
    console.error('[poststatus]', e?.message || e);
    return live(`❌ ${String(e?.message || e).slice(0, 250)}`);
  } finally { if (file) cleanupWa(file); }
}

/* .autocall - answer voice / video calls of chosen numbers with a saved audio / video */
async function runAutoCall(ctx, input) {
  const { sock, message } = ctx;
  const [a = '', b = ''] = String(input || '').trim().toLowerCase().split(/\s+/);
  const rest = String(input || '').trim().replace(/^\S+\s*/, '');

  // the web panel may have saved on another server: read the latest values first
  try { await (isMainSession() ? loadSettings() : refreshUserSettings([currentSessionId()])); } catch {}

  if (a === 'show' || a === 'play') {
    const s = getSettings();
    if (!s.callAudio && !s.callVideo) return say(ctx, '📭 No call audio or video is saved for this number.');
    for (const isVideo of [false, true]) {
      if (!(isVideo ? s.callVideo : s.callAudio)) continue;
      const label = isVideo ? 'Video call video' : 'Voice call audio';
      try {
        const file = (await prepareMedia(isVideo, s)).audio;   // local mp4 / m4a copy
        await sock.sendMessage(ctx.jid, isVideo ? { video: { url: file }, mimetype: 'video/mp4', caption: `🎬 ${label}` } : { audio: { url: file }, mimetype: 'audio/mp4' }, { quoted: message });
      } catch (e) { await say(ctx, `❌ ${label} could not be loaded: ${String(e?.message || e).slice(0, 150)}\nSet it again with *.autocall set*.`); }
    }
    return;
  }
  if (a === 'check') { await syncAutoCall(); return say(ctx, `🩺 *AUTO CALL CHECK*\n\n${await callReport()}`); }
  if (a === 'mode') {
    const modes = { numbers: 'numbers', number: 'numbers', private: 'numbers', groups: 'groups', group: 'groups', public: 'public', all: 'public' };
    const mode = modes[b];
    if (!mode) return say(ctx, '❌ Use: *.autocall mode numbers* | *.autocall mode groups* | *.autocall mode public*');
    updateSettings({ callMode: mode });
    return say(ctx, `✅ Auto call mode: *${mode.toUpperCase()}*\n${mode === 'numbers' ? 'Only numbers in your allow-list will be answered.' : mode === 'groups' ? 'Only incoming group calls will be considered.' : 'Any incoming voice/video caller will be considered.'}`);
  }
  if ((a === 'voice' || a === 'video') && (b === 'on' || b === 'off')) {
    updateSettings({ [a === 'voice' ? 'autoVoiceCall' : 'autoVideoCall']: b === 'on' });
    const problem = await syncAutoCall();
    if (problem) return say(ctx, `⚠️ Saved, but calls could not start: ${problem.slice(0, 200)}`);
    const s = getSettings();
    const missing = b === 'on' ? [(s.callMode || 'numbers') === 'numbers' && !callNumbers().length && 'add a number: *.autocall add 947XXXXXXXX*', !(a === 'voice' ? s.callAudio : s.callVideo) && `set the ${a === 'voice' ? 'audio' : 'video'}: reply to one with *.autocall set*`].filter(Boolean) : [];
    return say(ctx, `✅ Auto ${a} call answer: *${b.toUpperCase()}*${missing.length ? `\n\nStill needed:\n• ${missing.join('\n• ')}` : ''}`);
  }
  if (a === 'add' || a === 'del') {
    const n = cleanNumber(rest);
    if (!n) return say(ctx, `❌ Example: *.autocall ${a} 94771234567*`);
    const list = callNumbers();
    if (a === 'add') {
      if (!list.includes(n) && list.length >= MAX_NUMBERS) return say(ctx, `❌ Maximum ${MAX_NUMBERS} numbers.`);
      saveNumbers([...list, n]);
    } else saveNumbers(list.filter((x) => x !== n));
    return say(ctx, `✅ ${a === 'add' ? 'Added' : 'Removed'}: ${n}\nNumbers: ${callNumbers().join(', ') || 'none'}`);
  }
  if (a === 'clear') { saveNumbers([]); return say(ctx, '✅ Call number list cleared.'); }
  if (a === 'remove' && (b === 'audio' || b === 'video')) {
    updateSettings({ [b === 'audio' ? 'callAudio' : 'callVideo']: '' });
    return say(ctx, `✅ Call ${b} removed.`);
  }
  if (a === 'set') {
    const type = callMediaType(getMediaMessage(message));
    if (!type) return say(ctx, '❌ Reply to an *audio* or *video* with *.autocall set*');
    return saveCallMedia(ctx, type);
  }
  const s = getSettings();
  return panel(ctx, `📞 *AUTO CALL ANSWER*\n\nVoice calls: ${onoff(s.autoVoiceCall)}\nVideo calls: ${onoff(s.autoVideoCall)}\nMode: *${String(s.callMode || 'numbers').toUpperCase()}*\nNumbers: ${callNumbers().join(', ') || 'none'}\nVoice call audio: ${s.callAudio ? 'saved ✅' : 'none'}\nVideo call video: ${s.callVideo ? 'saved ✅' : 'none'}\n\n*.autocall set* (reply to audio / video)\n*.autocall mode numbers* (saved numbers only)\n*.autocall mode groups* (group calls only)\n*.autocall mode public* (any caller)\n*.autocall add 947XXXXXXXX*\n*.autocall del 947XXXXXXXX*\n*.autocall clear*\n*.autocall voice on/off*\n*.autocall video on/off*\n*.autocall remove audio/video*\n*.autocall check* (why a call was not answered)\n\nThe bot answers only if you do not answer or decline within 15 seconds.\n\n${footer}`);
}

async function askForInput(ctx, action) {
  const p = PROMPTS[action];
  setState(ctx.key, { kind: 'input', action });
  if (action === 'replymode') {
    const cur = replyMode();
    const text = `${p[0]}\n\nNow: *${REPLY_MODE_NAMES[cur]}*\n\n${bullet(1, '*NUMBER + BUTTON* (numbers and tap buttons)')}\n${bullet(2, '*BUTTON ONLY* (tap buttons)')}\n${bullet(3, '*NUMBER ONLY* (type the number)')}\n\n${cur === 'button' ? '👇 Tap a button below.' : '🔢 Reply with *1*, *2* or *3*  (*0* to cancel).'}\n\n${footer}`;
    return sendInfoCard(ctx, {}, text, { heading: 'Choose reply mode', rows: [{ id: '1', title: '🔢+🔘 Number + Button' }, { id: '2', title: '🔘 Button only' }, { id: '3', title: '🔢 Number only' }] });
  }
  if (action === 'gpt') {
    const px = config.prefix || '.';
    return say(ctx, `🧠 *GPT - HOW TO USE*\n\n📌 *Command:*\n${px}gpt <your question>\n\n✍️ *Examples:*\n• ${px}gpt Write a haiku about rain\n• ${px}gpt Explain photosynthesis in simple words\n• ${px}gpt Translate "good morning" to Sinhala\n\n💬 You can also *reply to any text message* with *${px}gpt* and GPT will answer it.\n\n👇 Or just *send your question now* as your next message.\n\n↩️ Reply *0* to cancel.\n\n${footer}`);
  }
  // every other command that needs some input: same "how to use" layout (command format + what to send), bot logo kept as before
  const px = config.prefix || '.';
  const arg = USAGE_ARG[action] ? ` ${USAGE_ARG[action]}` : ' <text>';
  return panel(ctx, `${p[0]}\n📖 *HOW TO USE*\n\n📌 *Command:*\n${px}${action}${arg}\n\n📝 *What to send:*\n${p[1]}\n\n👇 Or just *send it now* as your next message.\n\n↩️ Reply *0* to cancel.\n\n${footer}`);
}

function showCategory(ctx, category) {
  setState(ctx.key, { kind: 'menu', menu: category });
  return panel(ctx, menuText(category), category);
}

/* ───────────────────────── groups ───────────────────────── */

const groupCache = new Map();
async function groupInfo(sock, jid) {
  const c = groupCache.get(jid);
  if (c && Date.now() - c.at < 30000) return c;
  const meta = await sock.groupMetadata(jid);
  const admins = new Set();
  for (const p of meta.participants || []) {
    if (!p.admin) continue;
    for (const id of expandIds([p.id, p.jid, p.phoneNumber, p.lid, p.pn].filter(Boolean))) admins.add(id);
  }
  const info = { at: Date.now(), meta, admins };
  groupCache.set(jid, info);
  if (groupCache.size > 200) groupCache.delete(groupCache.keys().next().value);
  return info;
}
function botIsAdmin(sock, info) {
  return expandIds([sock.user?.id, sock.user?.lid, sock.user?.phoneNumber].filter(Boolean)).some((n) => info.admins.has(n));
}

const LINK_RE = /(?:https?:\/\/)?(?:chat\.whatsapp\.com\/|wa\.me\/|t\.me\/|discord\.gg\/|whatsapp\.com\/channel\/)/i;

async function groupAction(ctx, action, input) {
  const { sock, jid, message, owner } = ctx;
  if (!isGroup(jid)) return panel(ctx, `❌ *${action.toUpperCase()}* works only inside a group.\n\n${footer}`);

  let info;
  try { info = await groupInfo(sock, jid); }
  catch { return panel(ctx, `❌ Could not read the group info. Try again in a moment.\n\n${footer}`); }

  // Only a group admin (or the bot owner) may change group settings or kick/add people.
  const senderAdmin = owner || senderCandidates(message, jid).some(n => info.admins.has(n));
  if (!senderAdmin) return panel(ctx, `❌ Only *group admins* can use this command.\n\n${footer}`);

  if (action === 'gwelcome' || action === 'antilink') {
    const needAdmin = action === 'antilink' && !botIsAdmin(sock, info); // still saved, but deleting links needs admin rights
    const field = action === 'gwelcome' ? 'welcome' : action;   // stored name is unchanged, so old on/off settings stay
    const current = getGroupSettings(jid)[field];
    const v = parseOnOff(input);
    const updated = updateGroupSettings(jid, { [field]: v === null ? !current : v });
    return panel(ctx, `✅ *${action.toUpperCase()} ${updated[field] ? 'ENABLED' : 'DISABLED'}*${needAdmin ? '\n\n⚠️ Make the bot a group admin so it can delete links.' : ''}\n\nTip: *.${action} on* / *.${action} off*\n\n${footer}`);
  }

  // kick / add
  if (!botIsAdmin(sock, info)) return panel(ctx, `❌ Make the bot a *group admin* first.\n\n${footer}`);
  const ci = getContextInfo(message);
  const mentioned = ci?.mentionedJid?.[0];
  const quotedUser = ci?.participant;
  const digits = input.match(/\d{7,15}/)?.[0];
  const target = mentioned || (action === 'kick' ? quotedUser : null) || (digits ? `${digits}@s.whatsapp.net` : '');
  if (!target) return askForInput(ctx, action);
  if (action === 'kick' && ownerNumbers().has(jidNum(target))) return panel(ctx, `❌ I will not remove the owner.\n\n${footer}`);

  let res;
  try { res = await sock.groupParticipantsUpdate(jid, [target], action === 'kick' ? 'remove' : 'add'); }
  catch (e) { return panel(ctx, `❌ *${action.toUpperCase()} FAILED*\n\n${e?.message || 'WhatsApp refused the request.'}\n\n${footer}`); }
  const status = String(res?.[0]?.status || '200');
  groupCache.delete(jid);
  if (status === '200') return panel(ctx, `✅ *${action.toUpperCase()} DONE*\n\n@${jidNum(target)}\n\n${footer}`);
  const why = { 403: 'Their privacy settings do not allow adding them (send an invite link instead).', 408: 'They left recently.', 409: 'Already in the group.', 401: 'Not allowed.' }[status] || `WhatsApp status ${status}.`;
  return panel(ctx, `❌ *${action.toUpperCase()} FAILED*\n\n${why}\n\n${footer}`);
}

export async function handleGroupParticipantsUpdate(sock, update) {
  try {
    const { id, participants = [], action } = update || {};
    if (!id) return;
    groupCache.delete(id);
    if (action !== 'add') return;
    if (!getGroupSettings(id).welcome) return;
    const meta = await sock.groupMetadata(id).catch(() => null);
    const name = meta?.subject || 'Group';
    for (const item of participants) {
      const p = typeof item === 'string' ? item : (item?.phoneNumber || item?.id);
      if (!p) continue;
      const num = jidNum(p);
      await sock.sendMessage(id, { text: `╭━━━〔 👋 WELCOME 〕━━━╮\n┃ 👤 Welcome @${num}\n┃ 👥 Group: ${name}\n╰━━━━━━━━━━━━━━━━━━━━╯\n\n${footer}`, mentions: [p] });
    }
  } catch (error) { console.error('Welcome event failed:', error?.message || error); }
}

/* ───────────────────────── download flows ───────────────────────── */

async function sendDownloadInfo(ctx, info, type) {
  const title = info.title || 'Unknown title';
  const head = [`📌 *Title:* ${title}`, `🎬 *Channel:* ${info.uploader}`, `👁️ *Views:* ${formatViews(info.views)}`, `⏱️ *Duration:* ${durText(info.duration)}`];
  const caption = type === 'video'
    ? `${menuBox({ title: 'video downloader', lines: [...head, `🔗 *Link:* ${info.webpageUrl}`], mark: '' })}\n\n${[144, 240, 360, 480, 720, 1080].map((q, i) => bullet(i + 1, `${q}p`)).join('\n')}\n\n${footer}`
    : `${menuBox({ title: 'song downloader', lines: head, mark: '' })}\n\n${bullet(1, '🎧 DOWNLOAD AUDIO')}\n${bullet(2, '📄 DOWNLOAD DOCUMENT')}\n${bullet(3, '🎙️ DOWNLOAD VOICE')}\n\n${footer}`;
  const choices = type === 'video'
    ? { heading: 'Choose quality', rows: [144, 240, 360, 480, 720, 1080].map((q, i) => ({ id: String(i + 1), title: `${q}p` })) }
    : { heading: 'Choose download type', rows: [{ id: '1', title: '🎧 Audio' }, { id: '2', title: '📄 Document' }, { id: '3', title: '🎙️ Voice' }] };
  return sendInfoCard(ctx, info, caption, choices);
}

async function fetchThumb(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    return Buffer.from(await r.arrayBuffer());
  } catch { return null; }
}

// Thumbnail + details + the SELECT button in one message. Falls back to image/text + separate buttons.
async function sendInfoCard(ctx, info, caption, choices) {
  const { sock, jid, message } = ctx;
  if (choices && showButtons() && buttonImageOn()) {
    const image = info.thumbnail ? await fetchThumb(info.thumbnail) : getBotImage();
    const res = await sendMenuCard(sock, jid, {
      caption: caption.split(footer).join('').replace(/\s+$/, ''), image: image || getBotImage(), heading: choices.heading, rows: choices.rows, footer,
      quoted: cardQuote(message), onSent: (id) => remember(sentIds, id)
    });
    if (res.ok) return;
    console.error('⚠️ Button card could not be sent - sending the numbered text instead.');
  }
  let sent;
  try {
    if (info.thumbnail) sent = await sock.sendMessage(jid, { image: { url: info.thumbnail }, caption }, { quoted: message });
  } catch (error) { console.error('Thumbnail send failed:', error?.message || error); }
  if (!sent) sent = await sendPanel(sock, jid, caption, message);
  if (choices) await sendChoices(sock, jid, message, choices.heading, choices.rows);
  return sent;
}

// Search = YouTube web search (lib/youtube.js). The actual MP3 / MP4 download = PASIYA API (lib/pasiya-yt.js).
const ytInfo = (input) => ytInfoApi(input);

// Download (PASIYA API) and send. kind: audio | document | voice
async function sendSong(ctx, url, title, kind = 'audio') {
  const { sock, jid, message } = ctx;
  const r = await downloadSongFile(url);
  try {
    const name = safeName(title && title !== 'YouTube video' ? title : r.title || title);
    const ext = String(r.ext || 'm4a').toLowerCase().replace(/^\./, '');
    const mime = ({ m4a: 'audio/mp4', mp4: 'audio/mp4', mp3: 'audio/mpeg', ogg: 'audio/ogg', opus: 'audio/ogg; codecs=opus', webm: 'audio/webm', aac: 'audio/aac' })[ext] || 'application/octet-stream';
    if (kind === 'document') await sock.sendMessage(jid, { document: { url: r.file }, mimetype: mime, fileName: `${name}.${ext}` }, { quoted: message });
    else if (kind === 'voice') {
      const voice = await convertToVoice(r.file);
      try { await sock.sendMessage(jid, { audio: { url: voice }, mimetype: 'audio/ogg; codecs=opus', ptt: true }, { quoted: message }); }
      finally { cleanup(voice); }
    } else await sock.sendMessage(jid, { audio: { url: r.file }, mimetype: mime, ptt: false }, { quoted: message });
  } finally { cleanup(r.file); }
}
async function sendVideo(ctx, url, title, height = 360) {
  const { sock, jid, message } = ctx;
  const r = await downloadVideoFile(url, height);
  try {
    const ext = String(r.ext || 'mp4').toLowerCase().replace(/^\./, '');
    const mime = ({ mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska' })[ext] || 'application/octet-stream';
    const big = statSync(r.file).size > 60 * 1024 * 1024;   // too big for a normal WhatsApp video -> send as a document
    const name = safeName(title && title !== 'YouTube video' ? title : r.title || title);
    if (big || ext !== 'mp4') await sock.sendMessage(jid, { document: { url: r.file }, mimetype: mime, fileName: `${name}.${ext}`, caption: `🎬 *${name}* (${r.height}p)\n\n© ${brand()}` }, { quoted: message });
    else await sock.sendMessage(jid, { video: { url: r.file }, mimetype: mime, caption: `🎬 *${name}* (${r.height}p)\n\n© ${brand()}` }, { quoted: message });
  } finally { cleanup(r.file); }
}

// Used when the AI (or a direct command) asks for a song / video: search, show the card, then download at once - no number to choose.
async function directYoutube(ctx, input, kind) {
  if (!input) return askForInput(ctx, kind === 'video' ? 'video' : 'song');
  let info;
  try { info = await ytInfo(input); }
  catch (error) { console.error('Direct search failed:', error?.stack || error); return panel(ctx, `❌ *${kind === 'video' ? 'VIDEO' : 'SONG'} SEARCH FAILED*\n\n${friendlyError(error, 'Could not find that.')}\n\n${footer}`); }
  const url = info.webpageUrl || input;
  const caption = `╭━━━〔 ${kind === 'video' ? `🎬 *${brand()} VIDEO*` : `🎵 *${brand()} SONG*`} 〕━━━╮\n┃ 📌 *Title:* ${info.title}\n┃ 🎤 *Channel:* ${info.uploader}\n┃ 👁️ *Views:* ${formatViews(info.views)}\n┃ ⏱️ *Duration:* ${durText(info.duration)}\n╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n⏳ Downloading...\n\n${footer}`;
  await sendInfoCard(ctx, info, caption, null);
  try {
    await heavy(() => (kind === 'video' ? sendVideo(ctx, url, info.title, 360) : sendSong(ctx, url, info.title, 'audio')));
  } catch (error) {
    console.error('Direct download failed:', error?.stack || error);
    await say(ctx, `❌ *Download failed*\n\n${friendlyError(error)}\n\nTry another name / link.`);
  }
}

async function handleDownloadChoice(ctx, state, n) {
  const { sock, jid, message } = ctx;
  const heights = [144, 240, 360, 480, 720, 1080];
  const isTt = state.type === 'social' && state.source === 'tiktok';
  const max = state.type === 'song' ? 3 : state.type === 'video' ? heights.length : isTt ? TIKTOK_OPTIONS.length : SOCIAL_OPTIONS.length;
  if (!Number.isInteger(n) || n < 1 || n > max) {
    await say(ctx, `❌ Reply with a number from *1* to *${max}*.`);
    return;
  }
  clearState(ctx.key);
  const title = state.info?.title || 'file';
  try {
    await heavy(async () => {
      if (state.type === 'song') {
        await say(ctx, `⏳ *${brand()}* is downloading: ${title}`);
        await sendSong(ctx, state.input, title, n === 1 ? 'audio' : n === 2 ? 'document' : 'voice');
      } else if (state.type === 'video') {
        const height = heights[n - 1];
        await say(ctx, `⏳ *${brand()}* is downloading ${height}p: ${title}`);
        await sendVideo(ctx, state.input, title, height);
      } else if (isTt) {
        await sendTikTokChoice(ctx, state, TIKTOK_OPTIONS[n - 1], title);
      } else {
        // facebook: 1-6 = video quality, 7 = audio, 8 = audio document, 9 = voice note
        if (n <= 6) {
          const height = heights[n - 1];
          await say(ctx, `⏳ *${brand()}* is downloading ${height}p: ${title}`);
          const r = await downloadSocialVideo(state.input, height);
          try {
            const big = statSync(r.file).size > 60 * 1024 * 1024;   // too big for a normal WhatsApp video -> send as document
            if (big) await sock.sendMessage(jid, { document: { url: r.file }, mimetype: 'video/mp4', fileName: `${title}.mp4`.replace(/[\\/:*?"<>|]/g, '_') }, { quoted: message });
            else await sock.sendMessage(jid, { video: { url: r.file }, mimetype: 'video/mp4', caption: `🎬 *${title}*\n\n© ${brand()}` }, { quoted: message });
          } finally { cleanupSocial(r.file); }
        } else if (n === 7) {
          await say(ctx, `⏳ *${brand()}* is downloading audio: ${title}`);
          const r = await downloadSocialAudio(state.input, 'm4a');
          try { await sock.sendMessage(jid, { audio: { url: r.file }, mimetype: 'audio/mp4', ptt: false }, { quoted: message }); }
          finally { cleanupSocial(r.file); }
        } else if (n === 8) {
          await say(ctx, `⏳ *${brand()}* is downloading audio document: ${title}`);
          const r = await downloadSocialAudio(state.input, 'm4a');
          try { await sock.sendMessage(jid, { document: { url: r.file }, mimetype: r.raw ? 'video/mp4' : 'audio/mp4', fileName: `${safeName(title)}.${r.raw ? 'mp4' : 'm4a'}` }, { quoted: message }); }
          finally { cleanupSocial(r.file); }
        } else {
          await say(ctx, `⏳ *${brand()}* is preparing voice note: ${title}`);
          const r = await downloadSocialAudio(state.input, 'm4a');
          try {
            if (r.raw) await sock.sendMessage(jid, { audio: { url: r.file }, mimetype: 'audio/mp4', ptt: false }, { quoted: message });
            else {
              const voice = await convertToVoice(r.file);
              try { await sock.sendMessage(jid, { audio: { url: voice }, mimetype: 'audio/ogg; codecs=opus', ptt: true }, { quoted: message }); }
              finally { cleanupSocial(voice); }
            }
          } finally { cleanupSocial(r.file); }
        }
      }
    });
  } catch (error) {
    console.error('Download failed:', error?.stack || error);
    await say(ctx, `❌ *Download failed*\n\n${friendlyError(error)}\n\nTry another URL/search term.`);
  }
}

async function startSongFlow(ctx, input) {
  if (!input) return askForInput(ctx, 'song');
  try {
    await say(ctx, '🔎 *Searching...*');
    const info = await ytInfo(input);
    setState(ctx.key, { kind: 'download', type: 'song', input: info.webpageUrl || input, info });
    await sendDownloadInfo(ctx, info, 'song');
  } catch (error) {
    console.error('Song search failed:', error?.stack || error);
    return panel(ctx, `❌ *SONG SEARCH FAILED*\n\n${friendlyError(error, 'Could not find that song.')}\n\n${footer}`);
  }
}

async function startVideoFlow(ctx, input) {
  if (!input) return askForInput(ctx, 'video');
  try {
    await say(ctx, '🔎 *Searching video...*');
    const info = await ytInfo(input);
    setState(ctx.key, { kind: 'download', type: 'video', input: info.webpageUrl || input, info });
    await sendDownloadInfo(ctx, info, 'video');
  } catch (error) {
    console.error('Video search failed:', error?.stack || error);
    return panel(ctx, `❌ *VIDEO SEARCH FAILED*\n\n${friendlyError(error, 'Could not find that video.')}\n\n${footer}`);
  }
}

// TikTok menu: No Watermark and Watermark are separate, with Audio / Document / Voice Note below them.
const TIKTOK_OPTIONS = [
  { act: 'nowm-hd',  group: '🚫 *NO WATERMARK*', label: '🎬 HD Video' },
  { act: 'nowm-sd',  group: null,                label: '🎬 SD Video' },
  { act: 'nowm-doc', group: null,                label: '📄 Video as Document' },
  { act: 'wm-hd',    group: '💧 *WITH WATERMARK*', label: '🎬 HD Video' },
  { act: 'wm-sd',    group: null,                label: '🎬 SD Video' },
  { act: 'wm-doc',   group: null,                label: '📄 Video as Document' },
  { act: 'audio',    group: '🎧 *AUDIO*',        label: '🎧 Audio' },
  { act: 'doc',      group: null,                label: '📄 Audio (Document)' },
  { act: 'voice',    group: null,                label: '🎙️ Voice Note' }
];
const TIKTOK_ROW_TITLE = (o) => `${o.act.startsWith('wm') ? '💧 WM' : o.act.startsWith('nowm') ? '🚫 No WM' : '🎵'} · ${o.label.replace(/^\S+\s/, '')}`;
const tiktokMenuText = () => TIKTOK_OPTIONS.map((o, i) => `${o.group ? `${i ? '\n' : ''}${o.group}\n` : ''}${bullet(i + 1, o.label)}`).join('\n');

async function sendTikTokChoice(ctx, state, opt, title) {
  const { sock, jid, message } = ctx;
  const name = safeName(title);
  if (['nowm-hd', 'nowm-sd', 'nowm-doc', 'wm-hd', 'wm-sd', 'wm-doc'].includes(opt.act)) {
    const wm = opt.act.startsWith('wm');
    const mode = wm ? (opt.act === 'wm-sd' ? 'wm-sd' : 'wm-hd') : opt.act === 'nowm-sd' ? 'nowm-sd' : 'nowm-hd';
    await say(ctx, `⏳ *${brand()}* is downloading ${wm ? 'the watermarked' : 'the no-watermark'} video: ${title}`);
    const r = await downloadTikTokVideo(state.input, mode);
    try {
      const asDoc = opt.act.endsWith('-doc') || statSync(r.file).size > 60 * 1024 * 1024;   // too big for a normal WhatsApp video -> document
      const tag = wm ? `💧 Watermark • ${r.quality}` : `🚫 No Watermark • ${r.quality}`;
      if (asDoc) await sock.sendMessage(jid, { document: { url: r.file }, mimetype: 'video/mp4', fileName: `${name}.mp4`, caption: `🎬 *${name}*\n${tag}\n\n© ${brand()}` }, { quoted: message });
      else await sock.sendMessage(jid, { video: { url: r.file }, mimetype: 'video/mp4', caption: `🎬 *${name}*\n${tag}\n\n© ${brand()}` }, { quoted: message });
    } finally { cleanupSocial(r.file); }
    return;
  }
  if (opt.act === 'audio') {
    await say(ctx, `⏳ *${brand()}* is downloading audio: ${title}`);
    const r = await downloadSocialAudio(state.input, 'm4a');
    try { await sock.sendMessage(jid, { audio: { url: r.file }, mimetype: 'audio/mp4', ptt: false }, { quoted: message }); }
    finally { cleanupSocial(r.file); }
  } else if (opt.act === 'doc') {
    await say(ctx, `⏳ *${brand()}* is downloading audio document: ${title}`);
    const r = await downloadSocialAudio(state.input, 'm4a');
    try { await sock.sendMessage(jid, { document: { url: r.file }, mimetype: r.raw ? 'video/mp4' : 'audio/mp4', fileName: `${name}.${r.raw ? 'mp4' : 'm4a'}` }, { quoted: message }); }
    finally { cleanupSocial(r.file); }
  } else {
    await say(ctx, `⏳ *${brand()}* is preparing voice note: ${title}`);
    const r = await downloadSocialAudio(state.input, 'm4a');
    try {
      if (r.raw) await sock.sendMessage(jid, { audio: { url: r.file }, mimetype: 'audio/mp4', ptt: false }, { quoted: message });
      else {
        const voice = await convertToVoice(r.file);
        try { await sock.sendMessage(jid, { audio: { url: voice }, mimetype: 'audio/ogg; codecs=opus', ptt: true }, { quoted: message }); }
        finally { cleanupSocial(voice); }
      }
    } finally { cleanupSocial(r.file); }
  }
}

const SOCIAL_OPTIONS = [
  ...[144, 240, 360, 480, 720, 1080].map(q => `🎬 ${q}p`),
  '🎧 Audio', '📄 Audio (Document)', '🎙️ Voice Note'
];

function formatDuration(sec) {
  const n = Math.round(Number(sec) || 0);
  if (!n) return 'N/A';
  const h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60), r = n % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

async function startSocialFlow(ctx, input, source) {
  if (!input) return askForInput(ctx, source);
  const okUrl = source === 'facebook' ? isFacebookUrl(input) : isTikTokUrl(input);
  if (!okUrl) return panel(ctx, `❌ *INVALID LINK*\n\nSend a valid ${source} URL:\n*.${source} <URL>*\n\n${footer}`);
  try {
    await say(ctx, `🔎 *Reading ${source} link...*`);
    const info = await getSocialInfo(input);
    setState(ctx.key, { kind: 'download', type: 'social', source, input: info.webpageUrl || input, info });
    const tt = source === 'tiktok';
    const caption = `${menuBox({ title: `${source} downloader`, lines: [`📌 *Title:* ${info.title}`, `🎬 *Channel:* ${info.uploader}`, `👁️ *Views:* ${formatViews(info.views)}`, `⏱️ *Duration:* ${formatDuration(info.duration)}`], mark: '' })}\n\n${tt ? tiktokMenuText() : SOCIAL_OPTIONS.map((o, i) => bullet(i + 1, o)).join('\n')}\n\n${footer}`;
    await sendInfoCard(ctx, info, caption, { heading: tt ? 'No Watermark / Watermark / Audio' : 'Choose quality / audio', rows: (tt ? TIKTOK_OPTIONS.map(TIKTOK_ROW_TITLE) : SOCIAL_OPTIONS).map((t, i) => ({ id: String(i + 1), title: t })) });
  } catch (error) {
    console.error(`${source} download info failed:`, error?.stack || error);
    return panel(ctx, `❌ *${source.toUpperCase()} DOWNLOAD FAILED*\n\n${friendlyError(error, 'Could not read that URL.')}\n\nIf the video is private/age-restricted, owner can add cookies with *.cookies*.\n\n${footer}`);
  }
}

/* ───────────────────────── Movie card helpers: search ➜ details (quality buttons) ➜ file ───────────────────────── */

const clipText = (s, n) => { const t = String(s || '').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const MOVIE_POSTER = true;   // false = cards use the bot image (bot name + owner name branding); true = use the movie poster
const brand = () => getSettings().botName || config.botName;
const ownerLine = () => `┃ 👑 *Owner:* ${config.ownerName}\n`;
const MOVIE_HINT = '👇 *Tap a button below* (or reply with the number)\n↩️ *0* to cancel';
const gb = (mb) => `${Math.round(mb / 102.4) / 10} GB`;

// Card with image + text + buttons. Buttons are always shown here (this command is button based);
// if WhatsApp refuses the buttons, falls back to the normal card (the text still has the numbers).
async function sendMovieCard(ctx, thumbnail, caption, heading, rows) {
  if (buttonImageOn()) try {
    const image = MOVIE_POSTER && thumbnail ? await fetchThumb(thumbnail) : null;
    const res = await sendMenuCard(ctx.sock, ctx.jid, {
      caption: caption.split(footer).join('').replace(/\s+$/, ''), image: image || getBotImage(), heading, rows, footer, quoted: cardQuote(ctx.message),
      onSent: (id) => remember(sentIds, id)
    });
    if (res.ok) return;
  } catch (error) { console.error('Movie card failed:', error?.message || error); }
  // Sending the card must never turn a good search into an error: fall back step by step.
  try { return await sendInfoCard(ctx, { thumbnail: MOVIE_POSTER ? thumbnail : null }, caption, { heading, rows }); }
  catch (error) { console.error('Movie card (image) failed:', error?.message || error); }
  try { return await sendInfoCard(ctx, {}, caption, { heading, rows }); }
  catch (error) { console.error('Movie card (no image) failed:', error?.message || error); }
  return say(ctx, caption);
}


/* ───────────────────────── .loveyou animated large block-letter message ───────────────────────── */
async function runLoveYou(ctx, input) {
  // A trailing phone number is an optional destination; everything before it is the animated name.
  const raw = String(input || '').trim();
  const phoneMatch = raw.match(/(?:^|\s)(\+?[0-9][0-9\s()-]{7,}[0-9])\s*$/);
  const digits = phoneMatch ? phoneMatch[1].replace(/\D/g, '') : '';
  const name = (phoneMatch ? raw.slice(0, phoneMatch.index).trim() : raw).replace(/\s+/g, ' ').slice(0, 12);
  const target = digits ? `${digits}@s.whatsapp.net` : ctx.jid;
  const safeName = name.replace(/[\u0000-\u001f]/g, '').toUpperCase();
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Loading bar that fills up step by step.
  const loadingText = (pct) => {
    const full = Math.round(pct * 17 / 100);
    return `💗 *Installing Love...* ${pct}%\n\`\`\`\n${'█'.repeat(full)}${'░'.repeat(17 - full)}\n\`\`\`\n${pct < 100 ? '♡ Preparing something special ♡' : '✨ Love animation ready ✨'}`;
  };
  let loading;
  try {
    loading = await ctx.sock.sendMessage(target, { text: loadingText(0) },
      { quoted: target === ctx.jid ? ctx.message : undefined });
    for (let pct = 10; pct <= 100; pct += 10) {
      await wait(350);
      await ctx.sock.sendMessage(target, { text: loadingText(pct), edit: loading.key });
    }
    await wait(500);
  } catch (error) {
    console.error('LoveYou loading stage failed:', error?.message || error);
  }

  // Large 3x5 block font, designed to fill most of a WhatsApp text message's width.
  const FONT = {
    A:['█▀█','█▀█','███','█ █','█ █'], B:['██▀','█ █','██▀','█ █','██▀'], C:['███','█  ','█  ','█  ','███'],
    D:['██▀','█ █','█ █','█ █','██▀'], E:['███','█  ','███','█  ','███'], F:['███','█  ','███','█  ','█  '],
    G:['███','█  ','█ █','█ █','███'], H:['█ █','█ █','███','█ █','█ █'], I:['███',' █ ',' █ ',' █ ','███'],
    J:['  █','  █','  █','█ █','███'], K:['█ █','█ █','██ ','█ █','█ █'], L:['█  ','█  ','█  ','█  ','███'],
    M:['█ █','███','███','█ █','█ █'], N:['█ █','███','███','███','█ █'], O:['███','█ █','█ █','█ █','███'],
    P:['███','█ █','███','█  ','█  '], Q:['███','█ █','█ █','███','  █'], R:['███','█ █','███','█ █','█ █'],
    S:['███','█  ','███','  █','███'], T:['███',' █ ',' █ ',' █ ',' █ '], U:['█ █','█ █','█ █','█ █','███'],
    V:['█ █','█ █','█ █','█ █',' █ '], W:['█ █','█ █','███','███','█ █'], X:['█ █','█ █',' █ ','█ █','█ █'],
    Y:['█ █','█ █',' █ ',' █ ',' █ '], Z:['███','  █',' █ ','█  ','███'],
    '0':['███','█ █','█ █','█ █','███'], '1':[' █ ','██ ',' █ ',' █ ','███'], '2':['███','  █','███','█  ','███'],
    '3':['███','  █','███','  █','███'], '4':['█ █','█ █','███','  █','  █'], '5':['███','█  ','███','  █','███'],
    '6':['███','█  ','███','█ █','███'], '7':['███','  █','  █','  █','  █'], '8':['███','█ █','███','█ █','███'],
    '9':['███','█ █','███','  █','███']
  };
  // Every frame is the same 17x17 "screen", so the message never jumps while it is edited.
  const W = 17, H = 17, OFF = '░';
  const center = (line) => {
    const left = Math.floor((W - line.length) / 2);
    return OFF.repeat(left) + line + OFF.repeat(W - left - line.length);
  };
  const screen = (rows) => {
    const top = Math.floor((H - rows.length) / 2);
    return Array.from({ length: H }, (_, i) => center(rows[i - top] || ''));
  };
  const word = (value) => Array.from({ length: 5 }, (_, row) =>
    [...value].map(ch => FONT[ch]?.[row] || '   ').join(' ').replace(/ /g, OFF));
  const stack = (words) => screen(words.flatMap((w, i) => (i ? [''] : []).concat(word(w))));

  const love = stack(['I', 'LOVE', 'YOU']);          // one under the other
  const frames = [];
  const add = (rows, title = '💗') => frames.push({ rows, title });

  // 1. The letters are painted from top to bottom.
  for (const n of [3, 5, 8, 11, 14, 17]) {
    add(love.map((r, i) => i < n ? r : OFF.repeat(W)));
  }
  // 2. A shine sweeps across the words.
  for (const x of [0, 6, 12, 18, 24]) {
    add(love.map((r, y) => [...r].map((c, i) =>
      c !== OFF && Math.abs(i + y / 2 - x) < 2.5 ? '▓' : c).join('')), '✨');
  }
  // 3. Beating heart.
  const big = screen(['░███░░░███░', '█████░█████', '███████████', '███████████',
    '░█████████░', '░░███████░░', '░░░█████░░░', '░░░░███░░░░', '░░░░░█░░░░░']);
  const small = screen(['░██░░░██░', '████░████', '█████████', '░███████░', '░░█████░░', '░░░███░░░', '░░░░█░░░░']);
  for (const h of [small, big, small, big]) add(h, '💖');
  // 4. The name (if given), 4 letters per line.
  const letters = [...safeName].filter(ch => FONT[ch]);
  if (letters.length) {
    const parts = letters.join('').match(/.{1,4}/g);
    const art = stack(parts);
    for (const n of [6, 11, 17]) add(art.map((r, i) => i < n ? r : OFF.repeat(W)), '💞');
    add(art, '✨');
    add(big, '💖');
  }
  // 5. Final picture.
  add(love, '💗');

  const render = ({ rows, title }, i) => {
    const pos = Math.round((i / (frames.length - 1)) * 12);
    const bar = '━'.repeat(pos) + '●' + '─'.repeat(12 - pos);
    const end = i === frames.length - 1;
    return `${title} ♡ ${title}\n\`\`\`\n${rows.join('\n')}\n\`\`\`\n${end ? '↻' : '▶'} ${bar}${end && safeName ? `\n💗 *${safeName}* 💗` : ''}`;
  };

  // Same message as the loading bar: loading turns into the animation.
  let animation = loading;
  try {
    for (let i = 0; i < frames.length; i++) {
      const text = render(frames[i], i);
      if (!animation) {
        animation = await ctx.sock.sendMessage(target, { text },
          { quoted: target === ctx.jid ? ctx.message : undefined });
      } else {
        await wait(500);
        await ctx.sock.sendMessage(target, { text, edit: animation.key });
      }
    }
  } catch (error) {
    console.error('LoveYou animation failed:', error?.stack || error);
    if (!animation) return say(ctx, `❌ Could not send the LoveYou animation. Check the number and try again.\n\n${footer}`);
  }
}

/* ───────────────────────── CartoonLK API flow ───────────────────────── */
const CARTOON_API = 'https://pasiyaofc.vercel.app/api/cartoons';
const CARTOON_API_KEY = 'pasiya_62a864daf01fb05c39ace00570767a30a279e2f628db04d1';

async function cartoonApi(path, params = {}) {
  const u = new URL(`${CARTOON_API}/${path}`);
  for (const [k, v] of Object.entries({ ...params, apikey: CARTOON_API_KEY })) u.searchParams.set(k, String(v));
  const r = await fetch(u);
  if (!r.ok) throw new Error(`Cartoon API returned HTTP ${r.status}`);
  const j = await r.json();
  if (!j.success) throw new Error(j.message || 'Cartoon API request failed');
  return j.result;
}

async function startCartoonFlow(ctx, input) {
  if (!input) return askForInput(ctx, 'cartoonlk');
  try {
    await say(ctx, '🔎 *Searching Cartoons.lk...*');
    const data = await cartoonApi('search', { q: input, limit: 12, page: 1 });
    const results = (data.results || []).slice(0, 10);
    if (!results.length) return panel(ctx, `❌ No cartoons found for *${clipText(input, 40)}*.\\n\\n${footer}`);
    setState(ctx.key, { kind: 'movie', step: 'cl-search', results });
    const lines = results.map((r, i) => `${i + 1} ➜ 🧩 *${clipText(r.title, 85)}*`).join('\\n');
    const caption = `╭━━━〔 🧩 *${brand()} CARTOONLK* 〕━━━╮\\n┃ 🤖 *Bot:* ${brand()}\\n${ownerLine()}┃ 🔎 *Search:* ${clipText(input, 40)}\\n┃ 📦 *Results:* ${results.length}\\n╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯\\n\\n${lines}\\n\\nReply with a number to select.\\n\\n${footer}`;
    return sendMovieCard(ctx, results[0]?.poster, caption, 'Select a cartoon',
      results.map((r, i) => ({ id: String(i + 1), title: `${i + 1}. ${clipText(r.title, 24)}`, description: 'Cartoons.lk' })));
  } catch (e) {
    console.error('CartoonLK search failed:', e?.stack || e);
    return panel(ctx, `❌ *CARTOONLK SEARCH FAILED*\\n\\n${friendlyError(e, 'Could not search Cartoons.lk.')}\\n\\n${footer}`);
  }
}

async function showCartoonDetails(ctx, state, n) {
  const item = state.results[n - 1];
  if (!item) return say(ctx, `❌ Reply with a number from *1* to *${state.results.length}*.`);
  try {
    await say(ctx, `📥 *Loading:* ${clipText(item.title, 70)}`);
    const d = await cartoonApi('details', { url: item.url });
    const count = Math.max(0, Number(d.episodeCount || 0));
    if (!count) return panel(ctx, `❌ No episodes found for *${clipText(d.title || item.title, 60)}*.\\n\\n${footer}`);
    setState(ctx.key, { kind: 'movie', step: 'cl-episode', title: d.title || item.title, url: item.url, count });
    const lines = Array.from({ length: Math.min(count, 30) }, (_, i) => `${i + 1} ➜ Episode ${i + 1}`).join('\\n');
    const caption = `╭━━━〔 🧩 *CARTOONLK* 〕━━━╮\\n┃ 🎬 *${clipText(d.title || item.title, 70)}*\\n┃ 📺 *Episodes:* ${count}\\n╰━━━━━━━━━━━━━━━━━━━━━━╯\\n\\n${lines}\\n\\nReply with episode number (1-${Math.min(count, 30)}).\\n\\n${footer}`;
    return sendMovieCard(ctx, d.poster || item.poster, caption, 'Select episode',
      Array.from({ length: Math.min(count, 30) }, (_, i) => ({ id: String(i + 1), title: `Episode ${i + 1}`, description: 'Download links' })));
  } catch (e) {
    console.error('CartoonLK details failed:', e?.stack || e);
    return panel(ctx, `❌ *CARTOONLK DETAILS FAILED*\\n\\n${friendlyError(e, 'Could not load cartoon details.')}\\n\\n${footer}`);
  }
}

async function showCartoonDownload(ctx, state, n) {
  if (n < 1 || n > Math.min(state.count, 30)) return say(ctx, `❌ Reply with an episode number from *1* to *${Math.min(state.count, 30)}*.`);
  clearState(ctx.key);
  let lastError;
  try {
    await say(ctx, `⏳ *${brand()}* is preparing *${clipText(state.title, 65)}* - Episode ${n}.\\nThe cartoon file will be sent here; please wait...`);
    const d = await cartoonApi('download', { url: state.url, episode: n });
    const links = (Array.isArray(d.links) ? d.links : [])
      .map((x) => ({ ...x, fileUrl: x.directUrl || x.url }))
      .filter((x) => { const u = String(x.fileUrl || ''); return u.startsWith('https://') || u.startsWith('http://'); })
      .sort((a, b) => Number(Boolean(b.direct)) - Number(Boolean(a.direct)));
    if (!links.length) return panel(ctx, `❌ No working file sources were returned for Episode ${n}.\\n\\n${footer}`);

    for (const candidate of links) {
      let counter;
      try {
        await heavy(async () => {
          const opened = await openMovieStream(candidate.fileUrl, 'https://cartoons.lk/');
          counter = opened.counter;
          const ext = (String(candidate.filename || '').match(/\\.(mp4|mkv|avi|webm)$/i)?.[1]
            || String(candidate.mimeType || '').includes('matroska') && 'mkv'
            || 'mp4').toLowerCase();
          const safeTitle = String(state.title || 'Cartoon').replace(/[\\\\/:*?"<>|\\x00-\\x1F]/g, '').replace(/\\s+/g, ' ').trim();
          const fileName = String(candidate.filename || `${safeTitle} Episode ${n}.${ext}`)
            .replace(/[\\\\/:*?"<>|\\x00-\\x1F]/g, '').replace(/\\s+/g, ' ').trim();
          const mime = ext === 'mkv' ? 'video/x-matroska' : ext === 'webm' ? 'video/webm' : 'video/mp4';
          await say(ctx, `📤 Sending *${fileName}*${opened.size ? ` (${(opened.size / 1048576).toFixed(0)} MB)` : ''} to this chat...`).catch(() => {});
          await ctx.sock.sendMessage(ctx.jid, {
            document: { stream: opened.stream },
            mimetype: mime,
            fileName,
            caption: `🧩 *${state.title}*\\n📺 Episode ${n}\\n🤖 ${brand()}\\n\\n${footer}`
          }, { quoted: ctx.message });
        });
        return;
      } catch (e) {
        e.streamed = counter?.bytes || 0;
        lastError = e;
        console.error(`CartoonLK file source failed after ${e.streamed} bytes:`, e?.stack || e?.message || e);
        if (e.streamed > 5 * 1024 * 1024) break;
      }
    }
    return panel(ctx, `❌ *CARTOONLK FILE SEND FAILED*\\n\\n${friendlyError(lastError, 'Could not send the cartoon file to WhatsApp. The file host may be temporarily unavailable or the file may exceed the upload limit.')}\\n\\nPlease try the episode again later.\\n\\n${footer}`);
  } catch (e) {
    console.error('CartoonLK download failed:', e?.stack || e);
    return panel(ctx, `❌ *CARTOONLK DOWNLOAD FAILED*\\n\\n${friendlyError(e, 'Could not download the cartoon file.')}\\n\\n${footer}`);
  }
}

async function handleMovieChoice(ctx, state, n) {
  if (n === 0) { clearState(ctx.key); return say(ctx, '❎ Cancelled.'); }
  if (state.step === 'ph-search') return showPhQualities(ctx, state, n);
  if (state.step === 'ph-quality') {
    const q = state.qualities[n - 1];
    if (!q) return say(ctx, `❌ Reply with a number from *1* to *${state.qualities.length}* (or *0* to cancel).`);
    clearState(ctx.key);
    return sendPhVideo(ctx, state.title, state.url, q);
  }
  if (state.step === 'xx-search') return showXnxxQualities(ctx, state, n);
  if (state.step === 'xx-quality') {
    const q = state.qualities[n - 1];
    if (!q) return say(ctx, `❌ Reply with a number from *1* to *${state.qualities.length}* (or *0* to cancel).`);
    clearState(ctx.key);
    return sendXnxxVideo(ctx, state.title, state.url, q);
  }
  if (state.step === 'yx-search') return showYouxPick(ctx, state, n);
  if (state.step === 'bs-search') return showBaiscopesDetails(ctx, state, n);
  if (state.step === 'bs-pick') {
    const link = state.links[n - 1];
    if (!link) return say(ctx, `❌ Reply with a number from *1* to *${state.links.length}* (or *0* to cancel).`);
    if (link.tooBig) return say(ctx, `⚠️ *${link.label}* is *${link.size}* - WhatsApp cannot send a file bigger than 2 GB.\nPlease choose another option (or *0* to cancel).`);
    clearState(ctx.key);
    return sendBaiscopesFile(ctx, { title: state.title, link, links: state.links });
  }
  if (state.step === 'cl-search') return showCartoonDetails(ctx, state, n);
  if (state.step === 'cl-episode') return showCartoonDownload(ctx, state, n);
  if (state.step === 'cs-search') return showCineDetails(ctx, state, n);
  if (state.step === 'cs-quality') {
    const group = state.groups[n - 1];
    if (!group) return say(ctx, `❌ Reply with a number from *1* to *${state.groups.length}* (or *0* to cancel).`);
    if (group.tooBig) return say(ctx, `⚠️ *${group.quality}* is *${group.size}* - WhatsApp cannot send a file bigger than 2 GB.\nPlease choose another quality (or *0* to cancel).`);
    clearState(ctx.key);
    return sendCineFile(ctx, { title: state.title, quality: group.quality, links: group.links });
  }
  if (state.step === 'ss-search') return showSinhalaDetails(ctx, state, n);
  if (state.step === 'ss-quality') {
    const group = state.groups[n - 1];
    if (!group) return say(ctx, `❌ Reply with a number from *1* to *${state.groups.length}* (or *0* to cancel).`);
    if (group.tooBig) return say(ctx, `⚠️ *${group.quality}* is *${group.size}* - WhatsApp cannot send a file bigger than 2 GB.\nPlease choose another quality (or *0* to cancel).`);
    clearState(ctx.key);
    return sendSinhalaFile(ctx, { title: state.title, quality: group.quality, links: group.links });
  }
}


/* ───────────────────────── SinhalaSub movie flow: search ➜ details (quality buttons) ➜ file ───────────────────────── */

// SINHALASUB_MODE=auto (default): movie picked -> first working download link is sent.  SINHALASUB_MODE=quality: ask 480p/720p/1080p first.
const SS_MODE = String(process.env.SINHALASUB_MODE || 'quality').toLowerCase();

async function startSinhalaFlow(ctx, input) {
  if (!input) return askForInput(ctx, 'sinhalasub');
  try {
    await say(ctx, '🔎 *Searching SinhalaSub...*');
    const results = (await ssSearch(input)).slice(0, 10);
    if (!results.length) return panel(ctx, `❌ No results for *${input}*.\n\n${footer}`);
    setState(ctx.key, { kind: 'movie', step: 'ss-search', results });
    const meta = (r) => [r.year, r.language, r.quality].filter(Boolean).join(' • ');
    const lines = results.map((r, i) => `${i + 1} ➜ 🎬 *${ssTitle(r.title)}*\n      📅 ${meta(r) || 'N/A'}`).join('\n');
    const caption = `╭━━━〔 🍿 *${brand()} SINHALASUB* 〕━━━╮\n┃ 🤖 *Bot:* ${brand()}\n${ownerLine()}┃ 🔎 *Search:* ${clipText(input, 40)}\n┃ 📦 *Results:* ${results.length}\n╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n${lines}\n\n${MOVIE_HINT}\n\n${footer}`;
    await sendMovieCard(ctx, results[0]?.image, caption, 'Select a movie',
      results.map((r, i) => ({ id: String(i + 1), title: `${i + 1}. ${clipText(ssTitle(r.title), 20)}`, description: meta(r) || 'Movie' })));
  } catch (error) {
    console.error('SinhalaSub search failed:', error?.stack || error);
    return panel(ctx, `❌ *SINHALASUB SEARCH FAILED*\n\n${friendlyError(error, 'Could not reach SinhalaSub.')}\n\n${footer}`);
  }
}

async function showSinhalaDetails(ctx, state, n) {
  const item = state.results[n - 1];
  if (!item) return say(ctx, `❌ Reply with a number from *1* to *${state.results.length}*.`);
  clearState(ctx.key);
  try {
    await say(ctx, `📥 *Loading:* ${ssTitle(item.title)}`);
    const d = await ssDetails(item.url);
    const title = ssTitle(d.title || item.title);
    if (!d.links.length) return panel(ctx, `❌ No download links found for *${title}*.\n\n${footer}`);
    if (SS_MODE !== 'quality') return sendSinhalaFile(ctx, { title, quality: '', links: d.ordered, poster: d.posterImage || item.image });   // first working server wins
    const synopsis = clipText(String(d.synopsis || '').replace(/\s+/g, ' '), 400);
    const qLines = d.byQuality.map((g, i) => `${i + 1} ➜ 🎚️ *${g.quality}*${g.size ? ` • ${g.size}` : ''}${g.tooBig ? ' ⚠️ too big for WhatsApp' : ''}`).join('\n');
    setState(ctx.key, { kind: 'movie', step: 'ss-quality', title, groups: d.byQuality });
    const caption = `╭━━━〔 🍿 *${title}* 〕━━━╮\n┃ 🤖 *Bot:* ${brand()}\n╰━━━━━━━━━━━━━━━━━━━━━━╯\n${synopsis ? `\n📝 ${synopsis}\n` : ''}\n🎚️ *SELECT QUALITY*\n${qLines}\n\n${MOVIE_HINT}\n\n${footer}`;
    return await sendMovieCard(ctx, d.posterImage || item.image, caption, 'Select quality',
      d.byQuality.map((g, i) => ({ id: String(i + 1), title: `${i + 1}. ${g.quality}`, description: g.size ? `${g.size}${g.tooBig ? ' (too big)' : ''}` : `${g.links.length} servers` })));
  } catch (error) {
    console.error('SinhalaSub details failed:', error?.stack || error);
    return panel(ctx, `❌ *SINHALASUB ERROR*\n\n${friendlyError(error, 'Could not load the movie details.')}\n\n${footer}`);
  }
}

function ssFileName(state, link, used) {
  const ext = (String(used?.fileName || '').match(/\.(mp4|mkv|avi|webm)$/i)?.[1] || String(used?.url || '').match(/\.(mp4|mkv|avi|webm)(\?|$)/i)?.[1] || 'mp4').toLowerCase();
  const base = `${state.title} SinhalaSub`;
  return `${base.replace(/[\\/:*?"<>|\x00-\x1F]/g, '').replace(/\s+/g, ' ').trim()}.${ext}`;
}

// Sends the movie in the quality the user picked. The servers for that quality are tried one after another
// (DLServer-01 -> DLServer-02 -> Telegram -> FilesPayout -> Pixeldrain -> the rest); the first one that works sends the movie
// into this chat. Each link is first sent straight from its URL; if that fails it is downloaded once and uploaded.
// Streams ONE movie from the file server straight into WhatsApp: server -> (our encrypt) -> WhatsApp upload.
// Nothing is held in RAM (chunks only). The file server needs the Referer header, which Baileys' own {url} download does not send
// (that is why the old direct send often failed first and then downloaded the whole movie a SECOND time). So we open the stream
// ourselves with the right headers and hand it to Baileys as {stream}.
const MOVIE_MAX_BYTES = Number(process.env.MAX_MOVIE_MB || 1900) * 1024 * 1024;
async function sendMovieStreamToWhatsApp(ctx, url, referer, fileName, caption) {
  if (!/^https?:\/\//i.test(String(url || ''))) {
    throw new Error('The movie API did not return a valid HTTP download URL.');
  }

  // Stream the remote movie URL directly through Baileys. Do not first save
  // the entire movie to /tmp or /home/container/tmp; this avoids filling the
  // host's temporary disk while preserving the old direct-stream delivery.
  const ext = String(fileName || '').split('.').pop().toLowerCase();
  const mimetype = ext === 'mkv' ? 'video/x-matroska'
    : ext === 'avi' ? 'video/x-msvideo'
    : ext === 'webm' ? 'video/webm'
    : ext === 'mov' ? 'video/quicktime'
    : 'video/mp4';

  await say(ctx, `📤 Sending *${fileName}* directly to WhatsApp. Please wait...`).catch(() => {});
  return await ctx.sock.sendMessage(ctx.jid, {
    video: { url },
    mimetype,
    fileName,
    caption
  }, { quoted: ctx.message });
}

async function sendSinhalaFile(ctx, state) {
  let lastError;
  // Try every available server by default; an explicit positive env value can cap attempts.
  const configuredMax = Number(process.env.SINHALASUB_MAX_SERVERS || 0);
  const maxServers = Number.isFinite(configuredMax) && configuredMax > 0 ? Math.floor(configuredMax) : state.links.length;
  const links = state.links.slice(0, maxServers);
  await say(ctx, `⏳ *${brand()}* is getting *${state.title}*${state.quality ? ` (${state.quality})` : ''}.\nIt tries the servers one by one until one works...`);
  let lastDirect = null;
  for (let i = 0; i < links.length; i++) {
    const candidate = links[i];
    try {
      const direct = await ssDirect(candidate.url);
      lastDirect = direct;
      const quality = (String(direct.fileName).match(QRE) || [])[1]?.toLowerCase() || state.quality || '';   // the real file name tells the true quality
      const caption = `🍿 *${state.title}*\n${quality ? `🎚️ ${quality}\n` : ''}🖥️ ${candidate.server}\n🤖 ${brand()}\n\n${footer}`;
      const fileName = ssFileName(state, candidate, direct);
      let counter;
      try {
        await heavy(() => sendMovieStreamToWhatsApp(ctx, direct.url, SS_REFERER, fileName, caption));
        return;
      } catch (e) {
        if (e.streamed == null) e.streamed = counter?.bytes || 0;
        throw e;
      }
    } catch (e) {
      lastError = e;
      console.error(`SinhalaSub ${candidate.server} (${state.quality}) failed after ${e?.streamed || 0} bytes:`, e?.stack || e?.message || e);
      // Once a large stream has started, do not silently send a link or restart a long upload.
      if (e?.streamed > 5 * 1024 * 1024) break;
      const next = links[i + 1];
      if (next) await say(ctx, `⚠️ *${candidate.server}* did not work. Trying *${next.server}*...`).catch(() => {});
    }
  }
  return panel(ctx, `❌ *SINHALASUB FILE SEND FAILED*\n\nThe movie could not be streamed into WhatsApp.\n${lastError ? `⚠️ ${clipText(String(lastError.message || lastError), 180)}\n` : ''}\n${lastError?.code === 'ENOSPC' ? 'The hosting runtime reported that its writable temporary storage is full or restricted.' : 'Try another quality or a smaller file.'}${lastDirect?.url ? `\n\n📥 *Backup direct link:*\n${lastDirect.url}` : ''}\n\n${footer}`);
}

async function sendMovieLink(ctx, state, direct, quality, error) {
  const why = error ? `\n⚠️ Could not send the file here (${clipText(String(error?.message || error), 80)}).` : '';
  return say(ctx, `🍿 *${state.title}*${quality ? ` (${quality})` : ''}${why}\n\n📥 *Direct download link:*\n${direct.url}\n\nOpen it in your browser / download manager.\n\n${footer}`);
}

/* ───────────────────────── 18+ (.ph): search ➜ pick ➜ quality ➜ video ───────────────────────── */

// Adults-only switch: NSFW_ENABLED=0 turns it off, NSFW_IN_GROUPS=0 keeps it to private chats.
async function phAllowed(ctx) {
  if (!nsfwEnabled()) { await panel(ctx, `🔞 The 18+ section is switched off on this bot.\n\n${footer}`); return false; }
  if (isGroup(ctx.jid) && !nsfwInGroups()) { await panel(ctx, `🔞 The 18+ section works in *private chat* only.\nSend it to the bot inbox.\n\n${footer}`); return false; }
  return true;
}

async function startPhFlow(ctx, input) {
  if (!(await phAllowed(ctx))) return;
  if (!input) return askForInput(ctx, 'ph');
  try {
    await say(ctx, '🔎 *Searching...*');
    const results = await phSearch(input, 10);
    if (!results.length) return panel(ctx, `❌ No results for *${clipText(input, 40)}*.\n\n${footer}`);
    setState(ctx.key, { kind: 'movie', step: 'ph-search', results });
    const lines = results.map((r, i) => `${i + 1} ➜ 🎬 *${clipText(r.title, 60)}*\n      ⏱️ ${r.duration} • 👁️ ${r.views}${r.added ? ` • 🗓️ ${r.added}` : ''}`).join('\n');
    const caption = `╭━━━〔 🔞 *${brand()} 18+* 〕━━━╮\n┃ 🔎 *Search:* ${clipText(input, 40)}\n┃ 📦 *Results:* ${results.length}\n╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n${lines}\n\n${MOVIE_HINT}\n\n${footer}`;
    await sendMovieCard(ctx, results[0]?.thumbnail, caption, 'Select a video',
      results.map((r, i) => ({ id: String(i + 1), title: `${i + 1}. ${clipText(r.title, 20)}`, description: `${r.duration} • ${r.views} views` })));
  } catch (error) {
    console.error('PH search failed:', error?.stack || error);
    return panel(ctx, `❌ *SEARCH FAILED*\n\n${friendlyError(error, 'Could not search right now.')}\n\n${footer}`);
  }
}

async function showPhQualities(ctx, state, n) {
  const item = state.results[n - 1];
  if (!item) return say(ctx, `❌ Reply with a number from *1* to *${state.results.length}*.`);
  clearState(ctx.key);
  try {
    await say(ctx, `📥 *Loading:* ${clipText(item.title, 60)}`);
    const d = await phDetails(item.url);
    const qualities = [...new Set(d.qualities)].sort((a, b) => parseInt(a) - parseInt(b));
    if (!qualities.length) return panel(ctx, `❌ No download qualities found for this video.\n\n${footer}`);
    const title = d.title || item.title;
    setState(ctx.key, { kind: 'movie', step: 'ph-quality', title, url: item.url, qualities });
    const info = [`⏱️ *Duration:* ${d.duration}`, `👁️ *Views:* ${d.views}`, d.rating ? `👍 *Rating:* ${d.rating}` : '', d.uploader ? `👤 *By:* ${d.uploader}` : ''].filter(Boolean).join('\n');
    const qLines = qualities.map((q, i) => `${i + 1} ➜ 🎚️ *${q}*`).join('\n');
    const caption = `╭━━━〔 🔞 *${clipText(title, 40)}* 〕━━━╮\n┃ 🤖 *Bot:* ${brand()}\n╰━━━━━━━━━━━━━━━━━━━━━━╯\n\n${info}\n\n🎚️ *SELECT QUALITY*\n${qLines}\n\n${MOVIE_HINT}\n\n${footer}`;
    return await sendMovieCard(ctx, d.thumbnail || item.thumbnail, caption, 'Select quality',
      qualities.map((q, i) => ({ id: String(i + 1), title: `${i + 1}. ${q}`, description: 'MP4' })));
  } catch (error) {
    console.error('PH details failed:', error?.stack || error);
    return panel(ctx, `❌ *DETAILS FAILED*\n\n${friendlyError(error, 'Could not load that video.')}\n\n${footer}`);
  }
}

async function sendPhVideo(ctx, title, url, quality) {
  await say(ctx, `⏳ *${brand()}* is preparing *${quality}*...\nThis can take a minute - please wait, do not send it again.`);
  try {
    await heavy(async () => {
      const r = await phDownload(url, quality);
      try {
        const name = safeName(title || r.title) || 'video';
        const caption = `🔞 *${clipText(name, 80)}* (${r.quality})\n\n© ${brand()}`;
        if (r.size > 60 * 1024 * 1024) await ctx.sock.sendMessage(ctx.jid, { document: { url: r.file }, mimetype: 'video/mp4', fileName: `${name}.mp4`, caption }, { quoted: ctx.message });   // too big for a normal WhatsApp video
        else await ctx.sock.sendMessage(ctx.jid, { video: { url: r.file }, mimetype: 'video/mp4', caption }, { quoted: ctx.message });
      } finally { cleanupAdult(r.file); }
    });
  } catch (error) {
    console.error('PH download failed:', error?.stack || error);
    await panel(ctx, `❌ *DOWNLOAD FAILED*\n\n${friendlyError(error, 'Could not prepare that video.')}\n\nTry another quality or another video.\n\n${footer}`);
  }
}

/* ───────────────────────── 18+ (.xnxx): search ➜ pick ➜ quality ➜ video ───────────────────────── */

async function startXnxxFlow(ctx, input) {
  if (!(await phAllowed(ctx))) return;
  if (!input) return askForInput(ctx, 'xnxx');
  if (xnxxBlockedQuery(input)) return panel(ctx, `🚫 That search is not allowed.\n\n${footer}`);
  try {
    await say(ctx, '🔎 *Searching...*');
    const results = await xnxxSearch(input, 10);
    if (!results.length) return panel(ctx, `❌ No results for *${clipText(input, 40)}*.\n\n${footer}`);
    setState(ctx.key, { kind: 'movie', step: 'xx-search', results });
    const lines = results.map((r, i) => `${i + 1} ➜ 🎬 *${clipText(r.title, 60)}*\n      ⏱️ ${r.duration} • 👁️ ${r.views}${r.resolution ? ` • 🎞️ ${r.resolution}` : ''}`).join('\n');
    const caption = `╭━━━〔 🔞 *${brand()} 18+ XNXX* 〕━━━╮\n┃ 🔎 *Search:* ${clipText(input, 40)}\n┃ 📦 *Results:* ${results.length}\n╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n${lines}\n\n${MOVIE_HINT}\n\n${footer}`;
    await sendMovieCard(ctx, results[0]?.thumbnail, caption, 'Select a video',
      results.map((r, i) => ({ id: String(i + 1), title: `${i + 1}. ${clipText(r.title, 20)}`, description: `${r.duration} • ${r.views} views` })));
  } catch (error) {
    console.error('XNXX search failed:', error?.stack || error);
    return panel(ctx, `❌ *SEARCH FAILED*\n\n${friendlyError(error, 'Could not search right now.')}\n\n${footer}`);
  }
}

async function showXnxxQualities(ctx, state, n) {
  const item = state.results[n - 1];
  if (!item) return say(ctx, `❌ Reply with a number from *1* to *${state.results.length}*.`);
  clearState(ctx.key);
  try {
    await say(ctx, `📥 *Loading:* ${clipText(item.title, 60)}`);
    const d = await xnxxDetails(item.url);
    const qualities = d.qualities;
    if (!qualities.length) return panel(ctx, `❌ No download qualities found for this video.\n\n${footer}`);
    const title = d.title || item.title;
    setState(ctx.key, { kind: 'movie', step: 'xx-quality', title, url: item.url, qualities });
    const info = [`⏱️ *Duration:* ${d.duration}`, `👁️ *Views:* ${d.views}`, d.rating ? `👍 *Rating:* ${d.rating}` : '', d.uploader ? `👤 *By:* ${d.uploader}` : '', d.tags.length ? `🏷️ ${d.tags.join(', ')}` : ''].filter(Boolean).join('\n');
    const qLines = qualities.map((q, i) => `${i + 1} ➜ 🎚️ *${q}*`).join('\n');
    const caption = `╭━━━〔 🔞 *${clipText(title, 40)}* 〕━━━╮\n┃ 🤖 *Bot:* ${brand()}\n╰━━━━━━━━━━━━━━━━━━━━━━╯\n\n${info}\n\n🎚️ *SELECT QUALITY*\n${qLines}\n\n${MOVIE_HINT}\n\n${footer}`;
    return await sendMovieCard(ctx, d.thumbnail || item.thumbnail, caption, 'Select quality',
      qualities.map((q, i) => ({ id: String(i + 1), title: `${i + 1}. ${q}`, description: 'MP4' })));
  } catch (error) {
    console.error('XNXX details failed:', error?.stack || error);
    return panel(ctx, `❌ *DETAILS FAILED*\n\n${friendlyError(error, 'Could not load that video.')}\n\n${footer}`);
  }
}

async function sendXnxxVideo(ctx, title, url, quality) {
  await say(ctx, `⏳ *${brand()}* is preparing *${quality}*...\nThis can take a minute - please wait, do not send it again.`);
  try {
    await heavy(async () => {
      const r = await xnxxDownload(url, quality);
      try {
        const name = safeName(title || r.title) || 'video';
        const caption = `🔞 *${clipText(name, 80)}* (${r.quality})\n\n© ${brand()}`;
        if (r.size > 60 * 1024 * 1024) await ctx.sock.sendMessage(ctx.jid, { document: { url: r.file }, mimetype: 'video/mp4', fileName: `${name}.mp4`, caption }, { quoted: ctx.message });
        else await ctx.sock.sendMessage(ctx.jid, { video: { url: r.file }, mimetype: 'video/mp4', caption }, { quoted: ctx.message });
      } finally { cleanupAdult(r.file); }
    });
  } catch (error) {
    console.error('XNXX download failed:', error?.stack || error);
    await panel(ctx, `❌ *DOWNLOAD FAILED*\n\n${friendlyError(error, 'Could not prepare that video.')}\n\nTry another quality or another video.\n\n${footer}`);
  }
}

/* ───────────────────────── 18+ (.youx): search ➜ pick ➜ video (no quality step: one mp4) ───────────────────────── */

async function startYouxFlow(ctx, input) {
  if (!(await phAllowed(ctx))) return;
  if (!input) return askForInput(ctx, 'youx');
  if (xnxxBlockedQuery(input)) return panel(ctx, `🚫 That search is not allowed.\n\n${footer}`);
  try {
    await say(ctx, '🔎 *Searching...*');
    const results = await youxSearch(input, 10);
    if (!results.length) return panel(ctx, `❌ No results for *${clipText(input, 40)}*.\n\n${footer}`);
    setState(ctx.key, { kind: 'movie', step: 'yx-search', results });
    const lines = results.map((r, i) => `${i + 1} ➜ 🎬 *${clipText(r.title, 60)}*\n      ⏱️ ${r.duration}${r.posted ? ` • 🗓️ ${r.posted}` : ''}`).join('\n');
    const caption = `╭━━━〔 🔞 *${brand()} 18+ YOUX* 〕━━━╮\n┃ 🔎 *Search:* ${clipText(input, 40)}\n┃ 📦 *Results:* ${results.length}\n╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n${lines}\n\n${MOVIE_HINT}\n\n${footer}`;
    await sendMovieCard(ctx, results[0]?.thumbnail, caption, 'Select a video',
      results.map((r, i) => ({ id: String(i + 1), title: `${i + 1}. ${clipText(r.title, 20)}`, description: r.duration })));
  } catch (error) {
    console.error('YOUX search failed:', error?.stack || error);
    return panel(ctx, `❌ *SEARCH FAILED*\n\n${friendlyError(error, 'Could not search right now.')}\n\n${footer}`);
  }
}

async function showYouxPick(ctx, state, n) {
  const item = state.results[n - 1];
  if (!item) return say(ctx, `❌ Reply with a number from *1* to *${state.results.length}*.`);
  clearState(ctx.key);
  try {
    await say(ctx, `📥 *Loading:* ${clipText(item.title, 60)}`);
    const d = await youxDetails(item.url);   // also runs the safety check on tags / categories
    return await sendYouxVideo(ctx, d.title || item.title, item.url);
  } catch (error) {
    console.error('YOUX details failed:', error?.stack || error);
    return panel(ctx, `❌ *DETAILS FAILED*\n\n${friendlyError(error, 'Could not load that video.')}\n\n${footer}`);
  }
}

async function sendYouxVideo(ctx, title, url) {
  await say(ctx, `⏳ *${brand()}* is preparing the video...\nThis can take a minute - please wait, do not send it again.`);
  try {
    await heavy(async () => {
      const r = await youxDownload(url);
      try {
        const name = safeName(title || r.title) || 'video';
        const caption = `🔞 *${clipText(name, 80)}* (${r.quality})\n\n© ${brand()}`;
        if (r.size > 60 * 1024 * 1024) await ctx.sock.sendMessage(ctx.jid, { document: { url: r.file }, mimetype: 'video/mp4', fileName: `${name}.mp4`, caption }, { quoted: ctx.message });
        else await ctx.sock.sendMessage(ctx.jid, { video: { url: r.file }, mimetype: 'video/mp4', caption }, { quoted: ctx.message });
      } finally { cleanupAdult(r.file); }
    });
  } catch (error) {
    console.error('YOUX download failed:', error?.stack || error);
    await panel(ctx, `❌ *DOWNLOAD FAILED*\n\n${friendlyError(error, 'Could not prepare that video.')}\n\nTry another video.\n\n${footer}`);
  }
}

/* ───────────────────────── .cinesubz movies: search ➜ details (quality) ➜ file (same flow as SinhalaSub) ───────────────────────── */

async function startCineFlow(ctx, input) {
  if (!input) return askForInput(ctx, 'cinesubz');
  try {
    await say(ctx, '🔎 *Searching CineSubz...*');
    const results = (await csSearch(input)).slice(0, 10);
    if (!results.length) return panel(ctx, `❌ No results for *${clipText(input, 40)}*.\n\n${footer}`);
    setState(ctx.key, { kind: 'movie', step: 'cs-search', results });
    const meta = (r) => [r.imdb ? `⭐ ${r.imdb}` : '', r.quality].filter(Boolean).join(' • ');
    const lines = results.map((r, i) => `${i + 1} ➜ 🎬 *${csTitle(r.title)}*\n      ${meta(r) || 'N/A'}`).join('\n');
    const caption = `╭━━━〔 🎞️ *${brand()} CINESUBZ* 〕━━━╮\n┃ 🤖 *Bot:* ${brand()}\n${ownerLine()}┃ 🔎 *Search:* ${clipText(input, 40)}\n┃ 📦 *Results:* ${results.length}\n╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n${lines}\n\n${MOVIE_HINT}\n\n${footer}`;
    await sendMovieCard(ctx, results[0]?.image, caption, 'Select a movie',
      results.map((r, i) => ({ id: String(i + 1), title: `${i + 1}. ${clipText(csTitle(r.title), 20)}`, description: meta(r) || 'Movie' })));
  } catch (error) {
    console.error('CineSubz search failed:', error?.stack || error);
    return panel(ctx, `❌ *CINESUBZ SEARCH FAILED*\n\n${friendlyError(error, 'Could not reach CineSubz.')}\n\n${footer}`);
  }
}

async function showCineDetails(ctx, state, n) {
  const item = state.results[n - 1];
  if (!item) return say(ctx, `❌ Reply with a number from *1* to *${state.results.length}*.`);
  clearState(ctx.key);
  try {
    await say(ctx, `📥 *Loading:* ${csTitle(item.title)}`);
    const d = await csDetails(item.url);
    const title = csTitle(d.title || item.title);
    if (!d.byQuality.length) return panel(ctx, `❌ No download links found for *${title}*.\n\n${footer}`);
    const poster = d.poster || item.image;
    if (SS_MODE !== 'quality') {   // auto mode: preferred quality first (SINHALASUB_QUALITY, default 720p)
      const want = String(process.env.SINHALASUB_QUALITY || '720p').toLowerCase();
      const ok = d.byQuality.filter((g) => !g.tooBig);
      const pick = ok.find((g) => g.quality === want) || ok.filter((g) => parseInt(g.quality) < parseInt(want)).pop() || ok[0] || d.byQuality[0];
      return sendCineFile(ctx, { title, quality: pick.quality, links: pick.links, poster });
    }
    const synopsis = clipText(d.synopsis, 400);
    const qLines = d.byQuality.map((g, i) => `${i + 1} ➜ 🎚️ *${g.quality}*${g.size ? ` • ${g.size}` : ''}${g.tooBig ? ' ⚠️ too big for WhatsApp' : ''}`).join('\n');
    setState(ctx.key, { kind: 'movie', step: 'cs-quality', title, groups: d.byQuality });
    const caption = `╭━━━〔 🎞️ *${title}* 〕━━━╮\n┃ 🤖 *Bot:* ${brand()}\n╰━━━━━━━━━━━━━━━━━━━━━━╯\n${synopsis ? `\n📝 ${synopsis}\n` : ''}\n🎚️ *SELECT QUALITY*\n${qLines}\n\n${MOVIE_HINT}\n\n${footer}`;
    return await sendMovieCard(ctx, poster, caption, 'Select quality',
      d.byQuality.map((g, i) => ({ id: String(i + 1), title: `${i + 1}. ${g.quality}`, description: g.size ? `${g.size}${g.tooBig ? ' (too big)' : ''}` : 'MP4' })));
  } catch (error) {
    console.error('CineSubz details failed:', error?.stack || error);
    return panel(ctx, `❌ *CINESUBZ ERROR*\n\n${friendlyError(error, 'Could not load the movie details.')}\n\n${footer}`);
  }
}

// Resolves the zt-link, then streams the file into WhatsApp (R2 link first, then Pixeldrain). If it cannot be sent, the direct link is given.
async function sendCineFile(ctx, state) {
  let lastError, lastDirect;
  const links = state.links.slice(0, 2);
  await say(ctx, `⏳ *${brand()}* is getting *${state.title}* (${state.quality}).\nIt tries the servers one by one until one works...`);
  for (let i = 0; i < links.length; i++) {
    try {
      const direct = await csDirect(links[i].url);
      lastDirect = direct;
      const ext = (String(direct.fileName).match(/\.(mp4|mkv|avi|webm)$/i)?.[1] || 'mp4').toLowerCase();
      const fileName = `${`${state.title} CineSubz ${state.quality}`.replace(/[\\/:*?"<>|\x00-\x1F]/g, '').replace(/\s+/g, ' ').trim()}.${ext}`;
      const caption = `🎞️ *${state.title}*\n🎚️ ${state.quality}${links[i].size ? ` • ${links[i].size}` : ''}\n🤖 ${brand()}\n\n${footer}`;
      for (const url of direct.urls.slice(0, 2)) {
        let counter;
        try {
          await heavy(() => sendMovieStreamToWhatsApp(ctx, url, CS_REFERER, fileName, caption));
          return;
        } catch (e) {
          if (e.streamed == null) e.streamed = counter?.bytes || 0;
          lastError = e;
          console.error(`CineSubz link failed after ${e.streamed} bytes:`, e?.stack || e?.message || e);
          if (e.streamed > 5 * 1024 * 1024) break; // large stream already started; don't restart or send a link
        }
      }
    } catch (e) {
      lastError = e;
      console.error('CineSubz resolve failed:', e?.stack || e?.message || e);
      if (links[i + 1]) await say(ctx, '⚠️ That server did not work. Trying the next one...').catch(() => {});
    }
  }
  return panel(ctx, `❌ *CINESUBZ FILE SEND FAILED*\n\n${lastError ? clipText(String(lastError.message || lastError), 180) : 'Could not stream the movie into WhatsApp.'}${lastDirect?.urls?.[0] ? `\n\n📥 *Backup direct link:*\n${lastDirect.urls[0]}` : ''}\n\nPlease try a smaller quality if the upload stopped midway.\n\n${footer}`);
}

async function sendCineLink(ctx, state, direct, error) {
  const why = error ? `\n⚠️ Could not send the file here (${clipText(String(error?.message || error), 80)}).` : '';
  const tg = direct.telegram ? `\n\n📨 *Telegram:*\n${direct.telegram}` : '';
  return say(ctx, `🎞️ *${state.title}* (${state.quality})${why}\n\n📥 *Direct download link:*\n${direct.urls[0]}${tg}\n\nOpen it in your browser / download manager.\n\n${footer}`);
}

/* ───────────────────────── .baiscopes movies: search ➜ details (download servers) ➜ file ───────────────────────── */

async function startBaiscopesFlow(ctx, input) {
  if (!input) return askForInput(ctx, 'baiscopes');
  try {
    await say(ctx, '🔎 *Searching Baiscopes...*');
    const results = (await bsSearch(input)).slice(0, 10);
    if (!results.length) return panel(ctx, `❌ No movies found for *${clipText(input, 40)}*.\n\n${footer}`);
    setState(ctx.key, { kind: 'movie', step: 'bs-search', results });
    const meta = (r) => [r.year, r.rating ? `⭐ ${r.rating}` : ''].filter(Boolean).join(' • ');
    const lines = results.map((r, i) => `${i + 1} ➜ 🎬 *${bsTitle(r.title)}*\n      ${meta(r) || 'N/A'}`).join('\n');
    const caption = `╭━━━〔 🎬 *${brand()} BAISCOPES* 〕━━━╮\n┃ 🤖 *Bot:* ${brand()}\n${ownerLine()}┃ 🔎 *Search:* ${clipText(input, 40)}\n┃ 📦 *Results:* ${results.length}\n╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n${lines}\n\n${MOVIE_HINT}\n\n${footer}`;
    await sendMovieCard(ctx, results[0]?.image, caption, 'Select a movie',
      results.map((r, i) => ({ id: String(i + 1), title: `${i + 1}. ${clipText(bsTitle(r.title), 20)}`, description: meta(r) || 'Movie' })));
  } catch (error) {
    console.error('Baiscopes search failed:', error?.stack || error);
    return panel(ctx, `❌ *BAISCOPES SEARCH FAILED*\n\n${friendlyError(error, 'Could not reach Baiscopes.')}\n\n${footer}`);
  }
}

async function showBaiscopesDetails(ctx, state, n) {
  const item = state.results[n - 1];
  if (!item) return say(ctx, `❌ Reply with a number from *1* to *${state.results.length}*.`);
  clearState(ctx.key);
  try {
    await say(ctx, `📥 *Loading:* ${bsTitle(item.title)}`);
    const d = await bsDetails(item.url);
    const title = bsTitle(d.title || item.title);
    if (!d.links.length) return panel(ctx, `❌ No download links found for *${title}*.\n\n${footer}`);
    const poster = d.poster || item.image;
    const info = [
      d.year && `📅 *Year:* ${d.year}`, d.runtime && `⏱️ *Runtime:* ${d.runtime}`, d.rating && `⭐ *IMDb:* ${d.rating}`,
      d.genres.length && `🎭 *Genre:* ${d.genres.join(', ')}`, d.director && `🎬 *Director:* ${d.director}`, d.cast.length && `👥 *Cast:* ${d.cast.join(', ')}`
    ].filter(Boolean).join('\n');
    const synopsis = clipText(d.synopsis, 350);
    const lLines = d.links.map((l, i) => `${i + 1} ➜ 📥 *${l.label}*${l.size ? ` • ${l.size}` : ''}${l.kind === 'telegram' ? ' (link only)' : ''}${l.tooBig ? ' ⚠️ too big for WhatsApp' : ''}`).join('\n');
    setState(ctx.key, { kind: 'movie', step: 'bs-pick', title, links: d.links });
    const caption = `╭━━━〔 🎬 *${title}* 〕━━━╮\n┃ 🤖 *Bot:* ${brand()}\n╰━━━━━━━━━━━━━━━━━━━━━━╯\n${info ? `\n${info}\n` : ''}${synopsis ? `\n📝 ${synopsis}\n` : ''}\n📥 *SELECT DOWNLOAD*\n${lLines}\n\n${MOVIE_HINT}\n\n${footer}`;
    return await sendMovieCard(ctx, poster, caption, 'Select download',
      d.links.map((l, i) => ({ id: String(i + 1), title: `${i + 1}. ${l.label}`, description: l.size ? `${l.size}${l.tooBig ? ' (too big)' : ''}` : (l.kind === 'telegram' ? 'Link' : 'MP4') })));
  } catch (error) {
    console.error('Baiscopes details failed:', error?.stack || error);
    return panel(ctx, `❌ *BAISCOPES ERROR*\n\n${friendlyError(error, 'Could not load the movie details.')}\n\n${footer}`);
  }
}

// The chosen server first, then the other servers. If the file cannot be sent, the direct link is given.
async function sendBaiscopesFile(ctx, state) {
  let lastError, lastDirect;
  const order = [state.link, ...state.links.filter((l) => l !== state.link && l.kind === 'download' && !l.tooBig)];
  const tried = order.slice(0, 3);
  await say(ctx, `⏳ *${brand()}* is getting *${state.title}*.\nIt tries the servers one by one until one works...`);
  for (let i = 0; i < tried.length; i++) {
    const link = tried[i];
    try {
      const direct = await bsDirect(link.url);
      lastDirect = direct;
      if (link.kind === 'telegram') return panel(ctx, `⚠️ This Baiscopes source only provides a Telegram link, not a direct video stream. Please select a direct-download server to receive the movie file.\n\n${footer}`);
      const ext = (String(direct.fileName).match(/\.(mp4|mkv|avi|webm)$/i)?.[1] || 'mp4').toLowerCase();
      const fileName = `${`${state.title} Baiscopes`.replace(/[\\/:*?"<>|\x00-\x1F]/g, '').replace(/\s+/g, ' ').trim()}.${ext}`;
      const caption = `🎬 *${state.title}*${link.size ? `\n📦 ${link.size}` : ''}\n🤖 ${brand()}\n\n${footer}`;
      let counter;
      try {
        await heavy(() => sendMovieStreamToWhatsApp(ctx, direct.url, BS_REFERER, fileName, caption));
        return;
      } catch (e) {
        e.streamed = counter?.bytes || 0;
        lastError = e;
        console.error(`Baiscopes ${link.label} failed after ${e.streamed} bytes:`, e?.stack || e?.message || e);
        if (e.streamed > 5 * 1024 * 1024) break; // large stream already started; don't restart or send a link
        if (tried[i + 1]) await say(ctx, '⚠️ That server did not work. Trying the next one...').catch(() => {});
      }
    } catch (e) {
      lastError = e;
      console.error('Baiscopes resolve failed:', e?.stack || e?.message || e);
      if (tried[i + 1]) await say(ctx, '⚠️ That server did not work. Trying the next one...').catch(() => {});
    }
  }
  return panel(ctx, `❌ *BAISCOPES FILE SEND FAILED*\n\n${lastError ? clipText(String(lastError.message || lastError), 180) : 'Could not stream the movie into WhatsApp.'}\n\nNo download link was sent because you requested the movie file.\n\n${footer}`);
}

async function sendBaiscopesLink(ctx, state, direct, error) {
  const why = error ? `\n⚠️ Could not send the file here (${clipText(String(error?.message || error), 80)}).` : '';
  return say(ctx, `🎬 *${state.title}*${why}\n\n📥 *Download link:*\n${direct.url}\n\nOpen it in your browser / download manager.\n\n${footer}`);
}

/* ───────────────────────── .logo <text> | <style> : AI logo maker (Supun API) ───────────────────────── */

async function runLogo(ctx, input) {
  const { sock, jid, message } = ctx;
  const parsed = parseLogoInput(input);
  if (!parsed.text) return askForInput(ctx, 'logo');
  if (parsed.text.length > 60) return panel(ctx, `❌ Logo text is too long (max 60 characters).\n\n${footer}`);
  try {
    await say(ctx, `🎨 *Making your logo...*  (${clipText(parsed.text, 40)})`);
    const logos = await heavy(() => makeLogos(parsed, 3));
    for (let i = 0; i < logos.length; i++) {
      const caption = `🎨 *LOGO ${i + 1}/${logos.length}*\n\n📝 *Text:* ${parsed.text}\n🎭 *Style:* ${parsed.keywords}\n🖌️ *Design:* ${logos[i].name}\n\n${footer}`;
      try { await sock.sendMessage(jid, { image: { url: logos[i].image }, caption }, { quoted: message }); }
      catch (e) { console.error('[logo] send failed:', e?.message || e); if (i === 0 && logos.length === 1) throw e; }
    }
  } catch (error) {
    console.error('[logo] failed:', error?.message || error);
    return panel(ctx, `❌ *LOGO FAILED*\n\n${friendlyError(error, 'Could not make the logo.')}\n\n${footer}`);
  }
}

/* ───────────────────────── .nic <number> : birthday, age and gender from a Sri Lankan NIC ───────────────────────── */

async function runNic(ctx, input) {
  if (!input) return askForInput(ctx, 'nic');
  const r = parseNic(input);
  if (!r.ok) return panel(ctx, `❌ *NIC CHECK*\n\n${r.error}\n\nExample: *.nic 861234567V* or *.nic 198612300123*\n\n${footer}`);
  const a = r.age;
  const lines = [
    `🆔 *NIC:* ${r.nic}`, `📄 *Type:* ${r.type}`, '',
    `🎂 *Birthday:* ${r.birthday}`, `📅 *Day:* ${r.weekday}`,
    `⏳ *Age:* ${a.years} years, ${a.months} months, ${a.days} days`,
    r.gender === 'Male' ? '👨 *Gender:* Male' : '👩 *Gender:* Female',
    r.daysToBirthday === 0 ? '🎉 *Today is the birthday!*' : `🎈 *Next birthday in:* ${r.daysToBirthday} days`,
    ...(r.voter ? [`🗳️ *Voter flag:* ${r.voter}`] : [])
  ].join('\n');
  return panel(ctx, `╭━━━〔 🆔 *NIC DETAILS* 〕━━━╮\n╰━━━━━━━━━━━━━━━━━━━━━━╯\n\n${lines}\n\n${footer}`);
}

/* ───────────────────────── .getdp <number> : the WhatsApp profile photo of a number ───────────────────────── */

async function runGetDp(ctx, input) {
  const { sock, jid, message } = ctx;
  // number from the text, else the first @mention, else the person whose message was replied to
  let digits = String(input || '').replace(/\D/g, '');
  if (!digits) {
    const info = getContextInfo(message);
    const target = info?.mentionedJid?.[0] || info?.participant || '';
    digits = jidNum(target).replace(/\D/g, '');
  }
  if (!digits) return askForInput(ctx, 'getdp');
  if (/^0\d{9}$/.test(digits)) digits = `94${digits.slice(1)}`;   // 0771234567 -> 94771234567 (Sri Lanka)
  if (!/^\d{8,15}$/.test(digits)) return panel(ctx, `❌ That does not look like a phone number.\nExample: *.getdp 94771234567* (country code first, no + or spaces)\n\n${footer}`);
  let target = `${digits}@s.whatsapp.net`;
  try {
    const found = await sock.onWhatsApp(target);
    const hit = Array.isArray(found) ? found[0] : null;
    if (hit && hit.exists === false) return panel(ctx, `❌ *+${digits}* is not on WhatsApp.\n\n${footer}`);
    if (hit?.jid) target = hit.jid;
  } catch (e) { console.warn('[getdp] onWhatsApp check failed:', e?.message || e); }
  let url;
  try { url = await sock.profilePictureUrl(target, 'image'); }
  catch (e) { console.warn('[getdp] no photo:', e?.message || e); }
  if (!url) return panel(ctx, `🖼️ *GET DP*\n\n📱 +${digits}\n\n❌ No profile photo to show.\nThe number has no photo, or its privacy setting hides it from you.\n\n${footer}`);
  try {
    return await sock.sendMessage(jid, { image: { url }, caption: `🖼️ *PROFILE PHOTO*\n\n📱 +${digits}\n\n${footer}` }, { quoted: message });
  } catch (e) {
    console.error('[getdp] send failed:', e?.message || e);
    return panel(ctx, `❌ Could not send the photo. Try again.\n\n${footer}`);
  }
}

/* ───────────────────────── .setpp : bot number's profile photo, FULL picture (no crop) ───────────────────────── */
// Baileys' own updateProfilePicture() forces every photo into a square (crop). So the photo is sent to WhatsApp directly with its REAL shape,
// only scaled down (screenshots, tall and wide photos stay whole). Several safe attempts are made (different size / request style) and the exact
// WhatsApp error is shown + logged if all of them fail.
// Last resort (only when WhatsApp refuses every real-shape upload): the whole photo on a plain square of its own edge colour (no blur). SETPP_FALLBACK=0 turns that off.
const errText = (e) => `${e?.message || e}${e?.output?.statusCode ? ` [${e.output.statusCode}]` : ''}${e?.data?.attrs?.code ? ` [code ${e.data.attrs.code}]` : ''}`;

async function sendRawProfilePicture(sock, buffer, to) {
  // same request Baileys sends, but WITHOUT its square resize. No "target" attribute = our own (bot number's) profile.
  return sock.query({
    tag: 'iq',
    attrs: { to, type: 'set', xmlns: 'w:profile:picture' },
    content: [{ tag: 'picture', attrs: { type: 'image' }, content: buffer }]
  });
}

async function runSetPp(ctx) {
  const { sock, message } = ctx;
  const media = getMediaMessage(message);
  const isImage = media && (media.type === 'image' || (media.type === 'document' && /^image\//i.test(String(media.content?.mimetype || ''))));   // a photo sent "as file" (original quality) works too
  if (!isImage) {
    return panel(ctx, `🖼️ *SET FULL PROFILE PHOTO*\n\nSend a *photo* with the caption *.setpp*\nor reply to a photo with *.setpp*\n\nThe whole photo (phone screenshot size, tall or wide) is set as the bot number's profile photo - no crop, no blur background.\n\n${footer}`);
  }
  let src;
  try {
    src = (await downloadWhatsAppMedia(sock, message)).file;
    const sharp = (await import('sharp')).default;
    sharp.cache(false); sharp.concurrency(1);   // low RAM / CPU
    const base = sharp(src, { failOn: 'none' }).rotate();   // respect the phone's orientation
    const meta = await base.clone().metadata();
    const me = sock?.user?.id ? `${jidNum(sock.user.id)}@s.whatsapp.net` : selfJid();
    if (!me) throw new Error('Could not find the bot number.');
    const jpeg = (size, q = 88) => base.clone().resize(size, size, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: q, mozjpeg: false }).toBuffer();

    let out = null, how = '', lastErr = null;
    // real shape, longest side 720 px first (the size WhatsApp itself uses), then smaller; request addressed to s.whatsapp.net, then to our own JID
    outer: for (const size of [720, 480]) {
      const buf = await jpeg(size);
      for (const to of ['@s.whatsapp.net', me]) {
        try {
          await sendRawProfilePicture(sock, buf, to);
          out = buf; how = 'full'; break outer;
        } catch (e) { lastErr = e; console.warn(`[setpp] full-shape upload refused (long side ${size}px, to=${to === me ? 'own jid' : 's.whatsapp.net'}):`, errText(e)); }
      }
    }
    if (!out && process.env.SETPP_FALLBACK !== '0') {
      // whole photo, plain background in the photo's own edge colour (no blur), through the normal Baileys call
      try {
        const SIZE = 720;
        const px = await base.clone().resize(1, 1).raw().toBuffer();
        const front = await base.clone().resize(SIZE, SIZE, { fit: 'inside', withoutEnlargement: false }).toBuffer();
        const sq = await sharp({ create: { width: SIZE, height: SIZE, channels: 3, background: { r: px[0], g: px[1], b: px[2] } } }).composite([{ input: front, gravity: 'centre' }]).jpeg({ quality: 90 }).toBuffer();
        await sock.updateProfilePicture(me, sq, { width: SIZE, height: SIZE });
        out = sq; how = 'square';
      } catch (e) { lastErr = e; console.error('[setpp] square fallback failed too:', errText(e)); }
    }
    if (!out) throw new Error(`WhatsApp refused the photo: ${errText(lastErr)}`);
    const note = how === 'full'
      ? `The full photo (original shape ${meta.width}x${meta.height}, no crop) is now on the bot number's profile.`
      : `WhatsApp refused the full-shape upload, so the whole photo was set on a plain square instead (no crop).`;
    await sock.sendMessage(ctx.jid, { image: out, caption: `✅ *PROFILE PHOTO UPDATED*\n\n${note}\n\n${footer}` }, { quoted: message });
  } catch (error) {
    console.error('[setpp] failed:', error?.stack || error?.message || error);
    return panel(ctx, `❌ *SET PP FAILED*\n\n${String(error?.message || 'Could not change the profile photo.').slice(0, 300)}\n\n${footer}`);
  } finally { cleanupMedia(src); }
}

/* ───────────────────────── .ig / .streamable ───────────────────────── */
const MEDIA_MAX = 200 * 1024 * 1024;
async function startMediaLink(ctx, source, input) {
  if (!input) return askForInput(ctx, source);
  const url = findMediaLink(source, input);
  const label = source === 'ig' ? 'INSTAGRAM' : 'STREAMABLE';
  if (!url) return panel(ctx, `❌ Send a valid *${label}* link.\n\n${footer}`);
  try {
    await say(ctx, '🔎 *Searching...*');
    const info = source === 'ig' ? await igDetails(url) : await streamableInfo(url);
    const title = String(info.title || `${label} video`).slice(0, 150);
    setState(ctx.key, { kind: 'medialink', source, url, title });
    const caption = `${label === 'INSTAGRAM' ? '📸' : '📺'} *${label} DOWNLOADER*\n\n📌 ${title}\n\n${bullet(1, '🎬 VIDEO')}\n${bullet(2, '📄 DOCUMENT')}\n${bullet(3, '🎧 AUDIO')}\n${bullet(4, '🎙️ VOICE')}\n\n⚠️ Choosing a number confirms that this is your own content or you have permission to download it.\n\n${footer}`;
    const rows = ['🎬 Video file', '📄 Document file', '🎧 Audio file', '🎙️ Voice file'].map((t, i) => ({ id: String(i + 1), title: t }));
    await sendInfoCard(ctx, { thumbnail: info.thumbnail }, caption, { heading: 'I have permission', rows });
  } catch (e) { return panel(ctx, `❌ *${label} FAILED*\n\n${e?.message || e}\n\n${footer}`); }
}

async function handleMediaChoice(ctx, state, n) {
  const { sock, jid, message } = ctx;
  if (!(n >= 1 && n <= 4)) return say(ctx, '❌ Reply with a number from *1* to *4*.');
  clearState(ctx.key);
  try {
    await say(ctx, `⏳ *${brand()}* is downloading: ${state.title}`);
    await heavy(async () => {
      const link = await mediaDownload(state.source, state.url);
      const got = await downloadToFile(link.url, { maxBytes: MEDIA_MAX, timeoutMs: 5 * 60 * 1000 });
      let extra;
      try {
        const name = safeName(state.title);
        const caption = `📌 *${state.title}*\n\n${footer}`;
        if (link.isImage) await sock.sendMessage(jid, { image: { url: got.file }, caption }, { quoted: message });
        else if (n === 1 && got.size <= 60 * 1024 * 1024) await sock.sendMessage(jid, { video: { url: got.file }, mimetype: 'video/mp4', caption }, { quoted: message });
        else if (n === 1 || n === 2) await sock.sendMessage(jid, { document: { url: got.file }, mimetype: 'video/mp4', fileName: `${name}.mp4`, caption }, { quoted: message });
        else {
          extra = n === 3 ? await convertMedia(got.file, 'mp3') : await convertToVoice(got.file);
          await sock.sendMessage(jid, { audio: { url: extra }, mimetype: n === 3 ? 'audio/mpeg' : 'audio/ogg; codecs=opus', ptt: n === 4 }, { quoted: message });
        }
      } finally { cleanupMedia(got.file); if (extra) cleanupMedia(extra); }
    });
  } catch (e) {
    console.error('Media link download failed:', e?.message || e);
    await say(ctx, `❌ *Download failed*\n\n${e?.message || e}`);
  }
}

/* ───────────────────────── .nano / .aiimg / .coder ───────────────────────── */
async function runAiTool(ctx, action, input) {
  const { sock, jid, message } = ctx;
  let text = String(input || '').trim();
  if (!text) { const q = getQuotedMessage(message)?.message; text = String(q?.conversation || q?.extendedTextMessage?.text || '').trim(); }   // reply to a text works too
  if (!text) return askForInput(ctx, action);
  try {
    if (action === 'coder') {
      await say(ctx, '💻 *Writing code...*');
      return say(ctx, `💻 *AI CODER*\n\n${await coderAnswer(text)}\n\n${footer}`);
    }
    await say(ctx, '🎨 *Creating your image...*');
    const image = await heavy(() => aiImage(action, text));
    await sock.sendMessage(jid, { image, caption: `🎨 *${text.length > 200 ? `${text.slice(0, 200)}...` : text}*\n\n${footer}` }, { quoted: message });
  } catch (e) {
    console.error(`${action} failed:`, e?.message || e);
    return panel(ctx, `❌ *${action.toUpperCase()} FAILED*\n\n${e?.message || 'Try again.'}\n\n${footer}`);
  }
}

/* ───────────────────────── .cc / .webcheck ───────────────────────── */
async function runCurrency(ctx, input) {
  if (!input) return askForInput(ctx, 'cc');
  const q = parseCurrency(input);
  if (!q) return panel(ctx, `❌ Use: *.cc 100 USD LKR*\n\n${footer}`);
  try {
    const r = await convertCurrency(q);
    const num = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 4 });
    return panel(ctx, `💱 *CURRENCY*\n\n💵 ${num(q.amount)} ${q.from}\n✅ *${num(r.converted)} ${q.to}*\n\n📈 1 ${q.from} = ${num(r.rate)} ${q.to}\n🕒 ${r.updatedAt || 'N/A'}\n\n${footer}`);
  } catch (e) { return panel(ctx, `❌ *CURRENCY FAILED*\n\n${e?.message || e}\n\n${footer}`); }
}

async function runWiki(ctx, input) {
  if (!input) return askForInput(ctx, 'wikipedia');
  try {
    const r = await wikiSearch(input);
    if (!r.results.length) return panel(ctx, `❌ Nothing found on Wikipedia for *${r.query}*.\n\n${footer}`);
    const list = r.results.map((x, i) => `*${i + 1}. ${x.title}*\n${String(x.snippet || '').trim()}...\n🔗 ${encodeURI(decodeURI(String(x.url || '')))}`).join('\n\n');
    return say(ctx, `📚 *WIKIPEDIA: ${r.query}* (${r.lang})\n\n${list}\n\n${footer}`);
  } catch (e) { return panel(ctx, `❌ *WIKIPEDIA FAILED*\n\n${e?.message || e}\n\n${footer}`); }
}

async function runWebCheck(ctx, input) {
  if (!input) return askForInput(ctx, 'webcheck');
  try {
    await say(ctx, '🔎 *Checking website...*');
    const r = await webCheck(input);
    const checks = (r.checks || []).map((c) => `${c.ok ? '✅' : '❌'} ${c.name}`).join('\n');
    return say(ctx, `🩺 *WEB CHECK*\n\n🌐 ${r.url}\n📡 Status: ${r.status}\n⚡ Response: ${r.responseMs} ms\n🖥️ Server: ${r.server || 'Hidden'}\n🏷️ Title: ${r.title || 'N/A'}\n📊 *Score: ${r.score ?? 'N/A'}/100*\n\n${checks}\n\n${footer}`);
  } catch (e) { return panel(ctx, `❌ *WEB CHECK FAILED*\n\n${e?.message || e}\n\n${footer}`); }
}

/* ───────────────────────── .wallpaper / .wallpaper2 (10 per page, Next button) ───────────────────────── */
const WALL_PAGE = 10;
async function showWallpapers(ctx, state) {
  const { sock, jid, message } = ctx;
  const list = state.results.slice(state.offset, state.offset + WALL_PAGE);
  setState(ctx.key, state);
  const lines = list.map((x, i) => bullet(i + 1, `${x.resolution || 'Wallpaper'}  ❤ ${x.favorites ?? 0}`)).join('\n');
  const caption = `🌄 *${state.source.toUpperCase()}: ${state.query}*\n\n${lines}\n${bullet(11, '⏭️ NEXT 10')}\n\n🔢 Reply with a number\n\n${footer}`;
  try { await sock.sendMessage(jid, { image: await wallpaperGrid(list), caption }, { quoted: message }); }
  catch (e) { console.error('Wallpaper preview failed:', e?.message || e); await say(ctx, caption); }
  const rows = list.map((x, i) => ({ id: String(i + 1), title: `${i + 1}) ${x.resolution || 'Wallpaper'}` }));
  rows.push({ id: '11', title: '⏭️ Next' });
  await sendChoices(sock, jid, message, 'Choose wallpaper', rows);
}

async function startWallpaper(ctx, source, input) {
  if (!input) return askForInput(ctx, source);
  try {
    await say(ctx, '🔎 *Searching wallpapers...*');
    const results = await searchWallpapers(source, input);
    if (!results.length) return panel(ctx, `❌ No wallpapers found for *${input}*.\n\n${footer}`);
    await heavy(() => showWallpapers(ctx, { kind: 'wall', source, query: input, results, offset: 0, page: 1 }));
  } catch (e) { return panel(ctx, `❌ *WALLPAPER SEARCH FAILED*\n\n${e?.message || e}\n\n${footer}`); }
}

async function handleWallpaperChoice(ctx, state, n) {
  const { sock, jid, message } = ctx;
  if (n === 11) {
    let { results, page } = state;
    const offset = state.offset + WALL_PAGE;
    if (offset >= results.length) {   // fetched list used up -> ask the API for the next page, keep only new ones
      let more = [];
      try {
        const seen = new Set(results.map((x) => x.image));
        more = (await searchWallpapers(state.source, state.query, page + 1)).filter((x) => !seen.has(x.image));
      } catch (e) { console.error('Wallpaper next page failed:', e?.message || e); }
      if (!more.length) { setState(ctx.key, state); return say(ctx, '❎ No more wallpapers for this search.'); }
      results = [...results, ...more]; page += 1;
    }
    return heavy(() => showWallpapers(ctx, { ...state, results, page, offset }));
  }
  const item = state.results[state.offset + n - 1];
  if (!item || n < 1 || n > WALL_PAGE) return say(ctx, '❌ Reply with *1 - 10*, or *11* for the next page.');
  setState(ctx.key, state);   // the list stays open so more can be picked
  try {
    await heavy(async () => {
      const got = await downloadToFile(item.image);
      try {
        const ext = /png/i.test(got.mime) ? 'png' : 'jpg';
        const caption = `🌄 *${state.query}* (${item.resolution || 'HD'})\n\n${footer}`;
        if (got.size > 5 * 1024 * 1024) await sock.sendMessage(jid, { document: { url: got.file }, mimetype: `image/${ext === 'png' ? 'png' : 'jpeg'}`, fileName: `wallpaper-${item.id || n}.${ext}`, caption }, { quoted: message });
        else await sock.sendMessage(jid, { image: { url: got.file }, caption }, { quoted: message });
      } finally { cleanupMedia(got.file); }
    });
  } catch (e) { await say(ctx, `❌ *Download failed*\n\n${e?.message || e}`); }
}

/* ───────────────────────── .gpt / .ttspech / .qr / .tinyurl (Pasiya OFC API) ───────────────────────── */
async function runApiTool(ctx, action, input) {
  const { sock, jid, message } = ctx;
  let text = String(input || '').trim();
  if (!text) { const q = getQuotedMessage(message)?.message; text = String(q?.conversation || q?.extendedTextMessage?.text || '').trim(); }   // reply to a text works too
  if (!text) return askForInput(ctx, action);
  let file;
  try {
    if (action === 'gpt') {
      const answer = await heavy(() => gptAnswer(text));
      return say(ctx, `🧠 *GPT*\n\n${answer}\n\n${footer}`);   // plain text: no bot logo for GPT
    }
    if (action === 'tinyurl') {
      if (!/^https?:\/\//i.test(text)) return panel(ctx, `❌ Send a full link that starts with *http://* or *https://*\n\n${footer}`);
      const short = await shortenUrl(text);
      return panel(ctx, `🔗 *TINYURL*\n\n📎 ${text}\n\n✅ ${short}\n\n${footer}`);
    }
    if (action === 'qr') {
      const image = await makeQr(text, 500);
      await sock.sendMessage(jid, { image: { url: image }, caption: `🔳 *QR CODE*\n\n${text.length > 200 ? `${text.slice(0, 200)}...` : text}\n\n${footer}` }, { quoted: message });
      return;
    }
    if (action === 'ttspech') {
      let lang = 'si';
      const m = text.match(/^([a-z]{2})\s+([\s\S]+)$/i);
      if (m && ['si', 'en', 'ta', 'hi', 'ja', 'ko', 'ar', 'fr', 'de', 'es'].includes(m[1].toLowerCase())) { lang = m[1].toLowerCase(); text = m[2].trim(); }
      if (text.length > 600) return panel(ctx, `❌ Text is too long (max 600 characters).\n\n${footer}`);
      file = await heavy(() => ttsFile(text, lang));
      let voice;
      try { voice = await convertToVoice(file); await sock.sendMessage(jid, { audio: { url: voice }, mimetype: 'audio/ogg; codecs=opus', ptt: true }, { quoted: message }); }
      catch (e) {
        console.warn('[ttspech] voice note failed, sending mp3:', e?.message || e);
        await sock.sendMessage(jid, { audio: { url: file }, mimetype: 'audio/mpeg', ptt: false }, { quoted: message });
      } finally { if (voice) cleanup(voice); }
    }
  } catch (error) {
    console.error(`[${action}] failed:`, error?.message || error);
    if (action === 'gpt') return say(ctx, `❌ *GPT FAILED*\n\n${error?.message || 'Something went wrong. Try again.'}\n\n${footer}`);
    return panel(ctx, `❌ *${action.toUpperCase()} FAILED*\n\n${error?.message || 'Something went wrong. Try again.'}\n\n${footer}`);
  } finally { rmFile(file); }
}

/* ───────────────────────── actions ───────────────────────── */

// .jid  -> bot jid / .jid <number> -> user jid / .jid <channel link> -> channel jid / .jid <group invite link> -> group jid
function botJids(sock) {
  const pn = sock?.user?.id ? `${jidNum(sock.user.id)}@s.whatsapp.net` : (selfJid() || '');
  const lid = sock?.user?.lid ? `${jidNum(sock.user.lid)}@lid` : '';
  return { pn, lid };
}
async function runJid(ctx, input) {
  const { sock, jid, message } = ctx;
  const raw = String(input || '').trim();
  const show = async (title, lines, copy) => {
    await panel(ctx, `🆔 *${title}*\n\n${lines.join('\n')}\n\n${footer}`);
    if (copy) await say(ctx, copy);   // the bare jid in its own message: long-press ➜ copy
  };
  try {
    if (!raw) {
      const q = getQuotedMessage(message);
      if (q?.participant) return await show('JID', [`👤 Replied user: ${q.participant}`], q.participant);
      const b = botJids(sock);
      const lines = [`🤖 Bot: ${b.pn || 'unknown'}`];
      if (b.lid) lines.push(`🔸 Bot LID: ${b.lid}`);
      if (![jidNum(b.pn), jidNum(b.lid)].includes(jidNum(jid))) lines.push(`💬 This chat: ${jid}`);
      lines.push('', 'ℹ️ *.jid 947XXXXXXXX* ➜ number jid', 'ℹ️ *.jid <channel link>* ➜ channel jid');
      return await show('JID', lines, b.pn);
    }
    if (/whatsapp\.com\/channel\//i.test(raw)) {
      const link = raw.match(/https?:\/\/\S+|whatsapp\.com\/channel\/\S+/i)?.[0] || raw;
      const { code } = parseChannelLink(/^https?:/i.test(link) ? link : `https://${link}`);
      const ch = await resolveChannel(sock, code);
      return await show('CHANNEL JID', [`📡 ${ch.name}`, `🆔 ${ch.jid}`], ch.jid);
    }
    const inv = raw.match(/chat\.whatsapp\.com\/([A-Za-z0-9]+)/i);
    if (inv) {
      const g = await sock.groupGetInviteInfo(inv[1]);
      return await show('GROUP JID', [`👥 ${g.subject || 'group'}`, `🆔 ${g.id}`], g.id);
    }
    const typed = raw.match(/^\+?([\w.:-]+@(?:s\.whatsapp\.net|g\.us|newsletter|lid))$/i);
    if (typed) return await show('JID', [`🆔 ${typed[1]}`], typed[1]);
    if (/^\+?[\d\s()-]{7,20}$/.test(raw)) {
      let num = raw.replace(/\D/g, '');
      if (num.startsWith('0') && num.length === 10) num = `94${num.slice(1)}`;       // 0771234567 -> 94771234567 (Sri Lanka)
      else if (num.length === 9 && num.startsWith('7')) num = `94${num}`;           // 771234567  -> 94771234567
      if (num.length < 7 || num.length > 15) throw new Error('That does not look like a phone number. Use the country code, e.g. 947XXXXXXXX.');
      let found = null;
      try { found = (await sock.onWhatsApp(num))?.[0] || null; if (found?.lid && found?.jid) learnPair(found.lid, found.jid); } catch {}
      const out = found?.jid || `${num}@s.whatsapp.net`;
      const status = found ? (found.exists ? '✅ Registered on WhatsApp' : '⚠️ This number is not on WhatsApp') : '❔ Could not check if it is on WhatsApp';
      return await show('NUMBER JID', [`📱 +${num}`, `🆔 ${out}`, status], out);
    }
    return await panel(ctx, `❌ *JID*\n\nSend a *phone number*, a *channel link* or a *group invite link*.\nExample: *.jid 94771234567*\n\n${footer}`);
  } catch (e) {
    return panel(ctx, `❌ *JID FAILED*\n\n${String(e?.message || e).slice(0, 300)}\n\n${footer}`);
  }
}

const TOGGLES = { autoreact: 'autoReact', autotyping: 'autoTyping', statusseen: 'statusSeen', statusreact: 'statusReact', fakequote: 'fakeQuote' };
const MODES = new Set(['public', 'private', 'grouponly']);

async function runAction(ctx, action, input = '', opts = {}) {
  const { sock, jid, message, owner } = ctx;
  const settings = getSettings();
  input = String(input || '').trim();

  /* menus */
  if (action === 'ytrights') return handleDownloadChoice(ctx, { ...opts.downloadState, rightsConfirmed: true }, opts.choice);
  if (action === 'thumbnail') {
    if (!input) return askForInput(ctx, 'thumbnail');
    try { const t = await ytThumbnail(input); return sock.sendMessage(jid, { image: { url: t.url }, caption: `🖼️ *YOUTUBE THUMBNAIL*\n${t.name}\n\n${footer}` }, { quoted: message }); } catch(e) { return panel(ctx, `❌ *THUMBNAIL FAILED*\n\n${e.message}\n\n${footer}`); }
  }
  if (action === 'csong') {
    // MEDIA mode: an audio / video / audio-document sent with the caption ".csong", or replied to with ".csong"
    const media = getMediaMessage(message);
    const mediaOk = media && (media.type === 'audio' || media.type === 'video' ||
      (media.type === 'document' && (/^(audio|video)\//i.test(media.content?.mimetype || '') || /\.(mp3|m4a|aac|ogg|opus|wav|flac|mp4|mkv|webm)$/i.test(media.content?.fileName || ''))));
    if (mediaOk) {
      let parsed;
      try { parsed = parseChannelInput(input); } catch (e) { return panel(ctx, `❌ *CHANNEL SONG FAILED*\n\n${e.message}\n\n${footer}`); }
      const channel = parsed.channel || (settings.csongChannel ? { jid: settings.csongChannel, name: settings.csongChannelName } : null);
      if (!channel) return panel(ctx, `📌 *No channel chosen.*\n\nUse one of these:\n• *.csong <channel link>* (caption / reply)\n• Set a default channel once: *.csongch <channel link>*\n\n${footer}`);
      let dl;
      try {
        await say(ctx, `🎵 *CHANNEL SONG*\n\nReading your ${media.type === 'video' ? 'video' : 'audio'} and posting it to the channel...`);
        dl = await downloadWhatsAppMedia(sock, message, 100 * 1024 * 1024);
        const result = await heavy(() => postMediaToChannel(sock, {
          channel, file: dl.file, title: parsed.query, fileName: media.content?.fileName, seconds: media.content?.seconds,
          customText: settings.csongCaption || '', footer, fallbackImage: getBotImage()
        }));
        return panel(ctx, `✅ *SONG POSTED TO CHANNEL*\n\n📡 ${result.channelName}\n🎵 ${result.title}\n🎤 ${result.artist}\n⏱️ ${result.duration}\n\n${footer}`);
      } catch (e) {
        console.error('[csong] media post failed:', e?.stack || e);
        return panel(ctx, `❌ *CHANNEL SONG FAILED*\n\n${String(e?.message || 'Could not post the song.').slice(0, 350)}\n\nCheck that the bot is an admin of the channel.\n\n${footer}`);
      } finally { if (dl?.file) cleanupWa(dl.file); }
    }
    if (!input) return askForInput(ctx, 'csong');
    let parsed;
    try { parsed = parseChannelInput(input); }
    catch (e) { return panel(ctx, `❌ *CHANNEL SONG FAILED*\n\n${e.message}\n\n${footer}`); }
    if (!parsed.query) {
      return panel(ctx, `Use: *.csong <song name>*\nOr: *.csong <channel link> <song name>*\n\nSet your default channel once with *.csongch <channel link>*. A channel link in this command overrides the saved default for this request.\n\n${footer}`);
    }
    const channel = parsed.channel || (settings.csongChannel ? { jid: settings.csongChannel, name: settings.csongChannelName || settings.csongChannel } : null);
    if (!channel) {
      return panel(ctx, `📌 *NO DEFAULT CHANNEL SAVED*\n\nUse *.csongch <channel link>* to save your channel first.\nOr send: *.csong <channel link> <song name>*\n\n${footer}`);
    }
    try {
      await say(ctx, `🔎 *CHANNEL SONG*\n\nFinding *${parsed.query}* on YouTube and preparing the channel post...`);
      const result = await postSongToChannel(sock, {
        channel,
        query: parsed.query,
        customText: settings.csongCaption || '',
        footer,
        fallbackImage: getBotImage()
      });
      return panel(ctx, `✅ *SONG POSTED TO CHANNEL*\n\n📡 ${result.channelName}\n🎵 ${result.title}\n🎤 ${result.artist}\n⏱️ ${result.duration}\n\n${footer}`);
    } catch (e) {
      console.error('[csong] channel song failed:', e?.stack || e);
      return panel(ctx, `❌ *CHANNEL SONG FAILED*\n\n${String(e?.message || 'Could not post the song.').slice(0, 350)}\n\nCheck that the bot is an admin of the channel and that YouTube is allowing downloads from this server.\n\n${footer}`);
    }
  }
  if (action === 'csongch') {
    if (!input) {
      if (settings.csongChannel) return panel(ctx, `📌 *CSONG DEFAULT CHANNEL*\n\n📡 ${settings.csongChannelName || 'channel'}\n🆔 ${settings.csongChannel}\n\nChange: *.csongch <channel link>* (or *.csongset*)\nRemove: *.csongch clear*\n\n${footer}`);
      return askForInput(ctx, 'csongch');
    }
    if (/^(clear|reset|off)$/i.test(input)) {
      updateSettings({ csongChannel: '', csongChannelName: '' });
      return panel(ctx, `✅ *CSONG DEFAULT CHANNEL REMOVED*\n\n${footer}`);
    }
    try {
      const rawJid = input.match(/\b(\d{8,}@newsletter)\b/i)?.[1];
      let ch;
      if (rawJid) ch = { jid: rawJid, name: rawJid };
      else { const { code } = parseChannelLink(input); ch = await resolveChannel(sock, code); }
      updateSettings({ csongChannel: ch.jid, csongChannelName: ch.name });
      return panel(ctx, `✅ *CSONG DEFAULT CHANNEL SAVED*\n\n📡 ${ch.name}\n🆔 ${ch.jid}\n\nNow send (or reply to) an audio with *.csong* and it is posted here.\nThe bot must be an admin of the channel.\n\n${footer}`);
    } catch (e) { return panel(ctx, `❌ *CSONG CHANNEL FAILED*\n\n${e.message}\n\n${footer}`); }
  }
  if (action === 'jid') return runJid(ctx, input);
  if (action === 'csongcap') {
    if (!input) return askForInput(ctx, 'csongcap');
    const value = /^(clear|reset|off)$/i.test(input) ? '' : input.slice(0, 1000);
    updateSettings({ csongCaption: value });
    return panel(ctx, value
      ? `✅ *CHANNEL SONG CAPTION SAVED*\n\n${value}\n\nThis text will be added under the song title, artist and duration.\n\n${footer}`
      : `✅ *CHANNEL SONG EXTRA CAPTION CLEARED*\n\n${footer}`);
  }

  if (action === 'followchannel') {
    if (!input) return askForInput(ctx, action);
    try { const c = await followChannel(sock, input); return panel(ctx, `✅ *CHANNEL FOLLOWED*\n\n📡 ${c.name}\n🆔 ${c.id}\n\n${footer}`); }
    catch (e) { return panel(ctx, `❌ *CHANNEL FOLLOW FAILED*\n\n${e.message}\n\n${footer}`); }
  }
  if (action === 'channelreact') {
    if (!input) return askForInput(ctx, action);
    const m = input.match(/^(https?:\/\/\S+)\s+(\p{Extended_Pictographic}.*)$/u);
    if (!m) return panel(ctx, `Use: *.channelreact <channel-link> <emoji>*\n\n${footer}`);
    try {
      const { code } = parseChannelLink(m[1]); const ch = await resolveChannel(sock, code); const cid = numericId(ch.jid);
      try { await sock.newsletterFollow(ch.jid); } catch {}   // a bot only receives the posts of channels it follows
      const map = { ...(settings.channelReactions || {}), [cid]: m[2].trim().slice(0, 8) };
      updateSettings({ channelReactions: map });
      return panel(ctx, `✅ *CHANNEL AUTO REACTION SAVED*\n\n📡 ${ch.name}\n❤️ ${map[cid]}\n\n${footer}`);
    } catch (e) { return panel(ctx, `❌ ${e.message}\n\n${footer}`); }
  }
  if (action === 'postreact') {
    if (!input) return askForInput(ctx, action);
    const m = input.match(/^(https?:\/\/\S+)\s+(\p{Extended_Pictographic}.*)$/u);
    if (!m) return panel(ctx, `Use: *.postreact <post-link> <emoji>*\n\n${footer}`);
    try { const r = await reactToChannelPost(sock, m[1], m[2].trim().slice(0, 8)); return panel(ctx, `✅ *REACTION SENT*\n\n📡 ${r.name}\n💟 ${m[2]}\n\n${footer}`); }
    catch (e) { return panel(ctx, `❌ *POST REACTION FAILED*\n\n${e.message}\n\n${footer}`); }
  }
  if (action === 'creact') {
    // .creact <post link> [bot count] [emojis]   (no count = every online bot)
    const full = canCreact(ctx.message, ctx.jid);
    if (!full && !ctx.message?.key?.fromMe) return say(ctx, '🔒 *.creact* is only for bot owners (type it from your bot number).');
    const choice = String(input || '').trim().toLowerCase();
    if (choice === 'join' || choice === 'leave') {
      if (!ctx.message?.key?.fromMe) return say(ctx, '❌ Type this from the bot number that is joining or leaving.');
      updateSettings({ creactJoin: choice === 'join' });
      return say(ctx, choice === 'join'
        ? '✅ *Joined.* This number will now react to channel posts that other bot owners choose with *.creact*. WhatsApp may restrict numbers that react in bulk.\n\nStop any time: *.creact leave*'
        : '✅ *Left.* Other bot owners can no longer use this number for *.creact*.');
    }
    const words = String(input || '').trim().split(/\s+/).filter(Boolean);
    const link = words.find((w) => /^https?:\/\//i.test(w));
    if (!link) return say(ctx, '💟 *CHANNEL POST REACT*\n\n*.creact join* / *.creact leave*\\n*.creact <post link>*  (all available bots)\n*.creact <post link> 10*  (10 bots)\n*.creact <post link> 10 ❤️ 🔥*');
    const rest = words.filter((w) => w !== link);
    const num = rest.find((w) => /^\d+$/.test(w));
    if (num !== undefined && Number(num) < 1) return say(ctx, '❌ The count must be 1 or more. Leave it out to use all bots.');
    const emojis = rest.filter((w) => w !== num).join(' ') || '❤️ 🔥 👍 😍';
    try {
      const job = await createJob({ type: 'react', link, emojis, count: Number(num || 0), joinedOnly: !full });
      await say(ctx, `⏳ Reacting with *${job.planned}* bot(s)...${num && job.planned < Number(num) ? ` (only ${job.planned} online)` : ''}`);
      processJobs().catch((e) => console.error('creact job failed:', e?.message || e));
      (async () => {   // report when every server is done, without holding up other commands
        const end = Date.now() + Math.min(45 * 60 * 1000, 120000 + job.planned * 4000);
        let r = null;
        while (Date.now() < end) {
          await new Promise((x) => setTimeout(x, 5000));
          r = await getJob(job.id).catch(() => r);
          if (r?.finished) break;
        }
        await say(ctx, `${r?.finished ? '✅ *REACT DONE*' : '⚠️ *Not finished on every server yet*'}\n\nSent: ${r?.ok || 0}/${job.planned}\nFailed: ${r?.failed || 0}${r?.errors?.length ? `\n${r.errors[0]}` : ''}`);
      })().catch((e) => console.error('creact report failed:', e?.message || e));
    } catch (e) { return say(ctx, `❌ ${String(e?.message || e).slice(0, 200)}`); }
    return;
  }
  if (action === 'buttontest') {
    const pick = String(input || '').trim().toLowerCase().replace(/^set\s+/, '');
    const qt = pick.match(/^quote\s+(on|off)$/);
    if (qt) { setButtonQuote(qt[1] === 'on'); return say(ctx, `✅ Meta AI quote card on button messages: *${qt[1].toUpperCase()}*\nSend *.menu* to try it.${qt[1] === 'on' ? '\n\nIf the menu stops showing, send *.buttontest quote off*.' : ''}`); }
    const img = pick.match(/^image\s+(on|off)$/);
    if (img) { setButtonImage(img[1] === 'on'); return say(ctx, `✅ Logo image in the menu card: *${img[1].toUpperCase()}*\nSend *.menu* to try it.${img[1] === 'on' ? '\n\nIf the menu does not show (only "Waiting for this message"), send *.buttontest image off*.' : ''}`); }
    if (pick) {
      if (!setButtonNodeVariant(pick)) return say(ctx, `❌ Unknown variant.\nUse: *.buttontest set ${NODE_VARIANTS.join('* / *')}*`);
      return say(ctx, `✅ Button type saved: *${pick}*\nSend *.menu* to try it.\n\nIf the SELECT button still does not show, run *.buttontest* again and pick another one.`);
    }
    const r = await buttonTest(sock, jid, getBotImage());
    return say(ctx, `🧪 *BUTTON TEST*\n\nReply mode now: *${REPLY_MODE_NAMES[replyMode()] || replyMode()}*\nButton type now: *${buttonNodeVariant()}*\nLast menu-card error: *${getLastButtonError() || 'none'}*\n\n${r.map((x) => `${x.ok ? '✅' : '❌'} ${x.name}${x.ok ? '' : ` - ${x.err}`}`).join('\n')}\n\n👆 Look at the TEST messages above. Which of 1-4 shows a *SELECT* button on your phone?\nSave it with:\n*.buttontest set newbot*\n*.buttontest set new*\n*.buttontest set old*\n*.buttontest set plain*\n\nTest 5 / 6 show the logo IMAGE with the button: if one of them does, send *.buttontest image on*.\nIf only 7 or 8 shows, tell me.`);
  }
  if (action === 'menu') { setState(ctx.key, { kind: 'menu', menu: 'main' }); return panel(ctx, mainMenu(), 'main'); }
  if (action === 'help') return say(ctx, helpText({ lang: isEnglishArg(input) ? 'en' : 'si', isOwner: !!owner, isEnvOwner: isEnvOwner(ctx.message, ctx.jid), prefix: config.prefix, botName: getSettings().botName, footer }));
  if (action === 'ai') {
    if (opts.chat) return runAI(ctx, input, { chat: true });
    const mode = getAiMode();
    if (mode === 'off') return panel(ctx, `🤖 *AI is turned OFF.*${owner ? '\n\nTurn it on from the web panel (send *.webpass*).' : ''}\n\n${footer}`);
    if (mode === 'chat') return panel(ctx, `💬 *AI is in normal-chat mode.*\nJust send your message, no *.ai* needed.${owner ? '\n\nChange it from the web panel (send *.webpass*).' : ''}\n\n${footer}`);
    if (!input) return opts.prompt ? askForInput(ctx, 'ai') : showCategory(ctx, 'ai');
    return runAI(ctx, input);
  }
  if (action === 'settings') return settingsCmd.startSettings(ctx, input);   // owner: all web-panel settings
  if (action === 'apply') return runApply(ctx, input);
  if (action === 'autocall') return runAutoCall(ctx, input);
  if (action === 'status' || action === 'statusadd' || action === 'statusclear') return runStatusPost(ctx, action, opts.raw || input);
  if (action === 'botlogo') return input ? runApply(ctx, `logo ${input}`) : askForInput(ctx, 'botlogo');
  if (action === 'paper') {
    // Pressed in the Education menu (button / number): explain the command. Typed ".paper" opens the paper menu.
    if (opts.fromMenu && !input) {
      return panel(ctx, `📚 *PAST PAPERS*\n\nPast paper එකක් ගන්න *.paper* කියලා type කරලා send කරන්න.\n\n📌 *.paper* ➜ menu එක (O/L, A/L, Search, Model, Provincial)\n📌 *.paper 2025 O/L ICT Sinhala* ➜ direct search (menu නැතුව කෙලින්ම)\n\n${footer}`);
    }
    return paper.startPaper(ctx, input);
  }
  if (action === 'adult' && !(await phAllowed(ctx))) return;
  if (CATEGORIES.has(action)) return showCategory(ctx, action);
  if (action === 'owner') return panel(ctx, ownerCard(ctx.owner));

  /* owner: password for the web settings panel (Pair Web -> My Bot Settings) */
  if (action === 'webpass') {
    if (isGroup(jid)) return panel(ctx, `🔒 Send *.webpass* in a *private chat* with the bot, never in a group.\n\n${footer}`);
    const num = jidNum(selfJid());
    if (!num) return panel(ctx, `❌ Could not detect your number yet. Try again in a few seconds.\n\n${footer}`);
    const pw = await issueWebPassword(num, currentSessionId());
    const passText = `🔐 *WEB SETTINGS PASSWORD*\n\n📱 Number: *${num}*\n🔑 Password: *${pw}*\n\n1️⃣ Open the Pair Web ➜ *My Bot Settings*\n2️⃣ Enter your number and this password\n3️⃣ Change your bot settings\n\n⚠️ This password is unique to your number and stays the same when you request it again. Never share it.`;
    if (await copyCard(ctx, passText, pw, '📋 COPY PASSWORD')) return;
    return panel(ctx, `${passText}\n\n${footer}`);
  }

  /* .pair <number> : anyone can ask the bot for a WhatsApp pair code for THEIR number (the same flow as the Pair Web page) */
  if (action === 'pair') {
    if (isGroup(jid)) return panel(ctx, `🔒 Send *.pair <your number>* in a *private chat* with the bot, not in a group.\n\n${footer}`);
    let phone = String(input || '').replace(/\D/g, '');
    if (!phone) return panel(ctx, `🔗 *PAIR YOUR NUMBER*\n\nSend:  *.pair 94771234567*\n(your WhatsApp number with the country code)\n\nThe bot will send you an 8-letter code. In WhatsApp: *Linked devices ➜ Link a device ➜ Link with phone number instead*, then type the code.\n\n${footer}`);
    if (/^0\d{9}$/.test(phone)) phone = `94${phone.slice(1)}`;   // 0771234567 -> 94771234567 (Sri Lanka)
    if (!/^\d{10,15}$/.test(phone)) return panel(ctx, `❌ That does not look like a WhatsApp number.\nExample: *.pair 94771234567* (country code first, no + or spaces)\n\n${footer}`);
    const last = PAIR_COOLDOWN.get(jid) || 0;
    if (Date.now() - last < 45000) return panel(ctx, `⏳ Wait ${Math.ceil((45000 - (Date.now() - last)) / 1000)}s before asking for another pair code.\n\n${footer}`);
    PAIR_COOLDOWN.set(jid, Date.now()); if (PAIR_COOLDOWN.size > 500) PAIR_COOLDOWN.clear();
    await say(ctx, `⏳ Creating a pair code for *${phone}* ... (up to 30 s)`);
    try {
      const deadline = Date.now() + 110000;
      let data = null, status = 0;
      while (Date.now() < deadline) {
        const r = await fetch(`http://127.0.0.1:${config.port}/api/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone }) });
        status = r.status; data = await r.json().catch(() => ({}));
        if (status !== 202) break;   // 202 = still working: ask again (the web route keeps the same task running)
        await new Promise((res) => setTimeout(res, 1500));
      }
      if (!data?.code) throw new Error(data?.error || (status === 202 ? 'Timed out. Try again.' : 'Pairing failed. Try again.'));
      const steps = `🔗 *PAIR CODE FOR ${phone}*\n\n1️⃣ Open WhatsApp on *${phone}*\n2️⃣ *Linked devices ➜ Link a device ➜ Link with phone number instead*\n3️⃣ Type the code below *within 2 minutes* (it stops working when the connection restarts)`;
      const code = String(data.code).replace(/[^a-z0-9]/gi, '');
      if (!(await copyCard(ctx, `${steps}\n\n🔑 Code: *${data.code}*`, code, '📋 COPY CODE'))) {
        await say(ctx, `${steps}\n\n${footer}`);
        await ctx.sock.sendMessage(ctx.jid, { text: String(data.code) });   // the code alone, easy to copy
      }
    } catch (e) {
      PAIR_COOLDOWN.delete(jid);
      await say(ctx, `❌ Could not create the pair code: ${String(e?.message || e).slice(0, 200)}`);
    }
    return;
  }

  /* system */
  if (action === 'ping') {
    const lat = Math.max(0, Date.now() - tsOf(message) * 1000);
    return panel(ctx, `${menuBox({ title: 'pong', lines: [`🏓 Speed: ${lat} ms`, `🟢 Status: ${botStats.online ? 'ONLINE' : 'OFFLINE'}`], mark: '' })}\n\n${footer}`);
  }
  if (action === 'alive') {
    const lines = [`🟢 Status: ${botStats.online ? 'ONLINE' : 'OFFLINE'}`, `🤖 Bot: ${settings.botName}`, ...sysLines(true)];
    return panel(ctx, `${menuBox({ title: `${settings.botName} is alive`, lines, greeting: true, mark: '' })}\n\n${footer}`);
  }

  /* downloads */
  if (action === 'song' || action === 'play') return opts.fromAi ? directYoutube(ctx, input, 'song') : startSongFlow(ctx, input);
  if (action === 'video') return opts.fromAi ? directYoutube(ctx, input, 'video') : startVideoFlow(ctx, input);
  if (action === 'facebook' || action === 'tiktok') return startSocialFlow(ctx, input, action);
  if (action === 'sinhalasub') return startSinhalaFlow(ctx, input);
  if (action === 'getdp') return runGetDp(ctx, input);
  if (action === 'setpp') return runSetPp(ctx);
  if (action === 'ig' || action === 'streamable') return startMediaLink(ctx, action, input);
  if (action === 'nano' || action === 'aiimg' || action === 'coder') return runAiTool(ctx, action, input);
  if (action === 'wikipedia') return runWiki(ctx, input);
  if (action === 'cc') return runCurrency(ctx, input);
  if (action === 'webcheck') return runWebCheck(ctx, input);
  if (action === 'wallpaper' || action === 'wallpaper2') return startWallpaper(ctx, action, input);
  if (action === 'gpt' || action === 'ttspech' || action === 'qr' || action === 'tinyurl') return runApiTool(ctx, action, input);
  if (action === 'ph') return startPhFlow(ctx, input);
  if (action === 'xnxx') return startXnxxFlow(ctx, input);
  if (action === 'youx') return startYouxFlow(ctx, input);
  if (action === 'loveyou') return runLoveYou(ctx, input);
  if (action === 'loveyou2') {
    const { name, number } = parseCardInput(input);
    const to = number ? `${number}@s.whatsapp.net` : ctx.jid;
    const ok = await sendCard(ctx.sock, to, 'loveyou2', name);
    if (!ok) return say(ctx, '❌ Card eka yawanna bari una. Number eka check karanna.');
    return to === ctx.jid ? undefined : say(ctx, `✅ ${number} ta yawwa.`);
  }
  if (action === 'newyear3') return runNewYear3(ctx.sock, ctx.jid, input, ctx.message, selfJid());
  if (action === 'newyear2') return runNewYear2(ctx.sock, ctx.jid, input, ctx.message);
  if (action === 'emojimix') {
    const cat = resolveCategory(input);
    if (!cat) { setState(ctx.key, { kind: 'emojimix' }); return say(ctx, emojiMixListText(config.prefix)); }
    return runEmojiMix(ctx.sock, ctx.jid, cat, ctx.message, footer);
  }
  if (action === 'games' || GAMES[action]) return runGame(ctx.sock, ctx.jid, action, ctx.message, footer);
  if (action === 'newyear') return runNewYear(ctx.sock, ctx.jid, input, ctx.message);
  if (action === 'cartoonlk') return startCartoonFlow(ctx, input);
  if (action === 'cinesubz') return startCineFlow(ctx, input);
  if (action === 'baiscopes') return startBaiscopesFlow(ctx, input);
  if (action === 'logo') return runLogo(ctx, input);
  if (action === 'nic') return runNic(ctx, input);
  if (action === 'gdrive') {
    if (!input) return askForInput(ctx, action);
    try {
      await say(ctx, `⏳ *${brand()}* is preparing your Google Drive file...`);
      await heavy(() => sendGDriveFile(ctx, input));
    } catch (error) {
      console.error('GDrive download failed:', error?.message || error);
      return panel(ctx, `❌ *GDRIVE DOWNLOAD FAILED*\n\n${error?.message || 'Could not download that file.'}\n\n${footer}`);
    }
    return;
  }
  if (action === 'apk' || action === 'document' || action === 'mediafire') {
    if (!input) return askForInput(ctx, action);
    try {
      await say(ctx, `⏳ *${brand()}* is preparing your ${action}...`);
      await heavy(() => sendRemoteFile(ctx, input, action));
    } catch (error) {
      return panel(ctx, `❌ *${action.toUpperCase()} DOWNLOAD FAILED*\n\n${error?.message || 'Could not download that file.'}\n\n${footer}`);
    }
    return;
  }

  /* premium sticker react: the saved sticker list */
  if (action === 'psticker') {
    const sid = currentSessionId();
    const [sub = '', arg = ''] = input.toLowerCase().split(/\s+/);
    if (sub === 'add') {
      const found = findSticker(getContextInfo(message)?.quotedMessage);
      if (!found) return say(ctx, '❌ Reply to a *sticker* with *.psticker add*');
      try {
        const r = await addSticker(sid, found);
        const off = getSettings().premiumSticker ? '' : '\n\nTurn it on: *.settings premiumsticker on*';
        return say(ctx, `✅ ${r.lottie ? 'Premium (animated) sticker' : 'Sticker'} saved. Total: *${r.total}*${off}`);
      } catch (e) { return say(ctx, `❌ ${e?.message || e}`); }
    }
    if (sub === 'del' || sub === 'delete') return say(ctx, removeSticker(sid, Number(arg)) ? `🗑️ Sticker ${arg} deleted.` : '❌ Use *.psticker del <number>* (see *.psticker list*).');
    if (sub === 'shared' && arg === 'clear') {
      if (!isEnvOwner(message, jid)) return say(ctx, '🔒 Only the main owner can clear the shared stickers.');
      await clearShared();
      return say(ctx, '🗑️ Shared stickers cleared.');
    }
    if (sub === 'block' || sub === 'unblock') {
      const add = sub === 'block';
      const raw = input.trim().slice(sub.length).trim();
      // no number given = this chat (a private chat is saved by its phone number when WhatsApp tells us it)
      const here = [message.key.remoteJidAlt, jid].find((j) => String(j || '').endsWith('@s.whatsapp.net')) || jid;
      const entries = (raw ? raw.split(/[,;\n]+/) : [here]).map(blockEntry);
      if (entries.some((e) => !e)) return say(ctx, `❌ Use *.psticker ${sub} 0771234567* or a group id (*.jid*). Send it without a number to ${sub} this chat.`);
      const list = changeBlock(entries, add);
      return say(ctx, `${add ? '🚫 Sticker react *blocked*' : '✅ Sticker react *unblocked*'} : ${entries.join(', ')}\n\n*Block list*\n${blockText(list)}`);
    }
    if (sub === 'blocklist') return say(ctx, `🚫 *STICKER REACT BLOCK LIST*\n\n${blockText()}\n\n*.psticker block <number>*\n*.psticker unblock <number>*`);
    if (sub === 'clear') { clearStickers(sid); return say(ctx, '🗑️ Your sticker list is empty now.'); }
    if (sub === 'test') {
      const sent = await sendPremiumSticker(sock, jid, { quoted: message, selfJid: selfJid(), sessionId: sid, count: getSettings().premiumStickerCount, order: getSettings().premiumStickerOrder, style: getSettings().premiumStickerStyle, from: getSettings().premiumStickerFrom, onSent: (id) => remember(sentIds, id) });
      return sent ? undefined : say(ctx, stickerCount(sid, getSettings().premiumStickerFrom) ? '❌ The sticker could not be sent. Check the server log.' : '❌ No stickers yet. Reply to one with *.psticker add*');
    }
    const list = ownStickers(sid).map((x, i) => `${i + 1} ➜ ${x.sticker.isLottie ? '🌟 premium' : '🖼️ normal'}`).join('\n');
    const s = getSettings();
    return panel(ctx, `🌟 *PREMIUM STICKER REACT*\n\nStatus: ${onoff(s.premiumSticker)}\nWhere: ${s.premiumStickerWhere}\nPer message: ${s.premiumStickerCount}\nOrder: ${s.premiumStickerOrder}\nStyle: ${s.premiumStickerStyle}\nCollect: ${s.premiumStickerCollect}\nList: ${s.premiumStickerFrom}\nShared (all bots): ${sharedCount()}/${MAX_SHARED}\nMy favourites: ${ownStickers(sid).length}/${MAX_STICKERS}${list ? `\n\n${list}` : ''}\n\n*.psticker add* (reply to a sticker)\n*.psticker test*\n*.psticker del <number>*\n*.psticker clear*\n*.psticker block <number>*  (empty = this chat)\n*.psticker unblock <number>*\n*.psticker blocklist*\n*.settings premiumsticker on/off*\n*.settings stickerwhere public/private/group/inbox*\n*.settings stickercount 1-5/random*\n*.settings stickerorder random/order*\n*.settings stickerstyle reaction/chat*\n*.settings stickercollect all/mine/off*\n*.settings stickerlist both/mine/shared*\n\n${footer}`);
  }

  /* tools */
  if (action === 'sticker') {
    const media = getMediaMessage(message);
    if (!input && !media) return panel(ctx, `🖼️ *STICKER*\n\nSend an image/video with the caption *.sticker*\nor reply to one with *.sticker*\nor use *.sticker <image URL>*\n\n${footer}`);
    let src, out;
    try {
      if (input && /^https?:\/\//i.test(input)) src = (await fetchToFile(input)).file;
      else if (media) src = (await downloadWhatsAppMedia(sock, message)).file;
      else throw new Error('Send or reply to an image/video, or use *.sticker <URL>*');
      out = await heavy(() => toSticker(src));
      await sock.sendMessage(jid, { sticker: { url: out } }, { quoted: message });
    } catch (error) {
      return panel(ctx, `❌ *STICKER FAILED*\n\n${error?.message || 'Could not create sticker.'}\n\n${footer}`);
    } finally { cleanupMedia(out); cleanupMedia(src); }
    return;
  }

  /* news + weather */
  if (NEWS_SOURCES[action] || action === 'weather' || action === 'slweather' || action === 'cricket') {
    try {
      let text;
      if (NEWS_SOURCES[action]) text = await getNews(action, 10);
      else if (action === 'cricket') text = await getCricket(input);
      else if (action === 'slweather') text = await getSlWeather();
      else {
        const w = String(input || '').trim().split(/\s+/).filter(Boolean);
        const country = w.length > 1 && /^[A-Za-z]{2}$/.test(w[w.length - 1]) ? w.pop().toUpperCase() : 'LK';
        text = await getWeather(w.join(' ') || 'Colombo', country, 3);
      }
      return panel(ctx, `${text}\n\n${footer}`);
    } catch (error) {
      return panel(ctx, `❌ *${String(action).toUpperCase()} FAILED*\n\n${error?.message || 'Could not get the data right now.'}\n\n${footer}`);
    }
  }

  if (action === 'asticker') {
    const media = getMediaMessage(message);
    if (!media || media.type !== 'video') return panel(ctx, `🔊 *AUDIO STICKER*\n\nReply to a *video that has sound* with *.asticker*\n(or send a video with the caption *.asticker*)\n\nThe bot makes a WhatsApp sticker that plays the video's audio.\n\n${footer}`);
    let src, made;
    try {
      src = (await downloadWhatsAppMedia(sock, message)).file;
      made = await heavy(() => videoToAudioSticker(src));
      await sendSoundSticker(sock, jid, { sticker: readFileSync(made.sticker), audio: readFileSync(made.audio) });
    } catch (error) {
      return panel(ctx, `❌ *AUDIO STICKER FAILED*\n\n${error?.message || 'Could not create the audio sticker.'}\n\n${footer}`);
    } finally { cleanupMedia(made?.sticker); cleanupMedia(made?.audio); cleanupMedia(src); }
    return;
  }

  if (action === 'convert') {
    const parts = input.split(/\s+/).filter(Boolean);
    const format = (parts.pop() || '').toLowerCase().replace(/^\./, '');
    if (!format) return askForInput(ctx, 'convert');
    let source, out;
    try {
      const result = await heavy(async () => {
        source = await prepareConversionInput(ctx, parts.join(' '), format);
        out = await convertMedia(source.file, format);
        return out;
      });
      const audio = ['mp3', 'm4a', 'wav', 'ogg', 'opus'].includes(format);
      if (audio) {
        const mime = { mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg; codecs=opus', opus: 'audio/ogg; codecs=opus' }[format];
        await sock.sendMessage(jid, { audio: { url: result }, mimetype: mime }, { quoted: message });
      } else if (format === 'mp4') {
        await sock.sendMessage(jid, { video: { url: result }, mimetype: 'video/mp4' }, { quoted: message });
      } else if (['webm', 'mkv', 'mov'].includes(format)) {
        const mime = { webm: 'video/webm', mkv: 'video/x-matroska', mov: 'video/quicktime' }[format];
        await sock.sendMessage(jid, { document: { url: result }, mimetype: mime, fileName: `converted.${format}` }, { quoted: message });
      } else {
        await sock.sendMessage(jid, { image: { url: result }, mimetype: `image/${format === 'jpg' ? 'jpeg' : format}` }, { quoted: message });
      }
    } catch (error) {
      return panel(ctx, `❌ *CONVERT FAILED*\n\n${error?.message || 'Conversion failed.'}\n\n${footer}`);
    } finally { cleanupMedia(out); try { source?.cleanup?.(); } catch {} }
    return;
  }

  if (action === 'search') {
    if (!input) return askForInput(ctx, 'search');
    try {
      const results = await webSearch(input);
      if (!results.length) return panel(ctx, `❌ No search results found.\n\n${footer}`);
      setState(ctx.key, { kind: 'search', results });
      const lines = results.map((r, i) => `${i + 1} ➜ *${r.title}*\n${r.url}`).join('\n\n');
      return panel(ctx, `╭━━━〔 🔎 *${brand()} SEARCH* 〕━━━╮\n${lines}\n╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n🔢 Reply with a number to receive the selected link.\n\n${footer}`);
    } catch (error) { return panel(ctx, `❌ *SEARCH FAILED*\n\n${error?.message || 'Search failed.'}\n\n${footer}`); }
  }

  if (action === 'vv') {
    const quoted = getQuotedMessage(message);
    const saved = getCaptured(quoted?.stanzaId);
    if (!saved && !getMediaMessage(message)) {
      return panel(ctx, `👁️ *VV (view once)*\n\nReply to a *view-once* photo/video with *.vv*\n${owner ? '➜ the media is sent to the *bot inbox* (your own chat).\n\n💡 Or just react with *any emoji* to a view-once message.' : ''}\n\n${footer}`);
    }
    let entry = saved, temp = false;
    try {
      if (!entry) { entry = await captureNow(sock, message, jid); temp = true; }   // not saved on arrival: one try right now
      if (owner) {
        await deliverViewOnce(sock, entry, inboxTargets(sock), footer);
        react(sock, jid, message.key, '✅');
      } else {
        await deliverViewOnce(sock, entry, [jid], footer);
      }
    } catch (error) {
      return panel(ctx, `❌ *VV FAILED*\n\n${String(error?.message || 'Reply to a view-once media message and try again.').slice(0, 250)}\n\n${footer}`);
    } finally { if (temp) releaseViewOnce(entry); }
    return;
  }

  /* owner: reply to a STATUS (or any message) with .save -> the status is sent to the bot inbox (your own chat) */
  if (action === 'save') {
    const info = getContextInfo(message);
    const quoted = getQuotedMessage(message);
    const inbox = (content) => { let last; return (async () => { for (const to of inboxTargets(sock)) { try { return await sock.sendMessage(to, content); } catch (e) { last = e; console.error(`[save] send to ${jidNum(to)} failed:`, e?.message || e); } } throw last || new Error('No chat to send to.'); })(); };
    // Everything the bot says goes to the bot inbox (never into the chat of the person whose status this is).
    const tell = (text) => inbox({ text }).catch(() => {});
    if (!quoted?.message) {
      return tell(`💾 *SAVE STATUS*\n\nOpen someone's *status*, reply to it with *.save*\n➜ the status (photo / video / audio / text) is sent to the *bot inbox* (your own chat).\n\n${footer}`);
    }
    const isStatus = info?.remoteJid === 'status@broadcast' || statusCache.has(quoted.stanzaId);
    const who = quoted.participant || info?.participant || statusCache.get(quoted.stanzaId)?.key?.participant || (isStatus ? '' : jid);
    const whoLabel = !who ? 'Unknown' : String(who).endsWith('@lid') ? `${jidNum(who)} (hidden number)` : `+${jidNum(who)}`;
    const head = `💾 *${isStatus ? 'STATUS SAVED' : 'MESSAGE SAVED'}*\n\n👤 From: ${whoLabel}`;
    const hasData = (c) => Boolean(c?.url || c?.directPath);
    let dl;
    try {
      // Prefer the full copy kept when the status arrived; the quoted copy inside the reply is often stripped of its download data.
      const cached = statusCache.get(quoted.stanzaId);
      const source = cached && (!getMediaMessage(message)?.quoted || !hasData(getMediaMessage(message).content)) ? cached : message;
      const media = source === cached ? getMediaMessage(cached) : getMediaMessage(message);
      if (media && (source === cached || media.quoted)) {
        dl = await downloadWhatsAppMedia(sock, source);
        const cap = [head, media.content?.caption ? `📝 ${String(media.content.caption).slice(0, 700)}` : '', footer].filter(Boolean).join('\n\n');
        const f = { url: dl.file };
        const mime = media.content?.mimetype || '';
        if (dl.type === 'image') await inbox({ image: f, caption: cap });
        else if (dl.type === 'video') await inbox({ video: f, caption: cap, mimetype: mime || 'video/mp4' });
        else if (dl.type === 'audio') { await inbox({ audio: f, mimetype: mime || 'audio/ogg; codecs=opus', ptt: Boolean(media.content?.ptt) }); await inbox({ text: `${head}\n\n${footer}` }); }
        else if (dl.type === 'sticker') { await inbox({ sticker: f }); await inbox({ text: `${head}\n\n${footer}` }); }
        else await inbox({ document: f, fileName: media.content?.fileName || 'PASIYA_MD_STATUS', mimetype: mime || 'application/octet-stream', caption: cap });
      } else {
        const q = (cached ? unwrap(cached.message) : null) || quoted.message;
        const text = q.conversation || q.extendedTextMessage?.text || '';
        if (!text) throw new Error('That message has nothing the bot can save (no media or text).');
        await inbox({ text: `${head}\n\n📝 ${text}\n\n${footer}` });
      }
      // remove the ".save" message from the poster's chat (deleted for everyone) so they never see it
      if (!isSelfChat(jid, true) && message.key.fromMe) { try { await sock.sendMessage(jid, { delete: message.key }); } catch {} }
    } catch (error) {
      console.error('[save] failed:', error?.stack || error);
      await tell(`❌ *SAVE FAILED*\n\n${String(error?.message || 'Could not save that status.').slice(0, 250)}\n\n💡 A status can only be saved while it is still live (24 h). Open it once, then reply with *.save*.\n\n${footer}`);
    } finally { try { if (dl?.file) cleanupWa(dl.file); } catch {} }
    return;
  }

  /* group */
  if (['gwelcome', 'antilink', 'kick', 'add'].includes(action)) return groupAction(ctx, action, input);

  /* owner: first-message greeting for private chats */
  if (action === 'welcome') {
    const quoted = getQuotedMessage(message)?.message;
    const value = String(opts.raw || input || quoted?.conversation || quoted?.extendedTextMessage?.text || '').trim();
    const g = getGreet();
    if (!value) return panel(ctx, `👋 *WELCOME MESSAGE*\n\nStatus: ${onoff(getSettings().welcomeOn)}\n\n${g.text || '(no text yet)'}\n\n*.welcome your text* ➜ save the text\n*.welcome on* / *.welcome off*\n*.welcome reset* ➜ everyone gets it again\n\n${footer}`);
    if (/^(on|off)$/i.test(value)) {
      const on = parseOnOff(value);
      if (on && !g.text) return panel(ctx, `❌ Set the text first: *.welcome your text*\n\n${footer}`);
      updateSettings({ welcomeOn: on });
      return panel(ctx, `✅ *WELCOME MESSAGE ${on ? 'ENABLED' : 'DISABLED'}*\n\n${footer}`);
    }
    if (/^reset$/i.test(value)) { setGreet({ seen: [] }); return panel(ctx, `✅ *WELCOME LIST CLEARED*\n\n${footer}`); }
    setGreet({ text: value.slice(0, 4000) });
    return panel(ctx, `✅ *WELCOME MESSAGE SAVED*\n\n${getSettings().welcomeOn ? 'It is ON.' : 'It is OFF. Turn it on: *.welcome on*'}\nEach person gets this once:\n\n${value.slice(0, 4000)}`);
  }

  /* owner: keyword auto replies */
  if (action === 'autoreply') {
    const raw = String(opts.raw || input || '').trim();
    const [word = '', ...rest] = raw.split(/\s+/);
    const cmd = word.toLowerCase();
    const arg = rest.join(' ');
    const done = (t) => panel(ctx, `${t}\n\n${footer}`);
    const report = (r) => done(`✅ *AUTO REPLY SAVED*\n\nNew: ${r.added}\nUpdated: ${r.updated}${r.skipped ? `\nSkipped (limit): ${r.skipped}` : ''}\nTotal: ${r.total} / ${MAX_REPLIES}\n\nStatus: ${onoff(getSettings().autoReply)}${getSettings().autoReply ? '' : ' (turn on: *.autoreply on*)'}`);
    if (!rest.length && /^(on|off)$/.test(cmd)) { updateSettings({ autoReply: cmd === 'on' }); return done(`✅ *AUTO REPLY ${cmd === 'on' ? 'ENABLED' : 'DISABLED'}*`); }
    if (cmd === 'list' && (!arg || /^\d+$/.test(arg))) {
      const all = listReplies(), pages = Math.max(1, Math.ceil(all.length / 30)), page = Math.min(pages, Math.max(1, Number(arg) || 1));
      const lines = all.slice((page - 1) * 30, page * 30).map(([k, v]) => `• ${k} ➜ ${v.replace(/\s+/g, ' ').slice(0, 60)}`).join('\n');
      return done(`📋 *AUTO REPLIES* (${all.length}) page ${page}/${pages}\n\n${lines || 'Empty.'}`);
    }
    if (cmd === 'del' && arg) return done(removeReply(arg) ? '✅ Deleted.' : '❌ Not found.');
    if (cmd === 'clear' && (!arg || arg === 'yes')) {
      if (arg !== 'yes') return done('⚠️ This deletes every reply. Send *.autoreply clear yes*');
      clearReplies(); return done('✅ All replies deleted.');
    }
    // a .txt file (one "message | reply" per line): reply to it with .autoreply
    const media = getMediaMessage(message);
    if (!raw && media?.type === 'document') {
      let dl;
      try {
        dl = await downloadWhatsAppMedia(sock, message, 2 * 1024 * 1024);
        const lines = readFileSync(dl.file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
        const pairs = lines.flatMap((l) => parsePairs(l));
        if (!pairs.length) return done('❌ No "message | reply" lines found in that file.');
        return report(addReplies(pairs));
      } catch (e) { return done(`❌ ${String(e?.message || e).slice(0, 200)}`); }
      finally { if (dl?.file) cleanupWa(dl.file); }
    }
    const pairs = parsePairs(raw);
    if (pairs.length) return report(addReplies(pairs));
    return done(`💬 *AUTO REPLY*\n\nStatus: ${onoff(getSettings().autoReply)}\nSaved: ${listReplies().length} / ${MAX_REPLIES}\n\n*.autoreply hi | hallo* ➜ add (many lines = many replies)\nReply to a *.txt* file with *.autoreply* ➜ add in bulk\n*.autoreply list* / *list 2*\n*.autoreply del hi*\n*.autoreply clear*\n*.autoreply on* / *off*`);
  }

  /* owner: polls */
  if (action === 'poll') {
    const poll = parsePoll(opts.raw || input);
    if (!poll.question || poll.options.length < 2 || poll.options.length > 12) {
      return panel(ctx, `📊 *POLL*\n\n*.poll Question | Option 1 | Option 2*\n*.poll 94771234567 Question | A | B*\n*.poll <group link> Question | A | B*\n*.poll <channel link> Question | A | B*\n\n2 - 12 different options.\n\n${footer}`);
    }
    try {
      const to = await sendPoll(sock, jid, poll);
      if (to !== jid) await say(ctx, `✅ *POLL SENT*\n\n${poll.question}`);
    } catch (e) {
      console.error('[poll] failed:', e?.message || e);
      return panel(ctx, `❌ *POLL FAILED*\n\n${String(e?.message || e).slice(0, 300)}\n\n${footer}`);
    }
    return;
  }

  /* owner: local YouTube diagnostics (no live probe) */
  if (action === 'ytcheck') {
    await say(ctx, '🩺 *Checking YouTube downloader settings...* (local check; no YouTube test request)');
    let report;
    try { report = await ytDiagnose(); } catch (e) { report = `check failed: ${e?.message || e}`; }
    return panel(ctx, `🩺 *YT CHECK*\n\n${report}\n\n${footer}`);
  }

  /* owner: cookies */
  if (action === 'cookies') {
    const arg = input.toLowerCase();
    if (['clear', 'remove', 'delete'].includes(arg)) {
      await clearCookies();
      return panel(ctx, `🗑️ *COOKIES REMOVED*\n\n${footer}`);
    }
    const media = getMediaMessage(message);
    if (!media) {
      const c = cookiesInfo();
      const status = c.count ? `✅ Active: *${c.count}* cookies\n🌐 ${c.domains.slice(0, 8).join(', ')}${c.savedAt ? `\n🕒 ${new Date(c.savedAt).toLocaleString('en-GB', { timeZone: TZ })}` : ''}` : '❌ No cookies set';
      return panel(ctx, `🍪 *COOKIES*\n\n${status}\n\n*How to set:*\n1. Only if a login is genuinely required, use a *dedicated low-value Google account* (never your primary account), export *cookies.txt* from a private window, then close it\n2. Send the file here with caption *.cookies*\n   (or reply to the file with *.cookies*)\n\nYouTube + Facebook files can be sent one after another, they are merged.\n*.cookies clear* removes all.\n\n${footer}`);
    }
    let got;
    try {
      if (media.type !== 'document') throw new Error('Send the cookies as a *document* (.txt file), not as an image/video.');
      if (Number(media.content?.fileLength || 0) > 2 * 1024 * 1024) throw new Error('File is too big for a cookies file.');
      got = await downloadWhatsAppMedia(sock, message);
      const result = await saveCookies(readFileSync(got.file, 'utf8'));
      const warn = (result.warnings || []).map((w) => `⚠️ ${w}`).join('\n');
      return panel(ctx, `${warn ? '⚠️' : '✅'} *COOKIES ${warn ? 'SAVED (CHECK WARNING)' : 'APPLIED'}*\n\n🍪 Added: ${result.added}\n📦 Total: ${result.count}\n🌐 ${result.domains.slice(0, 8).join(', ')}\n${result.synced ? '☁️ Saved to Firebase' : '⚠️ Firebase save failed (works until restart)'}\n${warn ? `\n${warn}\n` : ''}\nTry *.song* / *.video* now.\n💡 Delete the file from this chat for safety.\n\n${footer}`);
    } catch (error) {
      return panel(ctx, `❌ *COOKIES FAILED*\n\n${error?.message || 'Could not read the file.'}\n\n${footer}`);
    } finally { cleanupWa(got?.file); }
  }

  /* owner: AI key */
  if (action === 'aikey') {
    if (/^(clear|remove|delete|off)$/i.test(input)) {
      setSecret('aiKey', '');
      return panel(ctx, `🗑️ *AI KEY REMOVED*\n\nThe built-in default key is used again.\n\n${footer}`);
    }
    if (!input) {
      const k = aiKeyInfo();
      setState(ctx.key, { kind: 'input', action: 'aikey' });
      return panel(ctx, `🔑 *AI API KEY*\n\n${k.set ? `✅ Key active: *${k.masked}*\n📍 Source: ${k.source}` : '❌ No key set yet'}\n\n*Send your AI API key now* (or *0* to cancel).\nOr: *.aikey YOUR_KEY*   |   *.aikey clear*\n\n${footer}`);
    }
    if (!/^[\w-]{20,}$/.test(input)) return panel(ctx, `❌ That does not look like an API key.\nThe key looks like *supun-xxxxxxxx* (no spaces).\n\n${footer}`);
    const test = await testAiKey(input);
    if (!test.ok) return panel(ctx, `❌ *KEY REJECTED*\n\n${test.error}\n\n${footer}`);
    setSecret('aiKey', input);
    try { await sock.sendMessage(jid, { delete: message.key }); } catch {}   // remove the message that contains the key
    return panel(ctx, `✅ *AI KEY SAVED*\n\n🔑 ${input.slice(0, 4)}…${input.slice(-4)}\n${test.warning ? `⚠️ Could not verify right now (${test.warning})\n` : ''}Try: *.ai hello*\n💡 Delete your key message from this chat if it is still visible.\n\n${footer}`);
  }

  /* owner: settings */
  if (MODES.has(action)) updateSettings({ mode: action });
  else if (TOGGLES[action]) {
    const k = TOGGLES[action];
    const v = parseOnOff(input);
    updateSettings({ [k]: v === null ? !settings[k] : v });
  } else if (action === 'replymode') {
    const m = parseReplyMode(input);
    if (!m) return askForInput(ctx, 'replymode');
    updateSettings({ replyMode: m, buttonMode: m !== 'number' });
  } else if (action === 'botname') {
    if (!input) return askForInput(ctx, 'botname');
    updateSettings({ botName: input.slice(0, 40) });
  } else if (action === 'reaction') {
    if (!input) return panel(ctx, `✨ Use *.reaction <emoji>* to change the default reaction.\nNow: ${settings.reaction}\n\n${footer}`);
    updateSettings({ reaction: input.split(/\s+/)[0].slice(0, 8) });
  } else if (action === 'setreact') {
    const [rawCmd, emoji] = input.split(/\s+/);
    const name = ALIASES[String(rawCmd || '').toLowerCase()] || String(rawCmd || '').toLowerCase();
    if (!name || !COMMANDS.has(name) || !emoji) {
      return panel(ctx, `🎨 *SET REACTION*\n\n*.setreact <command> <emoji>*\nExample: *.setreact song 🎧*\nReset: *.setreact song reset*\n\nEvery command already has its own default reaction.\n\n${footer}`);
    }
    const reactions = { ...(settings.reactions || {}) };
    if (/^(reset|default|off)$/i.test(emoji)) delete reactions[name];
    else if (/\p{Extended_Pictographic}/u.test(emoji)) reactions[name] = emoji.slice(0, 8);
    else return panel(ctx, `❌ Send a real emoji, example: *.setreact ${name} 🎧*\n\n${footer}`);
    updateSettings({ reactions });
    return panel(ctx, `✅ *REACTION UPDATED*\n\n.${name} ➜ ${reactions[name] || reactionFor(name, { ...settings, reactions })}\n\n${footer}`);
  } else return;

  // Setting changed. Inside the settings menu show the refreshed panel, otherwise a short confirmation.
  const st = getState(ctx.key);
  if (st?.kind === 'menu' && st.menu === 'settings') { setState(ctx.key, st); return panel(ctx, settingsPanel(), 'settings'); }
  const updated = getSettings();
  const status = MODES.has(action) ? `Mode: ${updated.mode}` : action === 'botname' ? updated.botName : action === 'reaction' ? updated.reaction : settingStatus(action) || 'done';
  return panel(ctx, `✅ *SETTING UPDATED*\n\n${action}: ${status}\nReply mode: ${REPLY_MODE_NAMES[updated.replyMode]}\n\n${footer}`);
}

/* ───────────────────────── incoming messages ───────────────────────── */


/* ───────────────────────── view-once, reactions, files, AI ───────────────────────── */

// View-once: lib/viewonce.js saves every view-once message the moment it arrives; the owner gets it in the bot inbox (own chat)
// with .vv (reply) or by reacting to it with any emoji.
// LID first (that is how WhatsApp addresses accounts now), the phone JID only as a fallback.
const inboxTargets = (sock) => [...new Set([sock?.user?.lid ? `${jidNum(sock.user.lid)}@lid` : '', selfJid(), sock?.user?.id ? `${jidNum(sock.user.id)}@s.whatsapp.net` : ''].filter(Boolean))];

async function handleReactionTrigger(rawSock, message, jid, reaction) {
  try {
    if (!reaction?.text || !isOwner(message, jid)) return;          // reaction removed / not the owner
    const targetId = reaction.key?.id || reaction.key?.stanzaId;
    const entry = getCaptured(targetId);
    if (!entry) { console.log(`👁️ [${currentSessionId()}] reaction on ${targetId || '?'}: not a saved view-once message.`); return; }
    await deliverViewOnce(rawSock, entry, inboxTargets(rawSock), footer);
    console.log(`📥 [${currentSessionId()}] view-once delivered to the bot inbox (emoji reaction).`);
  } catch (e) { console.error('View-once reaction failed:', e?.message || e); }
}

// A text made only of emoji (no letters / digits), e.g. "😂" or "👍🔥".
const EMOJI_ONLY = /^(?:[\p{Extended_Pictographic}\u200d\ufe0f\u{1F3FB}-\u{1F3FF}]\s*)+$/u;
export const isEmojiOnly = (t) => EMOJI_ONLY.test(String(t || '').trim());

// Reply (quote) to a view-once message with any emoji -> deliver the saved media to the bot inbox. Returns true when handled.
async function handleEmojiReplyTrigger(rawSock, message, jid) {
  try {
    const text = extractText(message).trim();
    if (!text || !isEmojiOnly(text) || !isOwner(message, jid)) return false;
    const quotedId = getQuotedMessage(message)?.stanzaId;
    const entry = quotedId ? getCaptured(quotedId) : null;
    if (!entry) return false;                                    // not a saved view-once message: normal handling
    await deliverViewOnce(rawSock, entry, inboxTargets(rawSock), footer);
    console.log(`📥 [${currentSessionId()}] view-once delivered to the bot inbox (emoji reply).`);
    return true;
  } catch (e) { console.error('View-once emoji reply failed:', e?.message || e); return true; }
}

// .apk / .document / .mediafire : link -> file in the chat
const MIME_BY_EXT = { apk: 'application/vnd.android.package-archive', zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed', pdf: 'application/pdf',
  mp4: 'video/mp4', mkv: 'video/x-matroska', mp3: 'audio/mpeg', m4a: 'audio/mp4', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', txt: 'text/plain',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', apks: 'application/octet-stream', xapk: 'application/octet-stream' };
async function sendRemoteFile(ctx, input, action) {
  const { sock, jid, message } = ctx;
  let url = String(input || '').trim().split(/\s+/)[0];
  if (!isHttpUrl(url)) throw new Error(action === 'apk' ? 'Send a direct APK download link (https://...).' : 'Send a valid link (https://...).');
  let title = '';
  if (action === 'mediafire' || isMediaFireUrl(url)) {
    const mf = await scrapeMediaFire(url);
    url = mf.downloadUrl; title = String(mf.title || '').replace(/\s*[-|–]\s*MediaFire.*$/i, '').trim();
  }
  const got = await downloadToFile(url);
  try {
    let name = String(got.name || title || '').trim();
    if (!name) { try { name = decodeURIComponent(new URL(got.finalUrl || url).pathname.split('/').pop() || ''); } catch {} }
    if (!name) name = `PASIYA_MD_${action}`;
    name = name.replace(/[\\/:*?"<>|\x00-\x1F]/g, '_').slice(0, 100);
    if (action === 'apk' && !/\.(apk|apks|xapk)$/i.test(name)) name += '.apk';
    const ext = (name.match(/\.([A-Za-z0-9]+)$/)?.[1] || '').toLowerCase();
    const mimetype = MIME_BY_EXT[ext] || (got.mime && !/text\/html/i.test(got.mime) ? got.mime : 'application/octet-stream');
    await sock.sendMessage(jid, { document: { url: got.file }, fileName: name, mimetype, caption: `📥 *${name}*\n\n${footer}` }, { quoted: message });
  } finally { cleanupMedia(got.file); }
}

// .gdrive : the API resolves the link, the bot streams the file to disk and sends it as a document
const GDRIVE_MAX_MB = Number(process.env.GDRIVE_MAX_MB) || 500;
async function sendGDriveFile(ctx, input) {
  const { sock, jid, message } = ctx;
  const link = String(input || '').match(/https?:\/\/(?:drive|docs)\.google\.com\/[^\s<>"']+/i)?.[0];
  if (!link) throw new Error('Send a Google Drive link (https://drive.google.com/file/d/...).');
  const info = await gdriveResolve(link);
  if (info.size > GDRIVE_MAX_MB * 1024 * 1024) {
    return say(ctx, `📦 *${info.name}* (${(info.size / 1048576).toFixed(1)} MB) is bigger than the ${GDRIVE_MAX_MB} MB limit.\n\n🔗 ${info.downloadUrl}`);
  }
  const got = await fetchToFile(info.downloadUrl, { maxBytes: GDRIVE_MAX_MB * 1024 * 1024, timeoutMs: 15 * 60 * 1000 });
  try {
    if (/text\/html/i.test(got.mime)) throw new Error('Google Drive did not give the file. Check that it is shared as "Anyone with the link".');
    const name = String(info.name || got.name || 'gdrive-file').replace(/[\\/:*?"<>|\x00-\x1F]/g, '_').slice(-100);
    const ext = (name.match(/\.([A-Za-z0-9]+)$/)?.[1] || '').toLowerCase();
    await sock.sendMessage(jid, { document: { url: got.file }, fileName: name, mimetype: MIME_BY_EXT[ext] || 'application/octet-stream', caption: `💽 *${name}*\n\n${footer}` }, { quoted: message });
  } finally { cleanupMedia(got.file); }
}

// .convert : the source is either a link or the media the user sent / replied to
async function prepareConversionInput(ctx, urlInput) {
  const link = String(urlInput || '').trim().split(/\s+/)[0];
  if (/^https?:\/\//i.test(link)) { const r = await downloadToFile(link); return { file: r.file, cleanup: () => cleanupMedia(r.file) }; }
  if (!getMediaMessage(ctx.message)) throw new Error('Send or reply to a media file with the command, or give a link: *.convert <link> mp3*');
  const r = await downloadWhatsAppMedia(ctx.sock, ctx.message);
  return { file: r.file, cleanup: () => cleanupWa(r.file) };
}

// PASIYA AI (.ai question  /  normal chat). The AI may also ask the bot to run commands with [[RUN: command args]].
const aiHistory = new Map();   // chat key -> [{ q, a }]
const groupAiAt = new Map();   // group -> last AI auto-reply time (2.5 s gap so a busy group is never flooded)
function groupAiOk(jid) {
  const now = Date.now();
  if (now - (groupAiAt.get(jid) || 0) < 2500) return false;
  groupAiAt.set(jid, now);
  if (groupAiAt.size > 300) groupAiAt.delete(groupAiAt.keys().next().value);
  return true;
}
async function runAI(ctx, input, { chat = false } = {}) {
  const { jid, owner, key } = ctx;
  const question = String(input || '').trim();
  if (!question) return panel(ctx, `🤖 *${aiName()}*\n\nAsk me anything: *.ai your question*\n\n${footer}`);
  const who = identityAnswer(question);
  if (who) return say(ctx, who);
  if (!aiKeyInfo().set) return panel(ctx, `🤖 *AI is not ready.*\n\nNo AI API key is set.${owner ? '\n\nOwner: set *PASIYA_API_KEY* in the host variables, or send *.aikey*.' : ''}\n\n${footer}`);
  await sendChatPresence(ctx.sock, jid, getSettings(), ctx.owner, 'composing');
  let raw;
  try { raw = await askAI(question, { history: aiHistory.get(key) || [] }); }
  catch (e) {
    console.error('AI failed:', e?.message || e);
    const msg = e?.invalidKey ? `The AI API key is invalid.${owner ? ' Set a valid *PASIYA_API_KEY* or use *.aikey*.' : ' Tell the bot owner.'}` : String(e?.message || 'AI request failed.').slice(0, 200);
    return say(ctx, `❌ *AI error*\n\n${msg}`);
  } finally { await sendChatPresence(ctx.sock, jid, getSettings(), ctx.owner, 'paused'); }

  const { text, actions } = parseActions(raw);
  if (text) {
    const h = [...(aiHistory.get(key) || []), { q: question, a: text }].slice(-5);
    aiHistory.set(key, h);
    if (aiHistory.size > 300) aiHistory.delete(aiHistory.keys().next().value);
    await say(ctx, chat ? text : `🤖 *${aiName()}*\n\n${text}`);
  }
  for (const a of actions) {
    const cmd = ALIASES[a.command] || a.command;
    if (!AI_RUNNABLE[a.command] && !AI_RUNNABLE[cmd]) continue;
    if (!COMMANDS.has(cmd) || cmd === 'ai') continue;
    if (OWNER_ONLY.has(cmd) && !owner) { await say(ctx, `🔒 *${cmd}* is an owner-only command.`); continue; }
    if (ENV_OWNER_ONLY.has(cmd) && !isEnvOwner(ctx.message, ctx.jid)) continue;
    if (mainOnlyBlocked(cmd)) continue;
    try { await runAction(ctx, cmd, a.input, { fromAi: true }); }
    catch (e) { console.error(`AI command "${cmd}" failed:`, e?.stack || e); await say(ctx, `❌ *${cmd}* failed: ${String(e?.message || '').slice(0, 150)}`); }
  }
}

// Status seen / status auto react: lib/status.js (called first thing in handleMessage)

// messages.update: WhatsApp also announces a delete as a REVOKE stub (some library builds send only this, with LID chats especially).
export function handleMessageUpdates(rawSock, updates) {
  try {
    if (getSettings().antiDelete !== true || process.env.ANTI_DELETE === '0') return;
    for (const d of revokedFromUpdates(updates)) {
      if (d.fromMe) continue;   // the owner deleted their own message
      reportDeleted(rawSock, currentSessionId(), d.id, inboxTargets(rawSock), d.who).catch((e) => console.error('Anti-delete (update) failed:', e?.message || e));
    }
  } catch (e) { console.error('Anti-delete (update) error:', e?.message || e); }
}

export async function handleMessage(rawSock, message) {
  const jid = message?.key?.remoteJid;
  const k = message?.key;
  if (k && !k.fromMe && jid && !isGroup(jid)) {
    const ids = jid === 'status@broadcast' ? [k.participantAlt, k.participantPn, k.participant, message.participant] : [k.remoteJidAlt, k.senderPn, jid];
    learnContact(rawSock, currentSessionId(), ids.filter(Boolean), message.pushName).catch(() => {});
  }
  if (jid === 'status@broadcast' && !message?.message && message?.key?.id) {
    // A status whose content could not be decrypted is still seen / reacted to: both only need the key.
    handleStatusEvent(rawSock, message, selfJid());
    return;
  }
  if (!message?.message) {
    // No content = WhatsApp sent it but it could not be decrypted (stub type CIPHERTEXT). Logged (rate limited) so it is visible.
    if (jid && jid !== 'status@broadcast' && Date.now() - (globalThis.__emptyLog || 0) > 15000) { globalThis.__emptyLog = Date.now(); console.log(`⚠️ message from ${String(jid).split('@')[0]} had no content (decrypt failed? stub=${message?.messageStubType ?? '-'}). If commands never work, set RESET_SESSIONS=1 once.`); }
    return;
  }
  if (!jid) return;

  if (jid === 'status@broadcast') { rememberStatus(message); handleStatusEvent(rawSock, message, selfJid()); return; }

  const id = message.key.id;
  if (id) {
    const seenKey = `${currentSessionId()}:${id}`;   // two linked bots in one group both get the same message id
    if (sentIds.has(id) || seenIds.has(seenKey)) return;
    remember(seenIds, seenKey);
  }
  // Messages queued while the bot was offline (e.g. during a Railway redeploy) must not be answered later.
  const ts = tsOf(message);
  if (ts && Date.now() / 1000 - ts > (jid === 'status@broadcast' ? 20 * 3600 : 90)) return;   // a status lives 24 h: ones delivered late (after a restart) still count

  const sock = wrapSock(rawSock, message);
  const settings = getSettings();

  const collect = settings.premiumStickerCollect;
  if (settings.premiumSticker && collect !== 'off' && (message.key.fromMe || collect === 'all')) autoCapture(message.message).catch(() => {});

  if (jid.endsWith('@newsletter')) {
    if (!message.key.fromMe) handleChannelPost(rawSock, message, jid, currentSessionId(), getSettings().channelReactions?.[numericId(jid)]).catch((e) => console.error('Channel post handler failed:', e?.message || e));
    return;
  }
  if (jid.endsWith('@broadcast')) return;

  // view-once: remember incoming ones, and handle the owner's emoji reaction on them
  // anti-delete: somebody deleted a message -> the saved copy goes to the bot inbox; every other message is remembered
  if (getSettings().antiDelete === true && process.env.ANTI_DELETE !== '0') {
    const gone = revokedId(message);
    if (gone) { reportDeleted(rawSock, currentSessionId(), gone, inboxTargets(rawSock), message.key.participant || (message.key.fromMe ? '' : jid)).catch((e) => console.error('Anti-delete failed:', e?.message || e)); return; }
    rememberMessage(currentSessionId(), message, rawSock);
  }
  captureViewOnce(rawSock, message, jid);   // also the owner's own (a quoted view-once has no media data left, so it can only be saved when it arrives)
  // AUTO view-once: the moment a view-once message is saved it is sent to the bot inbox (no .vv / emoji needed)
  if (getSettings().autoViewOnce === true && process.env.AUTO_VV !== '0' && !message.key.fromMe) {
    const saved = getCaptured(message.key.id);
    if (saved && !saved.autoSent) {
      saved.autoSent = true;
      deliverViewOnce(rawSock, saved, inboxTargets(rawSock), footer)
        .then(() => console.log(`📥 [${currentSessionId()}] view-once sent to the bot inbox automatically.`))
        .catch((e) => console.error(`👁️ [${currentSessionId()}] auto view-once failed:`, e?.message || e));
    }
  }
  const reaction = unwrap(message.message)?.reactionMessage;
  if (reaction) { await handleReactionTrigger(rawSock, message, jid, reaction); return; }
  // Owner REPLIES (quotes) a saved view-once message with only an emoji -> the media goes to the bot inbox (same as .vv).
  if (await handleEmojiReplyTrigger(rawSock, message, jid)) return;

  const text = extractText(message);

  // Sticker react on ordinary messages (commands are handled further down, so they never get two).
  let stickered = false;
  const own = Boolean(message.key.fromMe);
  // A command, a button tap or an answer to a menu is not a "normal message": it keeps the emoji react.
  const pending = getState(sessionKey(message, jid));
  const isCommand = text.startsWith(config.prefix) || /^(menu|cmd|owner):[a-z]+$/i.test(text) ||
    Boolean(pending && (pending.kind === 'input' || (pending.kind === 'settings' && pending.step === 'text') || /^(\d+|yes|y|next|cancel|confirm|ok)$/i.test(text.trim())));
  if (!isCommand && isOrdinaryMessage(message.message)) {
    const self = isSelfChat(jid, own);
    if ((!own || self) && stickerAllowedHere(settings, jid, self, message.key.remoteJidAlt, own ? '' : message.key.participant, own ? '' : message.key.participantAlt) && stickerCount(currentSessionId(), settings.premiumStickerFrom) && mayReact(currentSessionId(), jid)) {
      stickered = true;
      sendPremiumSticker(sock, jid, { quoted: message, selfJid: selfJid(), sessionId: currentSessionId(), count: settings.premiumStickerCount, order: settings.premiumStickerOrder, style: settings.premiumStickerStyle, from: settings.premiumStickerFrom, onSent: (id) => remember(sentIds, id) }).catch(() => {});
    }
  }

  // .welcome greeting: once per person, on their first private message (text or media).
  if (/@(s\.whatsapp\.net|lid)$/.test(jid) && (text || getMediaMessage(message))) {
    const ids = expandIds([jid, message.key.remoteJidAlt].filter(Boolean));
    // a chat the owner started is marked too, so it is not greeted later
    if (firstContact(ids) && !message.key.fromMe) {
      await sock.sendMessage(jid, { text: getGreet().text }).catch((e) => console.error('Welcome message failed:', e?.message || e));
    }
  }

  // .newyear3: a first photo or a New Year wish gets the animation card.
  if (!message.key.fromMe && /@(s\.whatsapp\.net|lid)$/.test(jid) && !text.trim().startsWith(config.prefix) && await newYear3Reply(sock, message, text, Boolean(unwrap(message.message)?.imageMessage))) return;

  // .newyear: each person's first private message from 2027-01-01 (Sri Lanka) gets the animation.
  if (!newYear3Active() && !message.key.fromMe && /@(s\.whatsapp\.net|lid)$/.test(jid) && (text || getMediaMessage(message))) {
    newYearGreet(sock, message, expandIds([jid, message.key.remoteJidAlt].filter(Boolean)));
  }

  // .autoreply: private chats, other people's messages only; never while they are answering a menu.
  if (getSettings().autoReply === true && text && !message.key.fromMe && /@(s\.whatsapp\.net|lid)$/.test(jid) && !text.trim().startsWith(config.prefix) && !getState(sessionKey(message, jid))) {
    const answer = findReply(jid, text);
    if (answer) {
      await sock.sendMessage(jid, { text: answer }).catch((e) => console.error('Auto reply failed:', e?.message || e));
      return;   // the AI chat does not answer the same message again
    }
  }

  // .settings -> "Voice Call Audio" / "Video Call Video" was chosen: the next audio / video of the owner is saved
  const waitingKey = sessionKey(message, jid);
  const waiting = getState(waitingKey);
  if (waiting?.kind === 'settings' && waiting.step === 'media' && isOwner(message, jid) && !text.startsWith(config.prefix)) {
    const type = callMediaType(getMediaMessage(message));
    if (type) {
      const wantedType = waiting.key === 'callVideo' ? 'video' : 'audio';
      const ctx = { sock, jid, message, owner: true, key: waitingKey };
      if (type !== wantedType) { await say(ctx, `❌ That is not ${wantedType === 'audio' ? 'an audio' : 'a video'}. Send the *${wantedType}*, or *0* to go back.`); return; }
      clearState(waitingKey);
      await saveCallMedia(ctx, type);
      return;
    }
  }

  if (!text) return;
  const trimmed = text.trim();
  const fromMe = Boolean(message.key.fromMe);
  const owner = isOwner(message, jid);
  const key = sessionKey(message, jid);
  const ctx = { sock, jid, message, owner, key };

  // Anti-link: only deletes when the bot is admin and the sender is NOT an admin/owner.
  if (isGroup(jid) && !fromMe && !owner && getGroupSettings(jid).antilink && LINK_RE.test(text)) {
    try {
      const info = await groupInfo(rawSock, jid);
      const senderAdmin = senderCandidates(message, jid).some(n => info.admins.has(n));
      if (!senderAdmin && botIsAdmin(rawSock, info)) {
        const sender = message.key.participant || '';
        try { await sock.sendMessage(jid, { delete: message.key }); } catch {}
        try { await sock.sendMessage(jid, { text: `🚫 @${jidNum(sender) || 'user'} link removed.`, mentions: [sender] }); } catch {}
        return;
      }
    } catch {}
  }

  botStats.messages++;

  // ── work out what this message means ──
  const state = getState(key);
  let action = null;
  let input = '';
  const opts = {};
  let reactName = null;
  // Normal-chat AI: private chats only, never the owner's own messages to other people.
  const aiMode = getAiMode();
  const selfChat = isSelfChat(jid, fromMe);
  const chatEligible = (aiMode === 'chat' || aiMode === 'both') && (!isGroup(jid) || (settings.aiGroups && groupAiOk(jid))) && (!fromMe || selfChat) &&
    trimmed.length > 0 && trimmed.length <= 1500 && !/^\d+$/.test(trimmed) && !getMediaMessage(message);
  const prefix = config.prefix;
  const button = trimmed.match(/^(menu|cmd|owner):([a-z]+)$/i);

  if (trimmed.startsWith(prefix) && trimmed.length > prefix.length) {
    const parts = trimmed.slice(prefix.length).trim().split(/\s+/);
    let command = (parts.shift() || '').toLowerCase();
    command = ALIASES[command] || command;
    // The old one-word setting commands (.public, .autoreact on, .botname X ...) now run through .settings
    if (LEGACY_SETTING_COMMANDS.has(command) && command !== 'settings') { parts.unshift(command); command = 'settings'; }
    if (!COMMANDS.has(command)) return;
    action = command; input = parts.join(' ').trim();
    opts.raw = trimmed.slice(prefix.length).trim().replace(/^\S+\s*/, '');   // keeps line breaks (.welcome / .poll)
    console.log(`⌨️ [${currentSessionId()}] .${command} from=${senderCandidates(message, jid).join(',') || jid} owner=${owner} fromMe=${fromMe}`);
    clearState(key);
  } else if (button) {
    const kind = button[1].toLowerCase();
    const bid = button[2].toLowerCase();
    if (bid === 'ask') { action = 'ai'; opts.prompt = true; }
    else if (kind === 'menu' && CATEGORIES.has(bid)) action = bid;
    else if (COMMANDS.has(bid)) action = bid;
    else return;
    opts.fromMenu = true;
  } else if (state) {
    if (state.kind === 'yt-rights') { clearState(key); if (/^(yes|y|confirm|ok)$/i.test(trimmed)) { action = 'ytrights'; opts.downloadState = state.downloadState; opts.choice = state.choice; } else { await say(ctx, '❎ Download cancelled.'); return; }
    } else if (state.kind === 'input') {
      clearState(key);
      if (/^(0|cancel)$/i.test(trimmed)) { await say(ctx, '❎ Cancelled.'); return; }
      action = state.action; input = trimmed; opts.fromInput = true;
    } else if (state.kind === 'medialink' && /^\d+$/.test(trimmed)) {
      reactName = state.source;
    } else if (state.kind === 'wall' && /^(\d+|next)$/i.test(trimmed)) {
      reactName = state.source;
    } else if (state.kind === 'paper' && (state.step === 'search' || /^\d+$/.test(trimmed))) {
      reactName = 'paper';
    } else if (state.kind === 'status' && owner && /^(ok|next|back|\d[\d,\s-]*)$/i.test(trimmed)) {
      reactName = 'status';
    } else if (state.kind === 'settings' && owner && (state.step === 'text' || /^\d+$/.test(trimmed) || (state.step === 'media' && /^(reset|remove)$/i.test(trimmed)))) {
      reactName = 'settings';
    } else if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (state.kind === 'menu') {
        if (n === 0) action = 'menu';
        else {
          const item = MENUS[state.menu]?.[n - 1];
          if (!item) { await say(ctx, `❌ Invalid number. Reply with *1 - ${MENUS[state.menu].length}* (or *0* for the main menu).`); return; }
          if (item[0] === 'ask') { action = 'ai'; opts.prompt = true; } else action = item[0];
          opts.fromMenu = true;
        }
      } else if (state.kind === 'download') {
        reactName = 'choice';
      } else if (state.kind === 'search') {
        reactName = 'pick';
      } else if (state.kind === 'movie') {
        reactName = 'movie';
      } else if (state.kind === 'emojimix') {
        clearState(key);
        const item = EMOJI_CATEGORY_LIST[n - 1];
        if (!item) { await say(ctx, `❌ Invalid number. Reply with *1 - ${EMOJI_CATEGORY_LIST.length}*.`); return; }
        action = 'emojimix'; input = item.id; opts.fromMenu = true;
      }
    } else if (chatEligible) { action = 'ai'; input = trimmed; opts.chat = true; }
    else return;
  } else if (chatEligible) { action = 'ai'; input = trimmed; opts.chat = true; }
  else return;

  if (!allowed(settings, jid, owner, selfChat, action || reactName || '')) { console.log(`🚫 [${currentSessionId()}] "${action}" ignored: mode=${settings.mode} owner=${owner} sender=${senderCandidates(message, jid).join(',')}`); return; }
  if (ENV_OWNER_ONLY.has(action) && !isEnvOwner(message, jid)) { await say(ctx, '🔒 *Owner only command.*'); return; }
  if (mainOnlyBlocked(action)) { await say(ctx, '🔒 *This setting is shared by the whole server, so only the main bot owner can change it.*'); return; }
  if (action && OWNER_ONLY.has(action) && !owner) {
    await say(ctx, '🔒 *Owner only command.*');
    return;
  }

  // Presence + reaction are cosmetic: they go out in the background so the real work starts immediately (was: 2 extra round trips first).
  typing(sock, jid, settings, owner).catch(() => {});
  // Commands (and menu-number / download-choice replies) always get the normal emoji react, never a sticker.
  // "Premium Sticker React" is for normal messages only.
  if (!stickered && !opts.chat && !(action === 'save' && !selfChat) && (settings.autoReact || settings.premiumSticker)) {
    react(sock, jid, message.key, reactionFor(reactName || action, settings)).catch(() => {});
  }

  try {
    await loadBotImage();   // this number's own logo
    if (state?.kind === 'medialink' && reactName === state.source && !action) return void await handleMediaChoice(ctx, state, Number(trimmed));
    if (state?.kind === 'wall' && reactName === state.source && !action) return void await handleWallpaperChoice(ctx, state, /^next$/i.test(trimmed) ? 11 : Number(trimmed));
    if (reactName === 'choice') return await handleDownloadChoice(ctx, state, Number(trimmed));
    if (reactName === 'movie') return void await handleMovieChoice(ctx, state, Number(trimmed));
    if (reactName === 'paper') return void await paper.handlePaperReply(ctx, state, trimmed);
    if (reactName === 'status') return void await handleStatusReply(ctx, state, trimmed);
    if (reactName === 'settings') return void await settingsCmd.handleSettingsReply(ctx, state, trimmed);
    if (reactName === 'pick') {
      const r = state.results[Number(trimmed) - 1];
      if (!r) return void await say(ctx, `❌ Reply with a number from *1* to *${state.results.length}*.`);
      clearState(key);
      return void await say(ctx, `🔎 *${r.title}*\n\n${r.url}\n\n${footer}`);
    }
    await runAction(ctx, action, input, opts);
  } catch (error) {
    console.error(`❌ Command "${action}" failed:`, error?.stack || error);
    try { await say(ctx, `❌ Something went wrong. Please try again.\n\n${String(error?.message || '').slice(0, 200)}`); } catch {}
  }
}

