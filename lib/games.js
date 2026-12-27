// .games .snake .tetris .car .hill : HTML games shown INSIDE the chat as a rich card.
// Uses WhatsApp's undocumented bot rich message: it may not show on every phone and WhatsApp can change it any time,
// so a browser link is sent with it when the server has a public address.
import { randomUUID, randomBytes } from 'crypto';
import { readFileSync } from 'fs';
import { generateWAMessageFromContent, proto } from './baileys.js';
import { cacheMessage } from './msg-cache.js';

export const GAMES = {
  snake: ['snake', '🐍 Snake 3D View'],
  tetris: ['tetris', '🧱 Tetris 3D View'],
  carracing: ['carracing', '🏎️ 3D Car Racing'],
  hillclimb: ['hillclimb', '🚙 Hill Climb'],
  carrom: ['carrom', '🎯 Carrom (AI / 2 Players)'],
  chess: ['chess', '♟️ Chess (AI / 2 Players)']
};

export const baseUrl = () => {
  const u = process.env.PUBLIC_URL || process.env.RAILWAY_PUBLIC_DOMAIN || '';
  return u ? (/^https?:\/\//.test(u) ? u : `https://${u}`).replace(/\/+$/, '') : '';
};

export function gameContent(html, title) {
  const id = randomUUID();
  const payload = {
    __typename: 'GenAIUnifiedResponse', response_id: id,
    sections: [{ __typename: 'GenAIUnifiedResponseSection', view_model: {
      __typename: 'GenAISingleLayoutViewModel',
      primitive: { __typename: 'GenAIaeacdsnwHtmlPrimitive', trusted_sources: [], payload: html }
    } }]
  };
  // WhatsApp reads this JSON as ASCII: escape emoji and Sinhala
  const json = JSON.stringify(payload).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return {
    messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2, messageSecret: randomBytes(32),
      botMetadata: { pluginMetadata: {}, messageDisclaimerText: title, botResponseId: id } },
    botForwardedMessage: { message: { richResponseMessage: {
      messageType: 1, submessages: [], unifiedResponse: { data: Buffer.from(json) },
      contextInfo: { forwardingScore: 1, isForwarded: true, forwardOrigin: 4, forwardedAiBotMessageInfo: { botJid: '0@bot' } }
    } } }
  };
}

export async function runGame(sock, jid, name, quoted, footer = '') {
  const say = (text) => sock.sendMessage(jid, { text }, { quoted });
  const game = GAMES[name];
  if (!game) return say(`🎮 *PASIYA GAMES*\n\n.snake\n.tetris\n.car\n.hill\n.carrom\n.chess\n\n${footer}`);
  const [file, title] = game;
  const link = baseUrl() ? `${baseUrl()}/games/${file}.html` : '';
  try {
    const html = readFileSync(new URL(`../public/games/${file}.html`, import.meta.url), 'utf8');
    const me = sock.user?.id;
    const send = async (content) => {
      const msg = generateWAMessageFromContent(jid, content, { userJid: me });
      cacheMessage(msg.key.id, msg.message);
      await sock.relayMessage(jid, msg.message, { messageId: msg.key.id });
      return msg;
    };
    const card = await send(gameContent(html, title));
    // an edit replay of the same card makes clients render it instead of showing a "Download" tile
    await send({ botForwardedMessage: { message: { protocolMessage: {
      key: { remoteJid: jid, fromMe: true, id: card.key.id },
      type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT, editedMessage: card.message
    } } } });
  } catch (error) {
    console.error('Game card failed:', error?.message || error);
    return say(link ? `${title}\n▶ ${link}` : '❌ Game eka yawanna bari una.');
  }
  return say(`${title}\n${link ? `Card eka penne naththan: ${link}` : 'Card eka penne naththan WhatsApp update karanna.'}`);
}
