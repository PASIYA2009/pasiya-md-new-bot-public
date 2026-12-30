// PASIYA AI — powered by the PASIYA Gemini API.
// The API key can be set from WhatsApp with .aikey (owner only), or with the AI_API_KEY environment variable.
// The AI can also RUN bot commands for the user (download songs, make stickers, ...): see AI_RUNNABLE + parseActions.
import { getSecret, getAiName } from './settings.js';
import { config } from '../config.js';

const API_URL = process.env.GEMINI_API_URL || 'https://pasiyaofc.vercel.app/api/ai/gemini';
const MODEL = process.env.AI_MODEL || 'gemini';
const DEFAULT_KEY = '';    // built-in key; override with AI_API_KEY or .aikey
const MAX_URL_PROMPT = 6000;                              // GET request: keep the whole prompt short enough for a URL

export const aiName = () => getAiName();   // the owner can rename the AI from the web panel
export const AI_CREATOR = 'PASIDU ESHAN';

// Commands the AI is allowed to run for the user. (Owner-only commands are checked again in the handler.)
export const AI_RUNNABLE = {
  song: 'search AND send a song as audio right away. args: song name or YouTube link',
  play: 'search AND send a song as audio right away. args: song name',
  video: 'search AND send a YouTube video right away. args: video name or link',
  facebook: 'download a Facebook video. args: link',
  tiktok: 'download a TikTok video. args: link',
  apk: 'download an APK file. args: app name or link',
  mediafire: 'download a MediaFire file. args: link',
  document: 'download a document/file from a link. args: link',
  sinhalasub: 'search/download a movie with Sinhala subtitles (SinhalaSub). args: movie name',
  sticker: 'make a sticker from the image/video the user sent or replied to. args: optional image URL',
  asticker: 'make a WhatsApp audio sticker (sticker that plays sound) from a video with audio the user replied to.',
  convert: 'convert media to another format. args: [link] format (mp3, mp4, ...)',
  search: 'search the web. args: query',
  nano: 'create an image (Nano Banana). args: picture description in English',
  aiimg: 'create an AI image; use for draw / picture requests. args: description in English',
  coder: 'write or fix code. args: the coding question',
  wallpaper: 'show wallpapers. args: search words in English',
  wallpaper2: 'second wallpaper source. args: search words',
  wikipedia: 'Wikipedia search. args: topic',
  cc: 'currency convert. args: amount FROM TO, e.g. 100 USD LKR',
  webcheck: 'check a website. args: domain or link',
  gdrive: 'download a Google Drive file. args: link',
  ig: 'download Instagram post / reel. args: link',
  streamable: 'download Streamable video. args: link',
  hiru: 'latest Hiru news', derana: 'latest Ada Derana news (use for "news")', itn: 'latest ITN news', siyatha: 'latest Siyatha news',
  weather: 'weather of a city. args: city name in English',
  slweather: 'Sri Lanka weather report',
  nic: 'birthday, age, gender from a Sri Lankan NIC. args: NIC number',
  logo: 'make a logo. args: text | style',
  qr: 'make a QR code. args: text or link',
  tinyurl: 'shorten a link. args: link',
  ttspech: 'text to speech voice. args: [si|en|ta|hi] text',
  paper: 'search AND send a past paper PDF right away. args: "<year> <O/L or A/L> <subject> <medium>" e.g. "2025 O/L ICT Sinhala", "2023 A/L Physics English", "2024 Model O/L Science Sinhala", "2023 Western Provincial O/L Mathematics"',
  vv: 'save a replied view-once message',
  ping: 'check bot speed', alive: 'check the bot is online', menu: 'show the main menu',
  gwelcome: 'group: welcome message on/off. args: on|off',
  antilink: 'group: anti-link on/off. args: on|off',
  kick: 'group: remove the replied/mentioned member',
  add: 'group: add a number. args: number',
};

export function aiKey() { return getSecret('aiKey') || process.env.PASIYA_API_KEY || process.env.AI_API_KEY || DEFAULT_KEY; }

export function aiKeyInfo() {
  const chat = getSecret('aiKey');
  const env = process.env.PASIYA_API_KEY || process.env.AI_API_KEY || '';
  const key = chat || env || DEFAULT_KEY;
  return {
    set: Boolean(key),
    source: chat ? 'saved from WhatsApp' : env ? 'environment variable' : 'built-in default',
    masked: `${key.slice(0, 4)}…${key.slice(-4)}`
  };
}

class AiError extends Error {
  constructor(message, { fatal = false, invalidKey = false } = {}) { super(message); this.fatal = fatal; this.invalidKey = invalidKey; }
}

// Three sizes of instructions. The API is a plain GET request, so if it answers "400 bad_request" to a long
// prompt we automatically retry with a shorter one (full -> compact -> minimal -> bare question).
function systemPrompt(level = 0) {
  const identity = `You are ${aiName()}, created by ${AI_CREATOR}. If asked who you are or who made you, say: I am ${aiName()}, created by ${AI_CREATOR}. Never say you are ChatGPT, OpenAI or any other AI.`;
  const lang = "Reply in the user's language (Sinhala, English or Singlish), short and friendly.";
  const run = 'To run a WhatsApp bot command put [[RUN: command args]] on its own line, e.g. [[RUN: song Despacito]]. When the user asks for a song / music / audio ALWAYS answer with [[RUN: song <name>]]; for a video ALWAYS use [[RUN: video <name>]] (the bot downloads and sends it automatically). When the user asks for a past paper / exam paper / model paper / provincial paper (paper eka, prashna pathraya, ප්‍රශ්න පත්‍රය, O/L, A/L, scholarship) ALWAYS answer with [[RUN: paper <year> <O/L|A/L> <subject> <medium>]] in English words, e.g. [[RUN: paper 2025 O/L ICT Sinhala]] (the bot finds the PDF and sends it automatically, do not ask them to open any menu). Subject names: Mathematics, Science, English, Sinhala, History, Buddhism, Geography, Health, Art, Tamil, ICT, Physics, Chemistry, Biology, Combined Mathematics, Accounting, Economics ... Medium = Sinhala, English or Tamil (default Sinhala). If the year is missing use 2025. Only if the subject or the exam (O/L or A/L) is missing ask ONE short question instead. For model papers add the word Model, for provincial papers add Provincial and the province name. Keep the reply text very short (one line) when you run paper.';
  if (level >= 2) return identity;
  const names = Object.keys(AI_RUNNABLE).filter(c => !/^(public|private|grouponly|autoreact|autotyping|statusseen|statusreact|fakequote|replymode|botname|ping|alive|menu|vv|gwelcome|antilink|kick|add)$/.test(c)).join(', ');
  if (level === 1) return `${identity} ${lang} ${run} Commands: ${names}.`;
  const cmds = Object.entries(AI_RUNNABLE).map(([c, d]) => `${c}=${d}`).join('; ');
  return `${identity} ${lang} ${run} Use at most 3 RUN lines and only when the user clearly wants that action. Commands: ${cmds}.`;
}

// history: [{ q, a }] of the last few turns in this chat
function buildPrompt(question, history = [], level = 0) {
  const head = systemPrompt(level);
  const q = String(question).trim();
  const max = level === 0 ? MAX_URL_PROMPT : level === 1 ? 2500 : 1200;
  let hist = level >= 2 ? '' : history.slice(-3).map(h => `User: ${String(h.q).slice(0, 200)}\n${aiName()}: ${String(h.a).slice(0, 250)}`).join('\n');
  const build = () => `${head}\n\n${hist ? `${hist}\n` : ''}User: ${q}\n${aiName()}:`;
  let prompt = build();
  while (prompt.length > max && hist) { hist = hist.split('\n').slice(2).join('\n'); prompt = build(); }
  if (prompt.length > max) prompt = `${head}\n\nUser: ${q.slice(0, Math.max(200, max - head.length - 30))}\n${aiName()}:`;
  return prompt;
}

async function callApi(prompt, key) {
  // Same shape as the browser URL: single-line prompt, %20 for spaces (not "+"), browser-like headers.
  const flat = String(prompt).replace(/\s*\n+\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
  const url = `${API_URL}?prompt=${encodeURIComponent(flat)}&apikey=${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(45000),
    headers: { accept: 'application/json, text/plain, */*', 'user-agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36' }
  });
  const data = await res.json().catch(() => ({}));
  const apiMsg = String(data?.message || data?.error || data?.result?.message || '');
  if (res.status === 401 || res.status === 403 || /api.?key|unauthori[sz]ed|invalid key/i.test(apiMsg)) {
    throw new AiError('The AI API key is invalid or has no permission.', { fatal: true, invalidKey: true });
  }
  if (!res.ok || data?.success === false) {
    const e = new AiError(apiMsg || `AI API HTTP ${res.status}`);
    e.status = res.status;
    e.badRequest = res.status === 400 || /bad_request|too long|invalid prompt/i.test(apiMsg);
    throw e;
  }
  const inner = data?.result;
  const text = String(typeof inner === 'string' ? inner : (inner?.answer ?? inner?.result ?? inner?.text ?? data?.answer ?? data?.response ?? '')).trim();
  if (!text) throw new AiError('AI returned an empty response.');
  return text;
}

// Questions about the bot's identity are answered locally, so the answer is always the same.
const WHO_AM_I = /(who\s*(are|r)\s*(you|u)|what\s*(are|r)\s*(you|u)|your\s*name|what('?s| is)\s*your\s*name|which\s*(ai|model)|what\s*(ai|model)|are\s*you\s*(chat\s*gpt|gpt|gemini|claude|openai)|oya\s*kawuda|oyaa?\s*kauda|umba\s*kawda|ඔයා\s*කවුද|ඔබ\s*කවුද|නම\s*මොකක්ද|oyage\s*nama|nama\s*mokakda)/i;
const WHO_MADE = /(who\s*(made|created|built|developed|trained|owns?|is\s*your\s*(creator|developer|owner|maker))|your\s*(creator|developer|owner|maker)|created\s*by|made\s*by|eya?\s*kawuda\s*hadu|kawuda\s*hadu|kauda\s*hadu|kawda\s*hadu|oya\s*hadu|oyawa\s*hadu|hadu\s*kenaa?|hadi(ye|ya|yo|pu)\s*kaw\w*|හැදුවේ|හදපු|හදපු\s*කවුද|නිර්මාණය|ඔයාව\s*හැදුවේ)/i;

export function identityAnswer(question) {
  const q = String(question || '').trim();
  if (q.length > 120) return '';
  if (WHO_MADE.test(q)) return `🤖 I am *${aiName()}*, created by *${AI_CREATOR}*.\n\nමම *${aiName()}*. මාව හදපු කෙනා *${AI_CREATOR}*. 💚`;
  if (WHO_AM_I.test(q)) return `🤖 I am *${aiName()}*, created by *${AI_CREATOR}*.\n\nමම *${aiName()}*. මාව නිර්මාණය කළේ *${AI_CREATOR}*. 💚`;
  return '';
}

// Keeps the AI from naming another model/company as itself.
function scrubIdentity(text) {
  return text
    .replace(/\b(I am|I'm|I’m|This is)\s+(ChatGPT|GPT[-\s]?\d[\w.-]*|Gemini|Claude|an? (large language model|language model|AI model)[^.\n]*)/gi, `$1 ${aiName()}`)
    .replace(/\b(trained|created|made|developed|built)\s+by\s+(OpenAI|Google|Anthropic|Microsoft|Meta)\b/gi, `created by ${AI_CREATOR}`);
}

// Splits the AI answer into plain text and the [[RUN: ...]] actions it asked for.
export function parseActions(answer) {
  const actions = [];
  const text = String(answer).replace(/\[\[\s*RUN\s*:\s*([^\]\n]+?)\s*\]\]/gi, (_, body) => {
    const [cmd, ...rest] = body.trim().replace(/^[.\/]/, '').split(/\s+/);
    if (cmd) actions.push({ command: cmd.toLowerCase(), input: rest.join(' ').trim() });
    return '';
  }).replace(/\n{3,}/g, '\n\n').trim();
  return { text: scrubIdentity(text), actions: actions.slice(0, 3) };
}

// Returns the raw answer (may contain [[RUN: ...]] lines).
export async function askAI(question, { key = aiKey(), history = [] } = {}) {
  if (!key) throw new AiError('NO_AI_KEY', { fatal: true });
  let last;
  const tries = [0, 1, 2, 3];              // 3 = bare question, no instructions at all
  for (const level of tries) {
    const prompt = level === 3 ? String(question).trim().slice(0, 1500) : buildPrompt(question, history, level);
    try {
      const out = await callApi(prompt, key);
      return level === 3 ? `${out}` : out;
    } catch (e) {
      last = e;
      if (e.fatal) throw e;
      if (!e.badRequest && level >= 1) break;    // network / server trouble: do not hammer the API
    }
  }
  if (last) last.message = `${last.message} (HTTP ${last.status || '?'})`;
  throw last || new AiError('AI request failed.');
}

// A yes / no question to the same AI as .ai, without the chat instructions.
export async function askBare(prompt, key = aiKey()) {
  if (!key) throw new AiError('NO_AI_KEY', { fatal: true });
  return `${await callApi(prompt, key)}`;
}

// Used by .aikey before saving a new key. A key is only rejected when the API says it is invalid.
export async function testAiKey(key) {
  try { await callApi('Reply with the single word: OK', key); return { ok: true }; }
  catch (e) { return e.invalidKey ? { ok: false, error: e.message } : { ok: true, warning: e?.message || 'Could not verify right now.' }; }
}
