// .newyear3 : animated card with the song + Sinhala / English / Singlish wish.
// Send to yourself, a number or a group link (before midnight it is scheduled), and reply to first photos and New Year wishes.
import { readFileSync } from 'fs';
import { readStore, writeStore } from './store.js';
import { currentSessionId, runInSession } from './session-context.js';
import { getSettings, updateSettings } from './settings.js';
import { sendCard, parseCardInput } from './cards.js';
import { askBare } from './ai.js';
import { isNewYearWish } from './wish-detect.js';

// Sri Lanka time. Scheduled sends and auto replies start here.
export const NY3_START = Date.parse('2027-01-01T00:00:00+05:30');
export const NY3_END = Date.parse('2027-01-04T00:00:00+05:30');

const FALLBACK = `🇱🇰 ලැබුවා වූ 2027 නව වසර ඔබට සතුට, සෞභාග්‍යය පිරි සුබ වසරක් වේවා!
🇬🇧 Happy New Year 2027! May your year be full of joy and success.
💬 Suba aluth awuruddak wewa! Oyage hama heenayak ma saban wewa.`;

const store = () => `newyear3_${currentSessionId()}`;
const get = () => { const s = readStore(store(), {}); return { jobs: Object.values(s.jobs || {}), seen: Object.values(s.seen || {}) }; };
const set = (patch) => writeStore(store(), { ...get(), ...patch });

// Order: the animation card (song inside), then the song as audio for phones where the card stays silent.
export async function sendNewYear3(sock, jid, name = '') {
  if (!(await sendCard(sock, jid, 'newyear3', name))) return false;
  try {
    const audio = readFileSync(new URL('../public/cards/newyear3.m4a', import.meta.url));
    await sock.sendMessage(jid, { audio, mimetype: 'audio/mp4' });
  } catch (e) { console.error('NewYear3 audio failed:', e?.message || e); }
  return true;
}

/* ───────── auto reply (private chats) ───────── */
export const newYear3Active = () => { const s = getSettings(); return s.newYear3Photo === true || s.newYear3Text === true; };

// One card per chat.
function replyOnce(sock, jid) {
  const { seen } = get();
  if (seen.includes(jid)) return false;
  set({ seen: [...seen, jid].slice(-5000) });
  const undo = () => set({ seen: get().seen.filter((x) => x !== jid) });
  sendNewYear3(sock, jid).then((ok) => { if (!ok) undo(); }).catch((e) => { undo(); console.error('NewYear3 reply failed:', e?.message || e); });
  return true;
}

// The same AI as .ai decides about wishes the word check does not know.
export async function aiSaysWish(text, ask = askBare) {
  try {
    const out = await ask(`Is the message below a New Year greeting or wish sent to the reader? It may be Sinhala, English or Singlish, with spelling mistakes. A question or plan about New Year is not a wish. Answer with one word: YES or NO.\nMessage: ${JSON.stringify(text)}`);
    return /^\W*yes\b/i.test(String(out));
  } catch (e) { console.error('NewYear3 AI check failed:', e?.message || e); return false; }
}

// Wait for the AI classification before the normal chat AI handles this message.
// This prevents the bot from asking the user whether the message is a New Year wish.
export async function newYear3Reply(sock, message, text, isPhoto, now = Date.now()) {
  if (now < NY3_START || now >= NY3_END) return false;
  const s = getSettings();
  const jid = message.key.remoteJid;
  if (isPhoto && s.newYear3Photo === true && replyOnce(sock, jid)) return true;
  const body = String(text || '').trim();
  if (s.newYear3Text !== true || !body || body.length > 250 || get().seen.includes(jid)) return false;

  // Fast local detection first; use AI for messages that need meaning/context.
  if (isNewYearWish(body)) {
    replyOnce(sock, jid);
    return true;
  }
  const yes = await aiSaysWish(body);
  if (yes) replyOnce(sock, jid);

  // Do not pass unrelated messages to the normal chat AI while New Year 3
  // text auto-reply is enabled. Non-wish messages are silently ignored.
  return true;
}

/* ───────── command ───────── */
// Returns the group jid of an invite link. The bot joins the group if it is not a member.
async function groupFromLink(sock, code) {
  const info = await sock.groupGetInviteInfo(code);
  const mine = await sock.groupFetchAllParticipating();
  if (!mine[info.id] && !(await sock.groupAcceptInvite(code))) throw new Error('Group ekata join wenna bari una (admin approval one wenna puluwan).');
  return info.id;
}

const HELP = () => `🎆 *NEW YEAR 3*\n\nPalaweni photo: *${getSettings().newYear3Photo ? 'ON ✅' : 'OFF ❌'}*\nWish msg: *${getSettings().newYear3Text ? 'ON ✅' : 'OFF ❌'}*\nSchedule: ${get().jobs.length}\n\n*.newyear3 test* – dan balanna\n*.newyear3 me* – mage number ekata\n*.newyear3 0771234567 Kasun* – number ekakata\n*.newyear3 <group link>* – group ekakata\n*.newyear3 photo on* / *off*\n*.newyear3 text on* / *off*\n*.newyear3 on* / *off* – dekama\n*.newyear3 cancel* – schedule ain karanna\n\n⏰ Jan 1, 00:00 (Lanka) kalin demmoth e welawata auto yanawa.`;

export async function runNewYear3(sock, jid, input, quoted, selfJid, now = Date.now()) {
  const say = (text) => sock.sendMessage(jid, { text }, { quoted });
  const raw = String(input || '').trim();
  const cmd = raw.toLowerCase();
  if (!raw) return say(HELP());
  const toggle = cmd.match(/^(?:(photo|text)\s+)?(on|off)$/);
  if (toggle) {
    const [, what, state] = toggle;
    const on = state === 'on';
    updateSettings({ ...(what !== 'text' && { newYear3Photo: on }), ...(what !== 'photo' && { newYear3Text: on }) });
    return say(`🎆 *.newyear3* ${what || 'photo + text'}: *${on ? 'ON ✅' : 'OFF ❌'}*`);
  }
  if (cmd === 'cancel') { set({ jobs: [] }); return say('🗑️ Schedule okkoma ain kala.'); }
  if (cmd === 'test') return sendNewYear3(sock, jid);
  if (now >= NY3_END) return say('❌ New Year kalaya iwarai.');

  let to = '', name = '';
  const link = raw.match(/(?:https?:\/\/)?chat\.whatsapp\.com\/([A-Za-z0-9]+)\S*/i);
  try {
    if (link) { to = await groupFromLink(sock, link[1]); name = raw.replace(link[0], '').trim().slice(0, 30); }
    else if (/^me\b/i.test(raw)) { to = `${String(selfJid || '').split('@')[0].split(':')[0]}@s.whatsapp.net`; name = raw.slice(2).trim().slice(0, 30); }
    else {
      // "<number> [name]" or "[name] <number>"
      const first = raw.match(/^(\+?\d[\d\s()-]{7,}\d)\s+(\D.*)$/);
      const p = parseCardInput(first ? `${first[2]} ${first[1]}` : raw);
      if (p.number.length < 10) return say('❌ Number eka ho group link eka waradiyi.\n\n' + HELP());
      to = `${p.number}@s.whatsapp.net`; name = p.name;
    }
  } catch (e) { return say(`❌ ${e?.message || e}`); }

  if (now < NY3_START) {
    set({ jobs: [...get().jobs.filter((j) => j.to !== to), { to, name, tries: 0 }].slice(-10) });
    return say('✅ Schedule kala. Jan 1, 00:00 (Lanka welawa) yanawa.');
  }
  return say((await sendNewYear3(sock, to, name)) ? '✅ Yawwa.' : '❌ Yawanna bari una.');
}

/* ───────── scheduler ───────── */
const busy = new Set();
async function runDue(sock, now = Date.now()) {
  const { jobs } = get();
  if (!jobs.length || now < NY3_START) return;
  if (now >= NY3_END) return set({ jobs: [] });
  const session = currentSessionId();
  if (busy.has(session)) return;
  busy.add(session);
  try {
    for (const job of jobs) {   // one at a time
      const ok = await sendNewYear3(sock, job.to, job.name);
      const rest = get().jobs.filter((j) => j.to !== job.to);
      set({ jobs: ok || job.tries >= 4 ? rest : [...rest, { ...job, tries: job.tries + 1 }] });
    }
  } finally { busy.delete(session); }
}

let started = false;
export function startNewYear3Scheduler(getSockets, wrap) {
  if (started) return;
  started = true;
  setInterval(() => {
    for (const { id, sock } of getSockets()) {
      runInSession({ id, ownerJid: () => '' }, () => runDue(wrap(sock, null))).catch((e) => console.error('NewYear3 scheduler failed:', e?.message || e));
    }
  }, 5000).unref?.();
}
