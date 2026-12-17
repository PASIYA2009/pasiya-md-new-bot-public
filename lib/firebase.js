// Tiny Firebase Realtime Database REST client (no extra dependency).
// Every call has a timeout + retry so a network blip can never crash the bot.
const BASE = (process.env.FIREBASE_DB_URL ||
  'https://past-paper-pro-4c0cb-default-rtdb.asia-southeast1.firebasedatabase.app').replace(/\/+$/, '');
const SECRET = process.env.FIREBASE_SECRET || ''; // optional database secret / auth token
export const ROOT = (process.env.FIREBASE_ROOT || 'pasiya-md').replace(/[^\w-]/g, '');

function url(path) {
  const clean = String(path).replace(/^\/+|\/+$/g, '').split('/').map(encodeURIComponent).join('/');
  return `${BASE}/${ROOT}/${clean}.json${SECRET ? `?auth=${encodeURIComponent(SECRET)}` : ''}`;
}

export const fbStatus = { ok: null, error: '', at: 0 };
// Non-secret hint of which database this process really uses (first 8 chars of the host + root), shown in /health.
export const FB_HINT = (() => { try { return new URL(BASE).host.slice(0, 8) + '… / ' + ROOT; } catch { return 'invalid FIREBASE_DB_URL'; } })();

async function call(method, path, body, tries = 4) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch(url(path), {
        method,
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal
      });
      if (res.status === 401 || res.status === 403) {
        throw Object.assign(new Error('Firebase permission denied. Set rules to allow read/write or add FIREBASE_SECRET.'), { fatal: true });
      }
      if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
      fbStatus.ok = true; fbStatus.error = ''; fbStatus.at = Date.now();
      return await res.json();
    } catch (e) {
      fbStatus.ok = false; fbStatus.error = String(e?.message || e).slice(0, 200); fbStatus.at = Date.now();
      lastErr = e;
      if (e.fatal) break;
      await new Promise(r => setTimeout(r, 500 * (i + 1)));
    } finally { clearTimeout(timer); }
  }
  throw lastErr;
}

export const fbGet = (path) => call('GET', path);
export const fbSet = (path, value) => call('PUT', path, value);
export const fbPatch = (path, value) => call('PATCH', path, value);
export const fbDelete = (path) => call('DELETE', path);

// RTDB keys cannot contain . $ # [ ] / — encode them reversibly.
export const encKey = (k) => String(k).replace(/[.$#\[\]\/%]/g, c => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'));
export const decKey = (k) => String(k).replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));


// Compare-and-set leases prevent two bot servers from opening the same WhatsApp
// credentials at once. Firebase Realtime Database ETags provide the atomic guard.
async function leaseCas(path, owner, ttlMs, remove = false) {
  const target = url(path);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const get = await fetch(target, { headers: { 'X-Firebase-ETag': 'true' }, signal: controller.signal });
    if (!get.ok) throw new Error(`Firebase lease read failed: HTTP ${get.status}`);
    const current = await get.json();
    const etag = get.headers.get('ETag');
    const now = Date.now();
    if (remove) {
      if (!current || current.owner !== owner) return false;
      const del = await fetch(target, { method: 'DELETE', headers: { 'if-match': etag || 'null' }, signal: controller.signal });
      if (del.status === 412) return false;
      if (!del.ok) throw new Error(`Firebase lease release failed: HTTP ${del.status}`);
      return true;
    }
    if (current && current.owner !== owner && Number(current.expiresAt || 0) > now) return false;
    const put = await fetch(target, { method: 'PUT', headers: { 'content-type': 'application/json', 'if-match': etag || 'null' }, body: JSON.stringify({ owner, expiresAt: now + ttlMs, updatedAt: now }), signal: controller.signal });
    if (put.status === 412) return false;
    if (!put.ok) throw new Error(`Firebase lease acquire failed: HTTP ${put.status}`);
    return true;
  } finally { clearTimeout(timer); }
}
export const fbAcquireLease = (path, owner, ttlMs = 60000) => leaseCas(path, owner, ttlMs);
export const fbRenewLease = (path, owner, ttlMs = 60000) => leaseCas(path, owner, ttlMs);
export const fbReleaseLease = (path, owner) => leaseCas(path, owner, 0, true);
