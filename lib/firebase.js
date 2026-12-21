import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function tryLoadDotEnv() {
  const candidates = [
    path.resolve('.env'),
    path.resolve('..', '.env'),
  ];
  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue;
    const content = fs.readFileSync(envPath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      if (process.env[key] !== undefined && process.env[key] !== '') continue;
      let val = line.slice(eqIdx + 1).trim();
      if (
        (val.startsWith("'") && val.endsWith("'")) ||
        (val.startsWith('"') && val.endsWith('"'))
      ) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
    break;
  }
}

tryLoadDotEnv();

const BASE = (
  process.env.FIREBASE_DB_URL ||
  'https://pasiya-md-c1747-default-rtdb.asia-southeast1.firebasedatabase.app'
).replace(/\/+$/, '');

export const ROOT = (process.env.FIREBASE_ROOT || 'pasiya-md').replace(/[^\w-]/g, '');

function resolveServiceAccount() {
  tryLoadDotEnv();

  if (process.env.FIREBASE_SERVICE_ACCOUNT_B64) {
    const raw = Buffer.from(String(process.env.FIREBASE_SERVICE_ACCOUNT_B64).trim(), 'base64').toString('utf8');
    return JSON.parse(raw);
  }

  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    let raw = String(process.env.FIREBASE_SERVICE_ACCOUNT_JSON).trim();
    if (
      (raw.startsWith("'") && raw.endsWith("'")) ||
      (raw.startsWith('"') && raw.endsWith('"'))
    ) {
      raw = raw.slice(1, -1).trim();
    }
    return JSON.parse(raw);
  }

  const fileCandidates = [
    process.env.FIREBASE_SERVICE_ACCOUNT_PATH,
    path.resolve('serviceAccountKey.json'),
    path.resolve('lib/serviceAccountKey.json'),
  ].filter(Boolean);

  for (const filePath of fileCandidates) {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  }

  return null;
}

const LEGACY_SECRET = process.env.FIREBASE_SECRET || '';
let cachedToken = { accessToken: '', expiresAt: 0 };

function b64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

async function getGoogleAccessToken() {
  const serviceAccount = resolveServiceAccount();
  if (!serviceAccount) return '';

  const nowSec = Math.floor(Date.now() / 1000);
  if (cachedToken.accessToken && cachedToken.expiresAt - 60 > nowSec) {
    return cachedToken.accessToken;
  }

  const tokenUri = serviceAccount.token_uri || 'https://oauth2.googleapis.com/token';
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = b64url(
    JSON.stringify({
      iss: serviceAccount.client_email,
      sub: serviceAccount.client_email,
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
      scope: 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email',
    })
  );

  const signingInput = `${header}.${payload}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = b64url(signer.sign(serviceAccount.private_key));
  const assertion = `${signingInput}.${signature}`;

  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Google OAuth2 token error ${res.status}: ${txt.slice(0, 160)}`);
  }

  const data = await res.json();
  cachedToken = {
    accessToken: data.access_token,
    expiresAt: nowSec + Number(data.expires_in || 3600),
  };
  return cachedToken.accessToken;
}

async function url(subPath, extraParams = {}) {
  const clean = String(subPath)
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/');
  const params = new URLSearchParams(extraParams);
  const token = await getGoogleAccessToken();
  if (token) {
    params.set('access_token', token);
  } else if (LEGACY_SECRET) {
    params.set('auth', LEGACY_SECRET);
  }
  const qs = params.toString();
  const basePath = clean ? `${BASE}/${ROOT}/${clean}.json` : `${BASE}/${ROOT}.json`;
  return `${basePath}${qs ? `?${qs}` : ''}`;
}

export const fbStatus = { ok: null, error: '', at: 0 };

async function call(method, subPath, body, tries = 4) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const target = await url(subPath);
      const res = await fetch(target, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (res.status === 401 || res.status === 403) {
        throw Object.assign(
          new Error('Firebase permission denied. Check Service Account permissions or RTDB rules.'),
          { fatal: true }
        );
      }
      if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
      fbStatus.ok = true;
      fbStatus.error = '';
      fbStatus.at = Date.now();
      return await res.json();
    } catch (e) {
      fbStatus.ok = false;
      fbStatus.error = String(e?.message || e).slice(0, 200);
      fbStatus.at = Date.now();
      lastErr = e;
      if (e.fatal) break;
      await new Promise((r) => setTimeout(r, 500 * (i + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

export const fbGet = (subPath) => call('GET', subPath);
export const fbSet = (subPath, value) => call('PUT', subPath, value);
export const fbPatch = (subPath, value) => call('PATCH', subPath, value);
export const fbDelete = (subPath) => call('DELETE', subPath);

export const encKey = (k) =>
  String(k).replace(/[.$#\[\]\/%]/g, (c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'));
export const decKey = (k) =>
  String(k).replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));

async function leaseCas(subPath, owner, ttlMs, remove = false) {
  const target = await url(subPath);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const get = await fetch(target, {
      headers: { 'X-Firebase-ETag': 'true' },
      signal: controller.signal,
    });
    if (!get.ok) throw new Error(`Firebase lease read failed: HTTP ${get.status}`);
    const current = await get.json();
    const etag = get.headers.get('ETag');
    const now = Date.now();
    if (remove) {
      if (!current || current.owner !== owner) return false;
      const del = await fetch(target, {
        method: 'DELETE',
        headers: { 'if-match': etag || 'null' },
        signal: controller.signal,
      });
      if (del.status === 412) return false;
      if (!del.ok) throw new Error(`Firebase lease release failed: HTTP ${del.status}`);
      return true;
    }
    if (current && current.owner !== owner && Number(current.expiresAt || 0) > now) return false;
    const put = await fetch(target, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'if-match': etag || 'null' },
      body: JSON.stringify({ owner, expiresAt: now + ttlMs, updatedAt: now }),
      signal: controller.signal,
    });
    if (put.status === 412) return false;
    if (!put.ok) throw new Error(`Firebase lease acquire failed: HTTP ${put.status}`);
    return true;
  } finally {
    clearTimeout(timer);
  }
}

export const fbAcquireLease = (subPath, owner, ttlMs = 60000) => leaseCas(subPath, owner, ttlMs);
export const fbRenewLease = (subPath, owner, ttlMs = 60000) => leaseCas(subPath, owner, ttlMs);
export const fbReleaseLease = (subPath, owner) => leaseCas(subPath, owner, 0, true);
