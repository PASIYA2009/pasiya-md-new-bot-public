// Sri Lanka NIC decoder: birthday, age, gender (and weekday) from an NIC number. Works offline, no API needed.
//   Old NIC : 9 digits + V/X     e.g. 861234567V    -> YY + DDD (day of year, +500 for female) + serial + letter
//   New NIC : 12 digits          e.g. 198612300123  -> YYYY + DDD + serial + check digit
// Sri Lankan NICs count 29 February in EVERY year, so in a non-leap year every day after 28 Feb is shifted by one.
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

export function parseNic(raw) {
  const s = String(raw || '').replace(/[\s-]/g, '').toUpperCase();
  let year, days, type, letter = '';
  if (/^\d{9}[VX]$/.test(s)) { type = 'Old (9 digits)'; year = 1900 + Number(s.slice(0, 2)); days = Number(s.slice(2, 5)); letter = s[9]; }
  else if (/^\d{12}$/.test(s)) { type = 'New (12 digits)'; year = Number(s.slice(0, 4)); days = Number(s.slice(4, 7)); }
  else return { ok: false, error: 'Send a valid NIC: 9 digits + V/X (861234567V) or 12 digits (198612300123).' };

  const female = days > 500;
  if (female) days -= 500;
  const leap = isLeap(year);
  if (days < 1 || days > 366 || (!leap && days === 60)) return { ok: false, error: 'This NIC has an invalid birthday part.' };
  if (!leap && days > 60) days -= 1;                                   // undo the "29 Feb every year" shift
  const born = new Date(Date.UTC(year, 0, days));
  const now = new Date();
  if (year < 1900 || born > now) return { ok: false, error: 'This NIC gives a birthday in the future - it looks wrong.' };

  let y = now.getUTCFullYear() - born.getUTCFullYear();
  let m = now.getUTCMonth() - born.getUTCMonth();
  let d = now.getUTCDate() - born.getUTCDate();
  if (d < 0) { m -= 1; d += new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).getUTCDate(); }
  if (m < 0) { y -= 1; m += 12; }

  let next = Date.UTC(now.getUTCFullYear(), born.getUTCMonth(), born.getUTCDate());
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (next < today) next = Date.UTC(now.getUTCFullYear() + 1, born.getUTCMonth(), born.getUTCDate());
  const daysToBirthday = Math.round((next - today) / 86400000);

  return {
    ok: true, nic: s, type, gender: female ? 'Female' : 'Male',
    year, month: born.getUTCMonth() + 1, day: born.getUTCDate(),
    birthday: `${born.getUTCDate()} ${MONTHS[born.getUTCMonth()]} ${year}`,
    iso: `${year}-${String(born.getUTCMonth() + 1).padStart(2, '0')}-${String(born.getUTCDate()).padStart(2, '0')}`,
    weekday: DAYS[born.getUTCDay()], age: { years: y, months: m, days: d }, daysToBirthday,
    voter: letter === 'V' ? 'Yes (V)' : letter === 'X' ? 'No (X)' : ''
  };
}
