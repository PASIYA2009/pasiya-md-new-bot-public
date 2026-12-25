// .poll : create a poll in this chat, or send it to a number / group / channel.
import { proto, generateWAMessageFromContent, encodeNewsletterMessage } from './baileys.js';
import { parseChannelInput, resolveChannel } from './channel-song.js';

const GROUP_RE = /(?:https?:\/\/)?chat\.whatsapp\.com\/([A-Za-z0-9]+)\S*/i;

// "[target] Question | A | B"  (options may also be on separate lines)
export function parsePoll(raw) {
  let text = String(raw || '').trim();
  let target = null, m;
  const head = text.split(/\s+/)[0] || '';
  if (GROUP_RE.test(head)) target = { group: head.match(GROUP_RE)[1] };
  else if (/whatsapp\.com\/channel\/|@newsletter$/i.test(head)) target = parseChannelInput(head).channel;
  else if (/^\d[\d-]*@g\.us$/i.test(head)) target = { jid: head };
  else if ((m = head.match(/^\+?(\d{9,15})$/))) target = { number: m[1] };
  if (target) text = text.slice(head.length).trim();
  const parts = text.split(text.includes('|') ? '|' : '\n').map((s) => s.trim()).filter(Boolean);
  const [question = '', ...options] = parts;
  return { target, question, options: [...new Set(options)] };
}

async function resolveTarget(sock, target, here) {
  if (!target) return here;
  if (target.group) {
    const g = await sock.groupGetInviteInfo(target.group);
    try { await sock.groupMetadata(g.id); } catch { throw new Error(`The bot is not a member of "${g.subject}". Join the group first.`); }
    return g.id;
  }
  if (target.number) {
    let n = target.number;
    if (n.length === 10 && n.startsWith('0')) n = `94${n.slice(1)}`;
    else if (n.length === 9 && n.startsWith('7')) n = `94${n}`;
    const found = (await sock.onWhatsApp(n))?.[0];
    if (!found?.exists) throw new Error(`+${n} is not on WhatsApp.`);
    return found.jid;
  }
  if (target.invite) return (await resolveChannel(sock, target)).id;
  return target.jid;
}

// The library leaves out the "poll" marker on channel posts, so the channel message is built here.
async function sendChannelPoll(sock, jid, question, options) {
  const message = proto.Message.fromObject({ pollCreationMessageV3: { name: question, options: options.map((optionName) => ({ optionName })), selectableOptionsCount: 1 } });
  const msg = generateWAMessageFromContent(jid, message, { userJid: sock.user?.id });
  const bytes = encodeNewsletterMessage ? encodeNewsletterMessage(msg.message) : proto.Message.encode(msg.message).finish();
  const id = msg.key.id;
  const waiter = sock.waitForMessage?.(id, 25000).catch(() => null);
  await sock.sendNode({ tag: 'message', attrs: { to: jid, id, type: 'poll' }, content: [{ tag: 'meta', attrs: { polltype: 'creation' } }, { tag: 'plaintext', attrs: {}, content: bytes }] });
  const ack = await waiter;
  if (!ack) throw new Error('WhatsApp did not confirm the channel poll. Check the channel before trying again.');
  if (ack.attrs?.error) throw new Error(`WhatsApp refused the channel poll (error ${ack.attrs.error}). The bot number must be an ADMIN of the channel.`);
}

export async function sendPoll(sock, here, { target, question, options }) {
  const jid = await resolveTarget(sock, target, here);
  if (String(jid).endsWith('@newsletter')) await sendChannelPoll(sock, jid, question, options);
  else await sock.sendMessage(jid, { poll: { name: question, values: options, selectableCount: 1 } });
  return jid;
}
