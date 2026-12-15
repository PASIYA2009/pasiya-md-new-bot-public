// WhatsApp channel (newsletter) helpers.
// A channel LINK looks like  https://whatsapp.com/channel/<INVITE_CODE>[/<POST_ID>]
//   <INVITE_CODE> is NOT the channel id. The real id (123…@newsletter) must be looked up with newsletterMetadata('invite', code).
//   <POST_ID> is the post's "server id" (a small number): newsletterReactMessage(jid, serverId, emoji) needs exactly that.
// (The old version used the invite code as the id, so follow / react by link never reached the channel.)
const clean = (s) => String(s || '').trim();
const metaCache = new Map();   // invite code -> { jid, name, at }

export function parseChannelLink(input) {
  let u;
  try { u = new URL(clean(input)); } catch { throw new Error('Send a valid WhatsApp channel link.'); }
  if (!/(^|\.)whatsapp\.com$/i.test(u.hostname)) throw new Error('Send a valid WhatsApp channel link.');
  const m = u.pathname.match(/\/channel\/([A-Za-z0-9_-]+)(?:\/(\d+))?/);
  if (!m) throw new Error('Channel link must look like https://whatsapp.com/channel/CHANNEL_CODE');
  return { code: m[1], id: m[1], postId: m[2] || '', url: u.toString() };
}

export const numericId = (jid) => String(jid || '').replace(/@newsletter$/, '');


// Baileys 7.0.0 JSON.parses the channel answer; WhatsApp now sends it with extra leading bytes, so newsletterMetadata throws
// 'Unexpected token ... is not valid JSON'. We listen to the raw answer meanwhile and, if the library fails, read the channel id / name from it.
const nodeText = (n, out = []) => {
  if (!n) return out;
  if (typeof n.content === 'string') out.push(n.content);
  else if (n.content instanceof Uint8Array) out.push(Buffer.from(n.content).toString('latin1'));
  else if (Array.isArray(n.content)) n.content.forEach((c) => nodeText(c, out));
  return out;
};
function recoverMeta(raw) {
  const a = raw.indexOf('{'), b = raw.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try {
      const j = JSON.parse(Buffer.from(raw.slice(a, b + 1), 'latin1').toString('utf8'));
      const m = j?.data?.xwa2_newsletter || j?.data?.xwa2_newsletter_metadata || Object.values(j?.data || {})[0];
      if (m?.id) return { id: m.id, name: m.thread_metadata?.name?.text || m.name || '' };
    } catch {}
  }
  const id = raw.match(/(120363\d{8,})/)?.[1];
  if (!id) return null;
  const name = Buffer.from(raw, 'latin1').toString('utf8').match(/"text"\s*:\s*"([^"]{1,80})"/)?.[1] || '';
  return { id: `${id}@newsletter`, name };
}
export async function lookupInvite(sock, code) {
  if (typeof sock.newsletterMetadata !== 'function') throw new Error('This Baileys version cannot read channels. Use a Baileys 7.x build (baileys).');
  const seen = [];
  const on = (node) => { try { seen.push(nodeText(node).join('')); if (seen.length > 20) seen.shift(); } catch {} };
  sock.ws?.on?.('CB:iq', on);
  const norm = (m) => (m?.id && !String(m.id).includes('@') ? { ...m, id: `${m.id}@newsletter` } : m);
  try { return norm(await sock.newsletterMetadata('invite', code)); }
  catch (e) {
    if (!/JSON|Unexpected token/i.test(String(e?.message))) throw e;
    for (const raw of [...seen].reverse()) { const m = norm(recoverMeta(raw)); if (m) { console.warn(`[channel] library could not parse the channel answer, recovered ${m.id}`); return m; } }
    console.error('[channel] unreadable answer, nothing recovered:', e?.message, '| frames seen:', seen.length);
    throw new Error('Could not read that channel from its link (WhatsApp changed the answer format). Use the channel JID instead: .csong 120363xxxxxxxxxx@newsletter <song name>');
  } finally { sock.ws?.off?.('CB:iq', on); sock.ws?.removeListener?.('CB:iq', on); }
}

export async function resolveChannel(sock, code) {
  const hit = metaCache.get(code);
  if (hit && Date.now() - hit.at < 6 * 3600 * 1000) return hit;
  const meta = await lookupInvite(sock, code);
  if (!meta?.id) throw new Error('Channel not found. Check the channel link.');
  const out = { jid: meta.id, name: meta.name || meta.thread_metadata?.name?.text || 'channel', at: Date.now() };
  metaCache.set(code, out);
  if (metaCache.size > 200) metaCache.delete(metaCache.keys().next().value);
  return out;
}

export async function followChannel(sock, input) {
  const { code } = parseChannelLink(input);
  if (typeof sock.newsletterFollow !== 'function') throw new Error('This Baileys version does not support channel follow. Update the Baileys package first.');
  const ch = await resolveChannel(sock, code);
  try { await sock.newsletterFollow(ch.jid); }
  catch (e) { if (!/already|subscri|exist/i.test(String(e?.message))) throw e; }   // already following = fine
  return { jid: ch.jid, id: numericId(ch.jid), name: ch.name };
}

export async function reactToChannelPost(sock, input, emoji) {
  const { code, postId } = parseChannelLink(input);
  if (!postId) throw new Error('Post link needs the post number too: https://whatsapp.com/channel/CODE/123 (open the post ➜ Share ➜ Copy link).');
  if (typeof sock.newsletterReactMessage !== 'function') throw new Error('This Baileys version cannot react in channels. Update the Baileys package.');
  const ch = await resolveChannel(sock, code);
  await sock.newsletterReactMessage(ch.jid, String(postId), emoji);
  return { id: numericId(ch.jid), jid: ch.jid, postId, name: ch.name };
}

// Voting in a CHANNEL poll.
// NOTE: @whiskeysockets/baileys 6.7.x has NO function for channel poll votes (it can only read/decrypt votes of normal chats).
// If you later use a Baileys build that adds one, name it newsletterVotePoll / newsletterVoteMessage and this starts working with no other change.
export async function voteChannelPoll(sock, input, optionIndex) {
  const { code, postId } = parseChannelLink(input);
  if (!postId) throw new Error('Send the POLL post link (…/channel/CODE/123).');
  const fn = sock.newsletterVotePoll || sock.newsletterVoteMessage;
  if (typeof fn !== 'function') throw new Error('Channel poll voting is not supported by the installed Baileys version (6.7.x has no channel-poll vote call).');
  const ch = await resolveChannel(sock, code);
  await fn.call(sock, ch.jid, String(postId), Number(optionIndex));
  return { id: numericId(ch.jid), postId, name: ch.name };
}
