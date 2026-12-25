// .welcome : a custom greeting sent ONCE to each person, on their first private message.
// Stored per linked number: greet_<sessionId> = { text, seen: [] }. On/off = the welcomeOn setting.
import { readStore, writeStore } from './store.js';
import { currentSessionId } from './session-context.js';
import { encKey } from './firebase.js';
import { getSettings } from './settings.js';

const name = () => `greet_${currentSessionId()}`;
const MAX_SEEN = 5000;

export const getGreet = () => ({ text: '', seen: [], ...readStore(name(), {}) });
export function setGreet(patch) { writeStore(name(), { ...getGreet(), ...patch }); }

// Marks this person as seen. true = first time, so the greeting must be sent.
// `ids` = every id of the same person (phone JID and LID).
export function firstContact(ids) {
  const g = getGreet();
  if (getSettings().welcomeOn !== true || !g.text) return false;
  const keys = [...new Set(ids.map((i) => encKey(String(i))))];
  const seen = new Set(Array.isArray(g.seen) ? g.seen : Object.values(g.seen || {}));
  if (keys.some((k) => seen.has(k))) return false;
  keys.forEach((k) => seen.add(k));
  setGreet({ seen: [...seen].slice(-MAX_SEEN) });
  return true;
}
