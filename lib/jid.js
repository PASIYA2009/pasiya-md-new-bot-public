// LID <-> phone-number (JID) helper. WhatsApp now sends many chats / group senders as "<id>@lid" instead of "<number>@s.whatsapp.net".
// This file remembers which LID belongs to which phone number, so owner checks, admin checks and replies work with BOTH kinds of id.
const num = (j) => String(j || '').split('@')[0].split(':')[0];
const isLid = (j) => String(j || '').endsWith('@lid');
const isPn = (j) => String(j || '').endsWith('@s.whatsapp.net');

const lidToPn = new Map();   // lid number -> phone number
const pnToLid = new Map();   // phone number -> lid number
const MAX = 20000;

export function learnPair(a, b) {
  if (!a || !b) return;
  let lid, pn;
  if (isLid(a) && !isLid(b)) { lid = num(a); pn = num(b); }
  else if (isLid(b) && !isLid(a)) { lid = num(b); pn = num(a); }
  else return;
  if (!lid || !/^\d{6,16}$/.test(pn)) return;
  if (lidToPn.size > MAX) { lidToPn.delete(lidToPn.keys().next().value); pnToLid.clear(); for (const [l, p] of lidToPn) pnToLid.set(p, l); }
  lidToPn.set(lid, pn); pnToLid.set(pn, lid);
}

// Learn from one incoming message: every key field that carries a phone number next to a LID.
export function learnFromMessage(m) {
  const k = m?.key || {};
  learnPair(k.remoteJid, k.remoteJidAlt);
  learnPair(k.participant, k.participantAlt);
  learnPair(k.participant, k.participantPn);
  learnPair(k.participantLid, k.participantPn);
  learnPair(k.remoteJid, k.senderPn);
}

// Learn from the library's own mapping events / stores (names differ between forks, all are optional).
export function learnFromSock(sock) {
  try {
    const u = sock?.user || {};
    learnPair(u.lid, u.id);
    learnPair(u.lid, u.phoneNumber);
    learnPair(u.lid, u.jid);
  } catch {}
  try {
    sock?.ev?.on?.('lid-mapping.update', (u) => {
      try {
        if (Array.isArray(u)) for (const x of u) learnPair(x?.lid, x?.pn || x?.jid || x?.phoneNumber);
        else if (u) { learnPair(u.lid, u.pn || u.jid || u.phoneNumber); for (const [l, p] of Object.entries(u.mappings || u)) if (typeof p === 'string') learnPair(l, p); }
      } catch {}
    });
    sock?.ev?.on?.('messaging-history.set', (h) => { try { for (const x of h?.lidPnMappings || []) learnPair(x?.lid, x?.pn || x?.phoneNumber); for (const c of h?.contacts || []) { learnPair(c.lid, c.id); learnPair(c.id, c.phoneNumber); } } catch {} });
    sock?.ev?.on?.('contacts.upsert', (list) => { try { for (const c of list || []) { learnPair(c.lid, c.id); learnPair(c.id, c.phoneNumber); } } catch {} });
    sock?.ev?.on?.('contacts.update', (list) => { try { for (const c of list || []) { learnPair(c.lid, c.id); learnPair(c.id, c.phoneNumber); } } catch {} });
  } catch {}
}

// Ask the library (if it has a LID store) for the phone number of a LID. Never throws.
export async function resolvePn(sock, lidJid) {
  const n = num(lidJid);
  if (lidToPn.has(n)) return lidToPn.get(n);
  try {
    const store = sock?.signalRepository?.lidMapping;
    const r = store?.getPNForLID ? await store.getPNForLID(`${n}@lid`) : null;
    if (r) { learnPair(`${n}@lid`, r); return num(r); }
  } catch {}
  try {
    if (typeof sock?.findUserId === 'function') { const r = await sock.findUserId(`${n}@lid`); if (r?.phoneNumber) { learnPair(`${n}@lid`, r.phoneNumber); return num(r.phoneNumber); } }
  } catch {}
  return '';
}

// All number-ids that mean the same person: the given one plus its LID / phone counterpart.
export function expandIds(ids) {
  const out = new Set();
  for (const raw of ids) {
    const n = num(raw);
    if (!n) continue;
    out.add(n);
    if (lidToPn.has(n)) out.add(lidToPn.get(n));
    if (pnToLid.has(n)) out.add(pnToLid.get(n));
  }
  return [...out];
}

// Best phone number (digits) for any id form: a phone JID, or a LID that we can map. '' when it is a LID nobody told us the number of.
export async function phoneOf(sock, ...ids) {
  const flat = ids.flat().filter(Boolean);
  for (const j of flat) if (isPn(j)) return num(j);
  for (const j of flat) { const n = num(j); if (lidToPn.has(n)) return lidToPn.get(n); }
  for (const j of flat) if (isLid(j)) { const r = await resolvePn(sock, j); if (r) return r; }
  return '';
}

// The LID (digits) of a phone JID / number, or '' when unknown. A LID given in is returned as it is.
export function lidOf(id) {
  const n = num(id);
  if (!n) return '';
  if (isLid(id) || lidToPn.has(n)) return n;
  return pnToLid.get(n) || '';
}

// Async LID lookup for a phone number: the local map first, then the library's store (Baileys 7 signalRepository.lidMapping). '' when unknown.
export async function resolveLid(sock, id) {
  const n = num(id);
  const known = lidOf(id);
  if (known) return known;
  try {
    const store = sock?.signalRepository?.lidMapping;
    const r = store?.getLIDForPN ? await store.getLIDForPN(`${n}@s.whatsapp.net`) : null;
    if (r) { learnPair(r, `${n}@s.whatsapp.net`); return num(r); }
  } catch {}
  return '';
}
