import { BufferJSON, initAuthCreds, proto } from './baileys.js';
import { fbGet, fbSet, fbPatch, fbDelete, encKey } from './firebase.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Same contract as useMultiFileAuthState, but the WhatsApp session lives in Firebase
// (Railway's disk is wiped on every redeploy, Firebase is not).
export async function useFirebaseAuthState(sessionId = 'main') {
  const base = `sessions/${encKey(sessionId)}`;
  const ser = (v) => JSON.stringify(v, BufferJSON.replacer);
  const de = (s) => JSON.parse(s, BufferJSON.reviver);

  // If Firebase is unreachable this THROWS (we never start with fresh creds, that would overwrite the saved session).
  const stored = await fbGet(`${base}/creds`);
  const creds = stored ? de(stored) : initAuthCreds();

  let timer = null;
  let dead = false;   // set by clear(): a logged-out session must never be written back to Firebase
  let saving = Promise.resolve();
  const writeNow = () => {
    clearTimeout(timer); timer = null;
    if (dead) return saving;
    saving = saving.then(() => fbSet(`${base}/creds`, ser(creds)))
      .catch(e => console.error('⚠️ Firebase creds save failed:', e?.message || e));
    return saving;
  };

  // Signal session keys change on EVERY message. Writing them with parallel requests (plus retries) lets an OLD value land after a
  // NEWER one, so Firebase ends up with a stale session and after a redeploy WhatsApp messages cannot be decrypted
  // ("Over 2000 messages into the future" / "Bad MAC"). So: one writer at a time, newest value per key, flushed on shutdown.
  const pending = new Map();
  let draining = null;
  let fails = 0;
  // NEVER give up: the old code stopped saving keys for good after 5 failed requests (one Firebase hiccup),
  // so Firebase went stale and after the next restart the bot connected but could not decrypt any command.
  const drain = async () => {
    while (pending.size && !dead) {
      const batch = Object.fromEntries(pending);
      pending.clear();
      try { await fbPatch(`${base}/keys`, batch); fails = 0; }
      catch (e) {
        fails++;
        for (const [k, v] of Object.entries(batch)) if (!pending.has(k)) pending.set(k, v);   // keep for the next try (never overwrite a newer value)
        console.error('⚠️ Firebase keys save failed:', e?.message || e);
        await sleep(Math.min(1000 * fails, 10000));
      }
    }
  };
  const kick = () => {
    if (draining) return draining;
    draining = drain().finally(() => { draining = null; if (pending.size && !dead) kick(); });
    return draining;
  };
  const flushKeys = async () => { for (let i = 0; i < 10 && (pending.size || draining); i++) await kick(); };

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          await Promise.all(ids.map(async (id) => {
            try {
              const path = `${encKey(type)}/${encKey(id)}`;
              const raw = pending.has(path) ? pending.get(path) : await fbGet(`${base}/keys/${path}`);   // newest unsaved value wins
              if (raw) {
                let v = de(raw);
                if (type === 'app-state-sync-key' && v) v = proto.Message.AppStateSyncKeyData.fromObject(v);
                data[id] = v;
              }
            } catch (e) { console.error('⚠️ Firebase key read failed:', e?.message || e); }
          }));
          return data;
        },
        set: async (data) => {
          const patch = {};
          for (const type in data) {
            for (const id in data[type]) {
              const v = data[type][id];
              patch[`${encKey(type)}/${encKey(id)}`] = v ? ser(v) : null; // null deletes in RTDB
            }
          }
          if (dead || !Object.keys(patch).length) return;
          for (const [k, v] of Object.entries(patch)) pending.set(k, v);   // latest value per key wins
          kick();
        }
      }
    },
    saveCreds: async () => { if (dead) return; clearTimeout(timer); timer = setTimeout(writeNow, 300); },
    // used before a restart / shutdown (capped at 8s so a Firebase outage can never hang the bot)
    flush: () => Promise.race([Promise.all([writeNow(), flushKeys()]), sleep(8000)]),
    // Self-heal: forget every saved Signal session. Contacts then renegotiate through WhatsApp's normal retry. Login (creds) is kept.
    clearSessions: async () => {
      for (const k of [...pending.keys()]) if (k.startsWith(`${encKey('session')}/`)) pending.delete(k);
      for (const t of ['session', 'sender-key', 'sender-key-memory', 'device-list', 'lid-mapping']) { try { await fbDelete(`${base}/keys/${encKey(t)}`); } catch (e) { console.error(`⚠️ could not clear ${t}:`, e?.message || e); } }
    },
    meta: { get: () => fbGet(`${base}/meta/healedAt`), set: (v) => fbSet(`${base}/meta/healedAt`, v) },
    libMeta: { get: () => fbGet(`${base}/meta/lib`), set: (v) => fbSet(`${base}/meta/lib`, v) },
    clear: async () => { dead = true; clearTimeout(timer); timer = null; pending.clear(); try { await fbDelete(base); } catch (e) { console.error('⚠️ Firebase clear failed:', e?.message || e); } }
  };
}
