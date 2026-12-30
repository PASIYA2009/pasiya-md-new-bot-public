// .loveyou2 / .newyear2 : HTML pages from public/cards shown inside the chat (same rich card as the games).
import { readFileSync } from 'fs';
import { generateWAMessageFromContent, proto } from './baileys.js';
import { cacheMessage } from './msg-cache.js';
import { gameContent, baseUrl } from './games.js';

const CARDS = {
  loveyou2: { title: '💖 I Love You', caption: (n) => `💖 *I LOVE YOU${n ? ` ${n}` : ''}* 💖` },
  newyear3: { title: '🎆 New Year 2027', caption: (n) => `🎆 *Happy New Year 2027${n ? ` ${n}` : ''}!* ✨` },
  newyear2: { title: '🎉 Happy New Year 2027', caption: (n) => `🎉 *Happy New Year 2027${n ? ` ${n}` : ''}!* 🎆\nසුබ අලුත් අවුරුද්දක් වේවා! 💫` }
};

export const cleanName = (s) => String(s || '').replace(/[\u0000-\u001f*_~`<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30);

// "[name] [number]" : a trailing phone number is the destination
export function parseCardInput(input) {
  const raw = String(input || '').trim();
  const m = raw.match(/(?:^|\s)(\+?[0-9][0-9\s()-]{7,}[0-9])\s*$/);
  let digits = m ? m[1].replace(/\D/g, '') : '';
  if (/^0\d{9}$/.test(digits)) digits = `94${digits.slice(1)}`;
  return { name: cleanName(m ? raw.slice(0, m.index) : raw), number: digits };
}

// The rich card cannot load files from the server, so a short clip of the song is put inside the HTML.
const songData = () => `data:audio/mp4;base64,${readFileSync(new URL('../public/cards/newyear3-inline.m4a', import.meta.url)).toString('base64')}`;

// false = nothing could be sent
export async function sendCard(sock, jid, kind, name = '') {
  const card = CARDS[kind];
  const link = baseUrl() ? `${baseUrl()}/cards/${kind}.html${name ? `?name=${encodeURIComponent(name)}` : ''}` : '';
  try {
    const safe = JSON.stringify(name).replace(/</g, '\\u003c');
    const html = readFileSync(new URL(`../public/cards/${kind}.html`, import.meta.url), 'utf8').replace('<head>', () => `<head><script>window.PNAME=${safe};window.SND=${JSON.stringify(kind === 'newyear3' ? songData() : '')}</script>`);
    const send = async (content) => {
      const msg = generateWAMessageFromContent(jid, content, { userJid: sock.user?.id });
      cacheMessage(msg.key.id, msg.message);
      await sock.relayMessage(jid, msg.message, { messageId: msg.key.id });
      return msg;
    };
    const sent = await send(gameContent(html, card.title));
    // the edit replay makes clients render the card instead of a "Download" tile
    await send({ botForwardedMessage: { message: { protocolMessage: {
      key: { remoteJid: jid, fromMe: true, id: sent.key.id },
      type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT, editedMessage: sent.message
    } } } });
  } catch (error) { console.error(`${kind} card failed:`, error?.message || error); }
  // a text goes too, so the wish arrives even where the card does not show
  try {
    await sock.sendMessage(jid, { text: `${card.caption(name)}\n\n👆 *උඩ තියෙන Download එක ඔබන්න*${link ? `\n\n▶ ${link}` : ''}\n\n🔗 https://pasiyaofc.vercel.app/bot\n_Powered by Pasidu Eshan_` });
    return true;
  } catch (error) { console.error(`${kind} text failed:`, error?.message || error); return false; }
}
