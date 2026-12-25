// .autoreply : the owner's own "message -> reply" list (up to 5000), used in private chats.
// Stored per linked number: autoreply_<sessionId> = { items: [[trigger, reply], ...] }. On/off = the autoReply setting.
import { readStore, writeStore } from './store.js';
import { currentSessionId } from './session-context.js';

export const MAX_REPLIES = 5000;
const name = () => `autoreply_${currentSessionId()}`;
// "Hi", "hi " and "HI!" are the same message
export const normKey = (t) => String(t || '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim().replace(/[\s.!?,]+$/u, '');

export function listReplies() {
  const items = readStore(name(), {}).items;
  return Array.isArray(items) ? items : Object.values(items || {});
}
const save = (items) => writeStore(name(), { items });

// "hi | hallo" (also "hi = hallo"). Several lines that ALL have a separator = several replies; otherwise one reply that may have many lines.
export function parsePairs(raw) {
  const text = String(raw || '').trim();
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const sep = (s) => (s.includes('|') ? s.indexOf('|') : s.indexOf('='));
  const chunks = lines.length > 1 && lines.every((l) => sep(l) > 0) ? lines : [text];
  return chunks.map((c) => { const i = sep(c); return i < 0 ? null : [normKey(c.slice(0, i)).slice(0, 100), c.slice(i + 1).trim().slice(0, 4000)]; })
    .filter((p) => p && p[0] && p[1]);
}

export function addReplies(pairs) {
  const map = new Map(listReplies());
  let added = 0, updated = 0, skipped = 0;
  for (const [k, v] of pairs) {
    if (map.has(k)) updated++;
    else if (map.size >= MAX_REPLIES) { skipped++; continue; }
    else added++;
    map.set(k, v);
  }
  save([...map]);
  return { added, updated, skipped, total: map.size };
}

export function removeReply(trigger) {
  const items = listReplies();
  const next = items.filter(([k]) => k !== normKey(trigger));
  if (next.length !== items.length) save(next);
  return next.length !== items.length;
}
export const clearReplies = () => save([]);

// Loop guard (e.g. another auto-reply bot): at most 8 replies per chat per minute.
const recent = new Map();
export function findReply(chat, text) {
  const key = normKey(text);
  const hit = key && listReplies().find(([k]) => k === key);
  if (!hit) return null;
  const id = `${currentSessionId()}:${chat}`, now = Date.now();
  const times = (recent.get(id) || []).filter((t) => now - t < 60e3);
  if (times.length >= 8) return null;
  recent.set(id, [...times, now]);
  if (recent.size > 500) recent.delete(recent.keys().next().value);
  return hit[1];
}
