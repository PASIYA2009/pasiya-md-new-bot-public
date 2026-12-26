// .emojimix : pick a category, a 3x3 emoji grid "mixes" by editing the same message a few times.
// No downloads, no AI call - just local emoji lists + message edits (same trick as .loveyou / .newyear).

export const EMOJI_CATEGORIES = {
  sad: { en: 'Sad', si: 'දුක', emojis: ['😢', '😭', '😞', '😔', '💔', '😿', '🥲', '😩'] },
  fun: { en: 'Fun', si: 'විනෝද', emojis: ['😂', '🤣', '😆', '😜', '🤪', '🥳', '😹', '🙃'] },
  angry: { en: 'Angry', si: 'තරහ', emojis: ['😠', '😡', '🤬', '👿', '💢', '😤', '🔥', '💥'] },
  love: { en: 'Love', si: 'ආදරය', emojis: ['😍', '🥰', '😘', '💕', '💖', '😻', '💘', '❤️'] },
  cool: { en: 'Cool', si: 'කූල්', emojis: ['😎', '🤩', '😏', '🕶️', '✨', '🔥', '🤘', '💪'] },
  cute: { en: 'Cute', si: 'හුරතල්', emojis: ['🥹', '🐻', '🧸', '🌸', '💗', '🙈', '🐣', '🎀'] }
};

export const EMOJI_CATEGORY_LIST = Object.entries(EMOJI_CATEGORIES).map(([id, v]) => ({ id, ...v }));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const pickOne = (arr) => arr[Math.floor(Math.random() * arr.length)];
const grid = (emojis, n = 9) => Array.from({ length: n }, () => pickOne(emojis));
const frame = (label, cells, cols = 3) => {
  const rows = [];
  for (let i = 0; i < cells.length; i += cols) rows.push(cells.slice(i, i + cols).join('   '));
  return `${label}\n\n${rows.join('\n')}`;
};

export function emojiMixListText(prefix = '.') {
  const lines = EMOJI_CATEGORY_LIST.map((c, i) => `${i + 1} ➜ ${c.emojis[0]} *${c.en}*`).join('\n');
  return `🎨 *EMOJI MIX*\n\nCategory ekak number එකකින් හෝ නමින් select කරන්න:\n\n${lines}\n\n${'0 ➜ 📋 Main menu'}\n\nඋදා: *${prefix}emojimix ${EMOJI_CATEGORY_LIST[0].id}*`;
}

export function resolveCategory(input) {
  const t = String(input || '').trim().toLowerCase();
  if (EMOJI_CATEGORIES[t]) return t;
  const bySi = EMOJI_CATEGORY_LIST.find((c) => c.si === t);
  if (bySi) return bySi.id;
  const byEn = EMOJI_CATEGORY_LIST.find((c) => c.en.toLowerCase() === t);
  return byEn ? byEn.id : null;
}

// Edits the same message several times so the grid looks like it is "mixing", then settles on a final frame.
export async function runEmojiMix(sock, jid, catKey, quoted, footer = '') {
  const cat = EMOJI_CATEGORIES[catKey];
  if (!cat) return sock.sendMessage(jid, { text: emojiMixListText() }, { quoted });
  const label = `🎨 *EMOJI MIX - ${cat.en.toUpperCase()}*`;
  let msg;
  try {
    msg = await sock.sendMessage(jid, { text: frame(`${label}\n🔄 Mixing...`, grid(cat.emojis)) }, { quoted });
    for (let i = 0; i < 6; i++) {
      await wait(400);
      await sock.sendMessage(jid, { text: frame(`${label}\n🔄 Mixing...`, grid(cat.emojis)), edit: msg.key });
    }
    await wait(350);
    await sock.sendMessage(jid, { text: `${frame(`${label}\n✨ *Mix ready!*`, grid(cat.emojis))}\n\n${footer}`, edit: msg.key });
  } catch (error) {
    console.error('EmojiMix failed:', error?.message || error);
    if (!msg) return sock.sendMessage(jid, { text: `❌ Emoji mix eka yawanna bari una.\n\n${footer}` }, { quoted });
  }
  return msg;
}
