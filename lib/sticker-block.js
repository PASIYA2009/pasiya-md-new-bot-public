// Block list for Premium Sticker React: no sticker goes to these numbers / groups.
// Saved in the setting premiumStickerBlock (comma separated: phone numbers, group ids ...@g.us, unmapped ...@lid).
import { getSettings, updateSettings } from './settings.js';
import { cleanNumber } from './auto-call.js';
import { expandIds } from './jid.js';

export const blockList = (s = getSettings()) => String(s.premiumStickerBlock || '').split(',').filter(Boolean);

// "0771234567", "+94 77 123 4567", "1203...@g.us", a chat jid -> list entry ('' = not valid)
export function blockEntry(input) {
  const t = String(input || '').trim().toLowerCase();
  if (/^[\d-]+@g\.us$/.test(t) || /^\d+@lid$/.test(t)) return t;
  const pn = t.match(/^(\d+)(?::\d+)?@s\.whatsapp\.net$/);
  if (pn) return pn[1];
  return /^\+?[\d\s()-]+$/.test(t) ? cleanNumber(t) : '';
}

// true when any of the ids (chat jid, group sender) is on the list
export function isStickerBlocked(settings, ...ids) {
  const list = blockList(settings);
  if (!list.length) return false;
  return ids.filter(Boolean).some((id) => (String(id).endsWith('@g.us')
    ? list.includes(String(id))
    : expandIds([id]).some((n) => list.includes(n) || list.includes(`${n}@lid`))));
}

export function changeBlock(entries, add) {
  const set = new Set(blockList());
  for (const e of entries) {
    if (add) { set.add(e); continue; }
    set.delete(e);
    if (!e.endsWith('@g.us')) for (const n of expandIds([e])) { set.delete(n); set.delete(`${n}@lid`); }
  }
  updateSettings({ premiumStickerBlock: [...set].join(',') });
  return [...set];
}

export const blockText = (list = blockList()) => (list.length ? list.map((e, i) => `${i + 1} ➜ ${e.endsWith('@g.us') ? `👥 ${e}` : `👤 ${e}`}`).join('\n') : 'None');
