import { readStore, writeStore, loadStore } from './store.js';
import { encKey } from './firebase.js';

export const loadGroups = () => loadStore('groups', {});
export function getGroupSettings(jid) { return { welcome: false, antilink: false, ...(readStore('groups', {})[encKey(jid)] || {}) }; }
export function updateGroupSettings(jid, patch) {
  const all = { ...readStore('groups', {}) };
  const k = encKey(jid);
  all[k] = { ...getGroupSettings(jid), ...patch };
  writeStore('groups', all);
  return all[k];
}
