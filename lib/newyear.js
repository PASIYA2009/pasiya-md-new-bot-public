// .newyear : (1) a one-time New Year animation as the reply to each person's first private message
//            (2) up to 10 scheduled animations to chosen numbers.
// Stored per linked number: newyear_<sessionId> = { seen: [], jobs: [] }. Auto reply on/off = the newYearOn setting.
import { readStore, writeStore } from './store.js';
import { currentSessionId, runInSession } from './session-context.js';
import { encKey } from './firebase.js';
import { getSettings, updateSettings } from './settings.js';
import { sendCard, parseCardInput } from './cards.js';

// Sri Lanka time (+05:30). To change the dates, edit these two lines.
export const NY_START = Date.parse('2027-01-01T00:00:00+05:30');
export const NY_END = Date.parse('2027-01-04T00:00:00+05:30');   // Jan 3 is the last day (stops at midnight after it)
export const MAX_JOBS = 10;
const MAX_SEEN = 5000;

const store = () => `newyear_${currentSessionId()}`;
const list = (v) => (Array.isArray(v) ? v : Object.values(v || {}));
const get = () => { const s = readStore(store(), {}); return { seen: list(s.seen), jobs: list(s.jobs) }; };
const set = (patch) => writeStore(store(), { ...get(), ...patch });
const keysOf = (ids) => [...new Set(ids.map((i) => encKey(String(i))))];
const markSeen = (ids) => set({ seen: [...new Set([...get().seen, ...keysOf(ids)])].slice(-MAX_SEEN) });
const unmarkSeen = (ids) => { const k = new Set(keysOf(ids)); set({ seen: get().seen.filter((x) => !k.has(x)) }); };

/* ───────── animation ───────── */
const FONT = {
  A:['█▀█','█▀█','███','█ █','█ █'], E:['███','█  ','███','█  ','███'], H:['█ █','█ █','███','█ █','█ █'],
  N:['█ █','███','███','███','█ █'], P:['███','█ █','███','█  ','█  '], R:['███','█ █','███','█ █','█ █'],
  W:['█ █','█ █','███','███','█ █'], Y:['█ █','█ █',' █ ',' █ ',' █ '],
  '0':['███','█ █','█ █','█ █','███'], '1':[' █ ','██ ',' █ ',' █ ','███'], '2':['███','  █','███','█  ','███'],
  '3':['███','  █','███','  █','███'], '7':['███','  █','  █','  █','  █']
};
const W = 19, H = 17, OFF = '░';
const center = (line) => { const l = Math.floor((W - line.length) / 2); return OFF.repeat(l) + line + OFF.repeat(W - l - line.length); };
const screen = (rows) => { const t = Math.floor((H - rows.length) / 2); return Array.from({ length: H }, (_, i) => center(rows[i - t] || '')); };
const word = (v) => Array.from({ length: 5 }, (_, r) => [...v].map((c) => FONT[c][r]).join(' ').replace(/ /g, OFF));
const stack = (words) => screen(words.flatMap((w, i) => (i ? [''] : []).concat(word(w))));

function buildFrames() {
  const frames = [];
  const add = (rows, title = '🎆') => frames.push({ rows, title });
  for (const n of ['3', '2', '1']) add(stack([n]), '⏳');
  const rocket = (y) => Array.from({ length: H }, (_, i) => center(i === y ? '▲' : (i === y + 1 || i === y + 2) ? '│' : ''));
  for (const y of [13, 9, 5]) add(rocket(y), '🚀');
  const burst1 = screen(['█░█░█', '░███░', '█████', '░███░', '█░█░█']);
  const burst2 = screen(['█░░░█░░░█', '░█░░█░░█░', '░░█░░░█░░', '░░░░░░░░░', '██░░░░░██', '░░░░░░░░░', '░░█░░░█░░', '░█░░█░░█░', '█░░░█░░░█']);
  add(burst1, '✨'); add(burst2, '🎆');
  const year = stack(['2027']);
  add(year, '🎉'); add(burst2, '🎇'); add(year, '🎉');
  const hny = stack(['HAPPY', 'NEW', 'YEAR']);
  for (const n of [5, 11, 17]) add(hny.map((r, i) => (i < n ? r : OFF.repeat(W))), '🎊');
  for (const x of [0, 7, 14, 21, 27]) add(hny.map((r, y) => [...r].map((c, i) => (c !== OFF && Math.abs(i + y / 2 - x) < 2.5 ? '▓' : c)).join('')), '✨');
  add(burst2, '🎆'); add(hny, '🎊');
  return frames;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Loading bar ➜ animation, all in ONE message. false = nothing could be sent.
export async function sendNewYear(sock, jid, name = '', quoted = undefined) {
  const frames = buildFrames();
  const loading = (p) => { const f = Math.round(p * 17 / 100); return `🎆 *Loading 2027...* ${p}%\n\`\`\`\n${'█'.repeat(f)}${'░'.repeat(17 - f)}\n\`\`\``; };
  let msg;
  try { msg = await sock.sendMessage(jid, { text: loading(0) }, { quoted }); }
  catch (e) { console.error('NewYear send failed:', e?.message || e); return false; }
  try {
    for (let p = 20; p <= 100; p += 20) { await wait(400); await sock.sendMessage(jid, { text: loading(p), edit: msg.key }); }
    for (let i = 0; i < frames.length; i++) {
      await wait(550);
      const { rows, title } = frames[i];
      const end = i === frames.length - 1;
      const text = `${title} ♡ ${title}\n\`\`\`\n${rows.join('\n')}\n\`\`\`${end ? `\n🎉 *Happy New Year 2027${name ? ` ${name}` : ''}!* 🎉\nසුබ අලුත් අවුරුද්දක් වේවා! 💖` : ''}`;
      await sock.sendMessage(jid, { text, edit: msg.key });
    }
  } catch (e) { console.error('NewYear animation stopped:', e?.message || e); }
  return true;
}

/* ───────── auto reply to the first message ───────── */
// Call for private messages from OTHER people. Does not block: commands / auto reply keep working.
export function newYearGreet(sock, message, ids, now = Date.now()) {
  const s = getSettings();
  if ((s.newYearOn !== true && s.newYear2On !== true) || now < NY_START || now >= NY_END) return false;
  const seen = new Set(get().seen);
  if (keysOf(ids).some((k) => seen.has(k))) return false;
  markSeen(ids);   // marked before sending, so two quick messages get only one animation
  // newyear2 (HTML card) wins when both are on, so a person never gets two
  const jid = message.key.remoteJid;
  (s.newYear2On === true ? sendCard(sock, jid, 'newyear2') : sendNewYear(sock, jid, '', message)).then((ok) => { if (!ok) unmarkSeen(ids); });
  return true;
}

/* ───────── scheduled messages ───────── */
const fmt = (at) => new Date(at + 5.5 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');

const toNumber = (raw) => {
  let d = String(raw).replace(/\D/g, '');
  if (/^0\d{9}$/.test(d)) d = `94${d.slice(1)}`;   // 07XXXXXXXX ➜ 947XXXXXXXX
  return /^[1-9]\d{9,14}$/.test(d) ? d : '';
};

// "<number> <YYYY-MM-DD> <HH:MM> [name]"
export function parseJob(input, now = Date.now()) {
  const m = String(input).trim().match(/^(\+?[\d\s()-]{8,}?)\s+(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\s+(\d{1,2})[:.](\d{2})(?:\s*([ap]m)\b)?\s*(.*)$/i);
  if (!m) return { error: 'Format eka waradiyi.\n*.newyear 0771234567 2027-01-01 00:00 Kasun*' };
  const [, num, y, mo, d, h, mi, ap, name] = m;
  let hour = Number(h);
  if (ap) { if (hour < 1 || hour > 12) return { error: 'Welawa waradiyi.' }; hour = (hour % 12) + (/pm/i.test(ap) ? 12 : 0); }
  const pad = (v) => String(v).padStart(2, '0');
  const stamp = `${y}-${pad(mo)}-${pad(d)} ${pad(hour)}:${mi}`;
  const at = Date.parse(`${stamp.replace(' ', 'T')}:00+05:30`);
  if (!Number.isFinite(at) || fmt(at) !== stamp) return { error: 'Date eka ho welawa waradiyi.' };
  const number = toNumber(num);
  if (!number) return { error: 'Number eka waradiyi.' };
  if (at <= now) return { error: 'E welawa dan pahu wela.' };
  if (at >= NY_END) return { error: 'Janawari 3 ta passe schedule karanna baa.' };
  return { job: { number, at, name: String(name || '').replace(/[\u0000-\u001f*_~`]/g, '').trim().slice(0, 30) } };
}

export async function runNewYear(sock, jid, input, quoted, now = Date.now()) {
  const say = (text) => sock.sendMessage(jid, { text }, { quoted });
  const [first = '', second] = String(input || '').trim().split(/\s+/);
  const cmd = first.toLowerCase();
  const jobs = get().jobs.sort((a, b) => a.at - b.at);

  if (cmd === 'test') return sendNewYear(sock, jid, '', quoted);
  if (cmd === 'list') return say(jobs.length ? `📅 *Scheduled (${jobs.length}/${MAX_JOBS})*\n\n${jobs.map((j, i) => `${i + 1}. ${j.number} ➜ ${fmt(j.at)} ${j.name}`).join('\n')}` : '📅 Schedule karapu number naa.');
  if (cmd === 'del') {
    const gone = jobs[Number(second) - 1];
    if (!gone) return say('❌ *.newyear list* eken number eka balala *.newyear del 1* wage denna.');
    set({ jobs: jobs.filter((j) => j !== gone) });
    return say(`🗑️ ${gone.number} ain kala.`);
  }
  if (!cmd) {
    return say(`🎆 *NEW YEAR 2027*\n\nAuto reply: *${getSettings().newYearOn ? 'ON ✅' : 'OFF ❌'}*\nSchedule: ${jobs.length}/${MAX_JOBS}\n\n*.settings newyear on* / *off*\n*.newyear test*\n*.newyear 0771234567 2027-01-01 00:00 Kasun*\n*.newyear list*\n*.newyear del 1*`);
  }
  const r = parseJob(input, now);
  if (r.error) return say(`❌ ${r.error}`);
  if (jobs.length >= MAX_JOBS) return say(`❌ Uparima number ${MAX_JOBS} yi. *.newyear del* walin ekak ain karanna.`);
  set({ jobs: [...jobs, { ...r.job, id: `${now}-${Math.random().toString(36).slice(2, 7)}`, tries: 0 }] });
  return say(`✅ ${r.job.number} ta *${fmt(r.job.at)}* (Lanka welawa) yawanawa.`);
}

// .newyear2 on | off | test [name] | [name] <number>
export async function runNewYear2(sock, jid, input, quoted) {
  const say = (text) => sock.sendMessage(jid, { text }, { quoted });
  const raw = String(input || '').trim();
  const [first = ''] = raw.toLowerCase().split(/\s+/);
  if (first === 'on' || first === 'off') {
    updateSettings({ newYear2On: first === 'on' });
    return say(`🎆 *.newyear2* auto reply: *${first === 'on' ? 'ON ✅' : 'OFF ❌'}*${first === 'on' ? '\n2027 Jan 1 - 3 athara palaweni msg ekata card eka yanawa.' : ''}`);
  }
  if (!raw) return say(`🎆 *NEW YEAR 2027 CARD*\n\nAuto reply: *${getSettings().newYear2On ? 'ON ✅' : 'OFF ❌'}*\n\n*.newyear2 on* / *off*\n*.newyear2 test*\n*.newyear2 Kasun*\n*.newyear2 Kasun 0771234567*`);
  const { name, number } = parseCardInput(first === 'test' ? raw.slice(4) : raw);
  const to = number ? `${number}@s.whatsapp.net` : jid;
  const ok = await sendCard(sock, to, 'newyear2', name);
  if (!ok) return say('❌ Card eka yawanna bari una. Number eka check karanna.');
  if (to !== jid) return say(`✅ ${number} ta yawwa.`);
}

const busy = new Set();

// Sends every due job of the current session. A bot that was offline sends late, but never after NY_END.
export async function runDueJobs(sock, now = Date.now()) {
  const jobs = get().jobs;
  if (!jobs.length) return;
  if (now >= NY_END) return set({ jobs: [] });
  for (const job of jobs.filter((j) => j.at <= now)) {
    const key = `${currentSessionId()}:${job.id}`;
    if (busy.has(key)) continue;
    busy.add(key);
    const jid = `${job.number}@s.whatsapp.net`;
    sendNewYear(sock, jid, job.name).then((ok) => {
      if (ok) { markSeen([jid]); set({ jobs: get().jobs.filter((j) => j.id !== job.id) }); }
      else set({ jobs: get().jobs.map((j) => (j.id === job.id ? { ...j, tries: (j.tries || 0) + 1 } : j)).filter((j) => (j.tries || 0) < 5) });
    }).finally(() => busy.delete(key));
  }
}

let started = false;
export function startNewYearScheduler(getSockets, wrap) {
  if (started) return;
  started = true;
  setInterval(() => {
    for (const { id, sock } of getSockets()) {
      runInSession({ id, ownerJid: () => '' }, () => runDueJobs(wrap(sock, null))).catch((e) => console.error('NewYear scheduler failed:', e?.message || e));
    }
  }, 5000).unref?.();
}
