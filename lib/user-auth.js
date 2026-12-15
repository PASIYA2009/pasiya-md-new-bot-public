// Web panel login for the owner of ONE linked WhatsApp number.
// The owner sends `.webpass` to their own bot, gets a password in WhatsApp, and uses number + password in the Pair Web.
// Only a salted hash is stored (Firebase userAuth/<number>). Tokens are signed with that hash, so they survive restarts
// and work on every server. Each phone has a stable, unique password; sending `.webpass` again returns the same password and refreshes its login token signing record.
import crypto from 'crypto';
import { fbGet, fbSet, fbDelete, encKey } from './firebase.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // no 0/O/1/I
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const path = (phone) => `userAuth/${encKey(String(phone).replace(/\D/g, ''))}`;
const normalize = (pw) => String(pw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const hashOf = (pw, salt) => crypto.scryptSync(normalize(pw), salt, 64).toString('hex');
const safeEqual = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function passwordSecret() {
  // Must be identical on every bot server so the same number always gets the same password.
  const secret = String(process.env.WEBPASS_SECRET || process.env.MASTER_ADMIN_PASSWORD || process.env.FIREBASE_SECRET || '');
  if (secret.length < 16) throw new Error('Set WEBPASS_SECRET (at least 16 characters) or a strong MASTER_ADMIN_PASSWORD on every bot server.');
  return secret;
}

export function newPassword(phone) {
  const digest = crypto.createHmac('sha256', passwordSecret()).update(`pasiya-webpass-v1:${String(phone).replace(/\D/g, '')}`).digest();
  let out = '';
  for (let i = 0; i < 12; i++) out += ALPHABET[digest[i] % ALPHABET.length];
  return `${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8)}`;
}

export async function issueWebPassword(phone, sessionId) {
  phone = String(phone).replace(/\D/g, '');
  const password = newPassword(phone);
  const salt = crypto.randomBytes(16).toString('hex');
  await fbSet(path(phone), { id: sessionId, salt, hash: hashOf(password, salt), updatedAt: Date.now() });
  return password;
}

export const removeWebPassword = (phone) => fbDelete(path(phone)).catch(() => {});

const sign = (rec, body) => crypto.createHmac('sha256', rec.hash).update(body).digest('hex');

// Brute-force guard: 5 wrong passwords for one number = locked for 10 minutes.
const fails = new Map();
export function isLocked(phone) {
  const f = fails.get(phone);
  return Boolean(f && f.count >= 5 && Date.now() - f.at < 10 * 60 * 1000);
}

export async function loginWithPassword(phone, password) {
  phone = String(phone || '').replace(/\D/g, '');
  if (!/^\d{8,15}$/.test(phone)) throw Object.assign(new Error('Enter your WhatsApp number with country code.'), { status: 400 });
  if (isLocked(phone)) throw Object.assign(new Error('Too many wrong attempts. Try again in 10 minutes.'), { status: 429 });
  const rec = await fbGet(path(phone));
  const ok = rec?.salt && rec?.hash && safeEqual(hashOf(password, rec.salt), rec.hash);
  if (!ok) {
    const f = fails.get(phone) || { count: 0, at: 0 };
    fails.set(phone, { count: Date.now() - f.at > 10 * 60 * 1000 ? 1 : f.count + 1, at: Date.now() });
    if (fails.size > 500) fails.clear();
    throw Object.assign(new Error(rec ? 'Wrong password.' : 'No password for this number yet. Send .webpass to your bot on WhatsApp first.'), { status: 401 });
  }
  fails.delete(phone);
  const exp = Date.now() + TOKEN_TTL_MS;
  const body = `${phone}.${exp}`;
  return { token: `${body}.${sign(rec, body)}`, phone, id: rec.id, expiresAt: exp };
}

export async function checkToken(token) {
  const [phone, exp, sig] = String(token || '').split('.');
  if (!/^\d{8,15}$/.test(phone || '') || !sig || Number(exp) < Date.now()) return null;
  const rec = await fbGet(path(phone)).catch(() => null);
  if (!rec?.hash || !safeEqual(sign(rec, `${phone}.${exp}`), sig)) return null;
  return { phone, id: rec.id };
}
