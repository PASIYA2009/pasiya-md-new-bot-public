// Is this message a New Year wish? Small spelling mistakes are accepted.
const distance = (a, b) => {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = row[0]; row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = row[j];
      row[j] = Math.min(up + 1, row[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return row[b.length];
};

export function isNewYearWish(input) {
  const text = String(input || '').toLowerCase().replace(/\u200d/g, '');
  if (!text || text.length > 250) return false;
  // Sinhala script: අවුරුදු / වසර + සුබ / සුභ / වේවා
  if (/(අවුරු|වසර)/.test(text) && /(සුබ|සුභ|වේවා|වෙවා)/.test(text)) return true;
  const words = (text.match(/[a-z]+/g) || []).map((w) => w.replace(/(.)\1+/g, '$1'));   // "happpy" -> "hapy"
  const near = (targets, max) => words.some((w) => targets.some((t) => w[0] === t[0] && distance(w, t) <= max));
  if (words.includes('hny')) return true;
  const happy = near(['hapy'], 1);
  // "newyear" / "nwyear" written as one word
  if (happy && near(['newyear', 'newyer'], 2)) return true;
  if (happy && near(['new', 'nwe', 'nw'], 0) && near(['year', 'yaer', 'yer', 'yr'], 0)) return true;
  // Singlish: suba / subha + awurudu / wasarak
  return near(['suba', 'subha'], 0) && near(['awurudu', 'awurudak', 'aurudu', 'aurudak', 'avurudu', 'wasarak', 'wasarakwewa'], 2);
}
