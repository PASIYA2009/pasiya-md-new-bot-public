// WhatsApp tap-buttons for menus / download choices.
//
// Plain Baileys "buttons" and "list" messages are no longer rendered by current WhatsApp versions, so
// we send the modern *native flow* interactive message instead:
//   - up to 3 choices  -> real quick-reply buttons
//   - more than 3      -> one "SELECT" button that opens a list (10 rows per message)
// If native flow cannot be sent we try the old button/list format, and report failure to the caller,
// which then falls back to a numbered text list so the user is never stuck.
import { proto, generateWAMessageFromContent, prepareWAMessageMedia, IS_FORK } from './baileys.js';
import { randomBytes } from 'crypto';
import { cacheMessage } from './msg-cache.js';
import { readStore, writeStore } from './store.js';

const clip = (s, n) => String(s || '').slice(0, n);
const isGroupJid = (jid) => String(jid).endsWith('@g.us');

// One SELECT list can hold many rows when they are split into sections of 10 (1-10, 11-20 ...), so a long menu
// (years, subjects ...) stays ONE message / ONE button instead of "(more)" follow-up lists.
const sectionsOf = (rows, heading, mapRow) => {
  if (rows.length <= 10) return [{ title: clip(heading, 24), rows: rows.map(mapRow) }];
  const out = [];
  for (let i = 0; i < rows.length; i += 10) {
    const part = rows.slice(i, i + 10);
    out.push({ title: clip(`${i + 1}-${i + part.length} / ${rows.length}`, 24), rows: part.map(mapRow) });
  }
  return out;
};

// WhatsApp now silently DROPS native-flow button messages unless the stanza carries the full <biz> node that the
// official app sends (extra attributes + a <quality_control> child). Baileys 6.7.24 only added the short old
// version, so the message was "sent" but never showed. This is the full version (same as @itsliaaa/baileys).
//   newbot (default)  new <biz> + <bot biz_bot=1> in private chats
//   new               new <biz> only
//   old               short <biz> + <bot biz_bot=1> in private chats   (what gifted-btns / malvin-btns style bots send)
//   plain             short <biz> only
// WhatsApp changes what it accepts from time to time, so the variant can be switched LIVE from WhatsApp, without a
// redeploy:  .buttontest  (sends every variant)  then  .buttontest set <variant>   (owner only, saved in settings).
export const NODE_VARIANTS = ['newbot', 'new', 'old', 'plain'];
const ENV_VARIANT = String(process.env.BUTTON_NODE || 'plain').toLowerCase();
const getVariant = () => {
  const saved = String(readStore('settings', {}).buttonNode || '').toLowerCase();
  if (NODE_VARIANTS.includes(saved)) return saved;
  return NODE_VARIANTS.includes(ENV_VARIANT) ? ENV_VARIANT : 'plain';
};
export function setButtonNodeVariant(v) {
  const name = String(v || '').toLowerCase();
  if (!NODE_VARIANTS.includes(name)) return false;
  writeStore('settings', { ...readStore('settings', {}), buttonNode: name });
  return true;
}

function bizNode(variant) {
  const flow = { tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] };
  if (variant === 'old' || variant === 'plain') return { tag: 'biz', attrs: {}, content: [flow] };
  return {
    tag: 'biz',
    attrs: { actual_actors: '2', host_storage: '2', privacy_mode_ts: String(Math.floor(Date.now() / 1000)) },
    content: [
      flow,
      { tag: 'quality_control', attrs: { decision_id: randomBytes(20).toString('hex'), source_type: 'third_party' }, content: [{ tag: 'decision_source', attrs: { value: 'df' } }] }
    ]
  };
}

function nativeNodes(jid, variant = getVariant()) {
  const nodes = [bizNode(variant)];
  if (!isGroupJid(jid) && variant !== 'new' && variant !== 'plain') nodes.push({ tag: 'bot', attrs: { biz_bot: '1' } });   // private chats
  return nodes;
}

function quoteContext(quoted) {
  if (!quoted?.key || !quoted?.message) return undefined;
  return {
    stanzaId: quoted.key.id,
    participant: quoted.key.participant || quoted.key.remoteJid,
    remoteJid: quoted.key.remoteJid,
    quotedMessage: quoted.message
  };
}

async function sendNative(sock, jid, { body, footer, title, buttons, quoted, onSent, image, variant }) {
  if (!proto?.Message?.InteractiveMessage || typeof generateWAMessageFromContent !== 'function') throw new Error('native flow not supported by this Baileys build');
  const IM = proto.Message.InteractiveMessage;
  let header = IM.Header.create({ title: title || '', subtitle: '', hasMediaAttachment: false });
  if (image) {
    if (typeof prepareWAMessageMedia !== 'function') throw new Error('image header not supported by this Baileys build');
    const media = await prepareWAMessageMedia({ image }, { upload: sock.waUploadToServer });
    header = IM.Header.create({ title: '', subtitle: '', hasMediaAttachment: true, imageMessage: media.imageMessage });
  }
  const content = {
    viewOnceMessage: {
      message: {
        messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
        interactiveMessage: IM.create({
          body: IM.Body.create({ text: body }),
          footer: IM.Footer.create({ text: footer || '' }),
          header,
          contextInfo: buttonQuoteOn() ? quoteContext(quoted) : undefined,   // the fake Meta AI card; switch off with .buttontest quote off if buttons stop showing
          nativeFlowMessage: IM.NativeFlowMessage.create({ buttons, messageParamsJson: '' })
        })
      }
    }
  };
  const msg = generateWAMessageFromContent(jid, content, { userJid: sock.user?.id });
  cacheMessage(msg.key.id, msg.message);
  await Promise.race([
    sock.relayMessage(jid, msg.message, { messageId: msg.key.id, additionalNodes: nativeNodes(jid, variant) }),
    new Promise((_, rej) => setTimeout(() => rej(new Error('button send timed out')), 15000))
  ]);
  onSent?.(msg.key.id);
}

// Fork API (@itsliaaa/baileys): the library itself builds the interactive message and its binary nodes.
//   <= 3 choices -> quick-reply buttons, more -> one SELECT button that opens a list.
// BUTTON_QUOTE=0 sends button cards without the quoted (fake Meta) card.
// Live switch: .buttontest quote on|off (saved). Default on: button cards carry the fake Meta AI quote card like every other bot message.
export const buttonQuoteOn = () => {
  const saved = readStore('settings', {}).buttonQuote;
  return typeof saved === 'boolean' ? saved : process.env.BUTTON_QUOTE !== '0';
};
export function setButtonQuote(on) { writeStore('settings', { ...readStore('settings', {}), buttonQuote: Boolean(on) }); return Boolean(on); }
async function sendFork(sock, jid, { body, footer, rows, heading, onSent, image, quoted }) {
  const buttons = rows.length <= 3
    ? rows.map(r => ({ text: clip(r.title, 20), id: r.id }))
    : [{ text: '📋 SELECT', sections: sectionsOf(rows, heading, r => ({ title: clip(r.title, 24), description: clip(r.description, 72), id: r.id, rowId: r.id })) }];
  const content = image ? { image, caption: body, footer: footer || '', buttons } : { text: body, footer: footer || '', buttons };
  const res = await Promise.race([
    sock.sendMessage(jid, content, buttonQuoteOn() && quoted ? { quoted } : undefined),   // quoted = the fake Meta card when enabled
    new Promise((_, rej) => setTimeout(() => rej(new Error('button send timed out')), 20000))
  ]);
  if (res?.key?.id) { onSent?.(res.key.id); if (res.message) cacheMessage(res.key.id, res.message); }   // keep it so WhatsApp's retry can be answered
}

async function sendLegacy(sock, jid, { body, footer, title, rows, heading, quoted, onSent, asButtons }) {
  const res = asButtons
    ? await sock.sendMessage(jid, { text: body, footer, buttons: rows.map(r => ({ buttonId: r.id, buttonText: { displayText: clip(r.title, 20) }, type: 1 })), headerType: 1 }, { quoted })
    : await sock.sendMessage(jid, { text: body, footer, title, buttonText: '📋 SELECT', sections: sectionsOf(rows, heading, r => ({ title: clip(r.title, 24), rowId: r.id })) }, { quoted });
  if (res?.key?.id) onSent?.(res.key.id);
}

function buildButtons(rows, heading, asQuick) {
  return asQuick
    ? rows.map(r => ({ name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: clip(r.title, 20), id: r.id }) }))
    : [{
      name: 'single_select',
      buttonParamsJson: JSON.stringify({
        title: '📋 SELECT',
        sections: sectionsOf(rows, heading, r => ({ header: '', title: clip(r.title, 24), description: clip(r.description, 72), id: r.id }))
      })
    }];
}

// One card with a "copy" button: a tap puts `code` on the clipboard. false = could not be sent.
export async function sendCopyCard(sock, jid, { body, footer, code, label, quoted, onSent }) {
  const buttons = [{ name: 'cta_copy', buttonParamsJson: JSON.stringify({ display_text: label, id: 'copy_code', copy_code: String(code) }) }];
  try {
    await sendNative(sock, jid, { body, footer, title: '', buttons, quoted, onSent });
    return true;
  } catch (error) {
    lastError = `copy button: ${error?.message || error}`;
    console.error('Copy button failed:', error?.message || error);
    return false;
  }
}

/**
 * Menu text (+ optional image) and the SELECT button in ONE message, like a normal "Select Format" card.
 * Only the first 10 rows fit in one list; the rest are returned so the caller can send them separately.
 * Returns { ok, rest }.
 */
// Image headers inside button cards are the part WhatsApp drops most often, so cards are TEXT-ONLY by default
// (same as the .buttontest cards that show). BUTTON_IMAGE=1 turns the logo/poster header back on.
// Live switch: .buttontest image on|off (saved in settings). Without a saved value: env BUTTON_IMAGE, else on.
export const buttonImageOn = () => {
  const saved = readStore('settings', {}).buttonImage;
  if (typeof saved === 'boolean') return saved;
  return process.env.BUTTON_IMAGE !== '0';
};
export function setButtonImage(on) { writeStore('settings', { ...readStore('settings', {}), buttonImage: Boolean(on) }); return Boolean(on); }
let lastError = '';
export const getLastButtonError = () => lastError;

export async function sendMenuCard(sock, jid, { caption, image, heading, rows, footer, quoted, onSent, all = false }) {
  // all: true -> EVERY row goes in the one SELECT list (sections of 10), nothing is left for a "(more)" message
  const first = all ? rows : rows.slice(0, 10);
  const asQuick = rows.length <= 3;
  const buttons = buildButtons(first, heading, asQuick);
  // 1) menu + logo image + button in one message. 2) if the image header fails: same card without the image. 3) caller sends plain text.
  for (const withImage of image && buttonImageOn() ? [true, false] : [false]) {
    if (IS_FORK) {
      try {
        await sendFork(sock, jid, { body: caption, footer, rows: first, heading, onSent, quoted, image: withImage ? image : undefined });
        lastError = '';
        return { ok: true, rest: all ? [] : rows.slice(10) };
      } catch (error) {
        lastError = `fork ${withImage ? 'card+image' : 'card'}: ${error?.message || error}`;
        console.error(`Menu card via library (${withImage ? 'with image' : 'text only'}) failed:`, error?.stack || error?.message || error);
      }
    }
    try {
      await sendNative(sock, jid, { body: caption, footer, title: '', buttons, quoted, onSent, image: withImage ? image : undefined });
      lastError = '';
      return { ok: true, rest: all ? [] : rows.slice(10) };
    } catch (error) {
      lastError = `${withImage ? 'card+image' : 'card'}: ${error?.message || error}`;
      console.error(`Menu card (${withImage ? 'with image' : 'text only'}) failed:`, error?.stack || error?.message || error);
    }
  }
  return { ok: false, rest: rows };
}

/**
 * rows: [{ id, title }]  (id is what comes back when the user taps it)
 * Returns true when every message was sent, false if buttons could not be sent.
 */
export async function sendButtons(sock, jid, { heading, rows, footer, title, quoted, onSent }) {
  if (!rows?.length) return true;
  const asQuick = rows.length <= 3;
  // EVERY row goes in ONE message: a long list is split into sections of 10 inside the same SELECT button.
  const body = `👇 ${heading}`;
  const buttons = buildButtons(rows, heading, asQuick);
  try {
    if (IS_FORK) { try { await sendFork(sock, jid, { body, footer, rows, heading, onSent, quoted }); return true; } catch (e) { console.error('Library buttons failed, trying native flow:', e?.message || e); } }
    await sendNative(sock, jid, { body, footer, title, buttons, quoted, onSent });
  } catch (error) {
    console.error('Native buttons failed, trying legacy buttons:', error?.message || error);
    try { await sendLegacy(sock, jid, { body, footer, title, rows, heading, quoted, onSent, asButtons: asQuick }); }
    catch (e2) { console.error('Legacy buttons failed too:', e2?.message || e2); return false; }
  }
  return true;
}


// Owner command .buttontest: sends the same list button with every node shape (+ the old legacy formats), so the owner can see
// which one this WhatsApp version shows, then saves it with:  .buttontest set <variant>
export async function buttonTest(sock, jid, image) {
  const out = [];
  const list = [{ id: 'cmd:ping', title: '🏓 Ping' }, { id: 'cmd:alive', title: '💚 Alive' }, { id: 'menu:menu', title: '📋 Main menu' }, { id: 'cmd:song', title: '🎵 Song' }];
  const pause = () => new Promise((r) => setTimeout(r, 700));
  const run = async (name, variant, withImage) => {
    try { await sendNative(sock, jid, { body: `TEST ${name}`, footer: 'button test', title: '', buttons: buildButtons(list, 'TEST', false), variant, image: withImage ? image : undefined }); out.push({ name, ok: true }); }
    catch (e) { out.push({ name, ok: false, err: String(e?.message || e).slice(0, 80) }); }
    await pause();
  };
  const runLegacy = async (name, asButtons) => {
    try { await sendLegacy(sock, jid, { body: `TEST ${name}`, footer: 'button test', title: '', rows: asButtons ? list.slice(0, 3) : list, heading: 'TEST', asButtons }); out.push({ name, ok: true }); }
    catch (e) { out.push({ name, ok: false, err: String(e?.message || e).slice(0, 80) }); }
    await pause();
  };
  await run('1 = newbot', 'newbot');
  await run('2 = new', 'new');
  await run('3 = old', 'old');
  await run('4 = plain', 'plain');
  await run('5 = plain + image', 'plain', true);
  await run('6 = new + image', 'new', true);
  await runLegacy('7 = legacy quick buttons', true);
  await runLegacy('8 = legacy list', false);
  return out;
}
export const buttonNodeVariant = getVariant;
