// Fancy unicode fonts + time based greeting used by every menu.
// sansBold       -> 𝗣𝗔𝗦𝗜𝗬𝗔 𝗠𝗗   (box titles)
// sansBoldItalic -> 𝙈𝙀𝘿𝙄𝘼 𝙃𝙐𝘽   (menu items)
const conv = (s, upper, lower, digit) => Array.from(String(s ?? '')).map((ch) => {
  const c = ch.codePointAt(0);
  if (c >= 65 && c <= 90) return String.fromCodePoint(upper + c - 65);
  if (c >= 97 && c <= 122) return String.fromCodePoint(lower + c - 97);
  if (c >= 48 && c <= 57) return String.fromCodePoint(digit + c - 48);
  return ch;
}).join('');

export const sansBold = (s) => conv(String(s ?? '').toUpperCase(), 0x1D5D4, 0x1D5EE, 0x1D7EC);
export const sansBoldItalic = (s) => conv(String(s ?? '').toUpperCase(), 0x1D63C, 0x1D656, 0x1D7EC);

// Change the words / emojis here if you want a different greeting.
export function greetingFor(hour) {
  if (hour >= 4 && hour < 12) return { icon: '🌅', en: 'GOOD MORNING', si: 'සුභ උදෑසනක්!' };
  if (hour >= 12 && hour < 16) return { icon: '🌤️', en: 'GOOD AFTERNOON', si: 'සුභ දහවලක්!' };
  if (hour >= 16 && hour < 19) return { icon: '🌆', en: 'GOOD EVENING', si: 'සුභ සන්ධ්‍යාවක්!' };
  return { icon: '🌙', en: 'GOOD NIGHT', si: 'සුභ රාත්‍රියක්!' };
}
