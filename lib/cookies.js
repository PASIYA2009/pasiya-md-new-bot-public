// Cookie jar for yt-dlp (YouTube / Facebook / TikTok). Stored in Firebase so it survives redeploys.
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, statSync } from 'fs';
import { join } from 'path';
import { fbGet, fbSet, fbDelete } from './firebase.js';
import { tmpRoot } from './tmp-dir.js';

const FILE = join(tmpRoot(), 'cookies.txt');
const HEADER = '# Netscape HTTP Cookie File';
let meta = { count: 0, domains: [], savedAt: 0 };

// Accepts Netscape cookies.txt OR the JSON export of "Get cookies.txt LOCALLY".
export function normalizeCookies(raw) {
  let text = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  let lines = [];
  if (text.startsWith('[')) {
    let arr;
    try { arr = JSON.parse(text); } catch { throw new Error('This JSON file is not a valid cookie export.'); }
    lines = arr.filter(c => c?.domain && c?.name).map(c =>
      `${c.httpOnly ? '#HttpOnly_' : ''}${c.domain}\t${c.hostOnly ? 'FALSE' : 'TRUE'}\t${c.path || '/'}\t${c.secure ? 'TRUE' : 'FALSE'}\t${Math.floor(c.expirationDate || 0)}\t${c.name}\t${c.value ?? ''}`);
  } else {
    lines = text.split('\n').filter(l => {
      if (!l.trim()) return false;
      if (l.startsWith('#') && !l.startsWith('#HttpOnly_')) return false;
      return l.split('\t').length >= 7;
    });
  }
  if (!lines.length) throw new Error('No valid cookies found. Export the file as *Netscape cookies.txt* (extension: Get cookies.txt LOCALLY).');
  return lines;
}

const keyOf = (l) => { const p = l.replace(/^#HttpOnly_/, '').split('\t'); return `${p[0]}\t${p[2]}\t${p[5]}`; };

function summarize(lines) {
  const domains = [...new Set(lines.map(l => l.replace(/^#HttpOnly_/, '').split('\t')[0].replace(/^\./, '')))];
  return { count: lines.length, domains };
}

// Quick health check of a cookie export (what yt-dlp needs for YouTube). Returns human-readable warnings, [] = looks fine.
export function cookieWarnings(lines) {
  const rows = lines.map((l) => { const p = l.replace(/^#HttpOnly_/, '').split('\t'); return { domain: p[0].replace(/^\./, ''), exp: Number(p[4]) || 0, name: p[5] }; });
  const yt = rows.filter((r) => /(^|\.)(youtube|google)\.com$/i.test(r.domain));
  if (!yt.length) return [];   // Facebook / TikTok file: nothing to check here
  const warnings = [];
  const auth = yt.filter((r) => /^(SID|SAPISID|__Secure-[13]PSID|__Secure-[13]PAPISID|LOGIN_INFO)$/.test(r.name));
  const now = Date.now() / 1000;
  if (!auth.length) warnings.push('No YouTube *login* cookies in this file (exported while logged out?). YouTube will still show the bot check.');
  else if (auth.every((r) => r.exp > 0 && r.exp < now)) warnings.push('All YouTube login cookies in this file are already expired. Export again.');
  return warnings;
}

function readLocalLines() {
  try { return existsSync(FILE) ? normalizeCookies(readFileSync(FILE, 'utf8')) : []; } catch { return []; }
}

function writeLocal(lines) {
  mkdirSync(tmpRoot(), { recursive: true });
  writeFileSync(FILE, `${HEADER}\n${lines.join('\n')}\n`);
}

export async function loadCookies() {
  try {
    const stored = await fbGet('data/cookies');
    if (stored?.text) {
      const lines = normalizeCookies(stored.text);
      writeLocal(lines);
      meta = { ...summarize(lines), savedAt: stored.savedAt || 0 };
      console.log(`🍪 Cookies loaded from Firebase (${meta.count})`);
      return;
    }
  } catch (e) { console.error('⚠️ Cookie load failed:', e?.message || e); }
  if (process.env.YT_COOKIES) {
    try {
      const lines = normalizeCookies(process.env.YT_COOKIES.replace(/\\n/g, '\n'));
      writeLocal(lines);
      meta = { ...summarize(lines), savedAt: 0 };
      console.log(`🍪 Cookies loaded from YT_COOKIES env (${meta.count})`);
    } catch (e) { console.error('⚠️ YT_COOKIES invalid:', e?.message || e); }
  }
}

// Merge new cookies into the existing jar (so YouTube + Facebook files can be sent one after another).
export async function saveCookies(raw) {
  const fresh = normalizeCookies(raw);
  const map = new Map(readLocalLines().map(l => [keyOf(l), l]));
  for (const l of fresh) map.set(keyOf(l), l);
  const lines = [...map.values()];
  writeLocal(lines);
  const savedAt = Date.now();
  meta = { ...summarize(lines), savedAt };
  let synced = true;
  try { await fbSet('data/cookies', { text: `${HEADER}\n${lines.join('\n')}\n`, savedAt }); }
  catch (e) { synced = false; console.error('⚠️ Cookie Firebase save failed:', e?.message || e); }
  return { ...meta, added: fresh.length, synced, warnings: cookieWarnings(fresh) };
}

export async function clearCookies() {
  try { rmSync(FILE, { force: true }); } catch {}
  meta = { count: 0, domains: [], savedAt: 0 };
  try { await fbDelete('data/cookies'); } catch (e) { console.error('⚠️ Cookie Firebase delete failed:', e?.message || e); }
}

export function cookiesInfo() { return { ...meta }; }
export function cookiesPath() {
  try { return existsSync(FILE) && statSync(FILE).size > 30 ? FILE : null; } catch { return null; }
}
