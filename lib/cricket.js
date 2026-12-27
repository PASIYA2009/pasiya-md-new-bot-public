// .cricket : live cricket scores from ESPN's public JSON (no API key). Unofficial API: every field is read defensively.
//   .cricket          -> all matches being played right now
//   .cricket <team>   -> that match with current batters and bowlers   (e.g. .cricket sri lanka)
const HOST = 'https://site.web.api.espn.com/apis';

async function getJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Cricket score server error (${res.status}). Try again shortly.`);
  return res.json();
}

const list = (v) => (Array.isArray(v) ? v : []);
const state = (e) => e?.fullStatus?.type?.state || e?.status;

export async function liveMatches() {
  const data = await getJson(`${HOST}/personalized/v2/scoreboard/header?sport=cricket&region=in&tz=Asia/Colombo`);
  if (!Array.isArray(data?.sports)) throw new Error('The cricket score server sent an unexpected reply.');
  return data.sports.flatMap((s) => list(s.leagues)).flatMap((l) => list(l.events)
    .filter((e) => state(e) === 'in')
    .map((e) => ({ ...e, leagueId: l.id, leagueName: l.name })));
}

// "45.2" overs -> 272 balls
const balls = (overs) => {
  const [o, b = 0] = String(overs).split('.').map(Number);
  return Number.isFinite(o) ? o * 6 + (b || 0) : null;
};

function scoreLine(c) {
  const name = c.displayName || c.name || c.abbreviation || 'Team';
  const score = String(c.score || '').trim();
  if (!score) return `🏳️ *${name}* : yet to bat`;
  const overs = score.match(/\(([\d.]+)(?:\/[\d.]+)?\s*ov/i)?.[1];
  const b = overs ? balls(overs) : null;
  return `🏏 *${name}* : ${score}${b === null ? '' : `\n     ⚾ Balls: ${b}`}`;
}

function matchBlock(e) {
  const lines = [`🏆 ${e.leagueName || 'Cricket'}${e.description ? ` - ${e.description}` : ''}`, ...list(e.competitors).map(scoreLine)];
  const note = e.fullStatus?.summary || e.summary || e.fullStatus?.type?.detail;
  if (note) lines.push(`📢 ${note}`);
  if (e.location) lines.push(`📍 ${e.location}`);
  return lines.join('\n');
}

// Batting / bowling tables of the innings in progress (the summary's "matchcards").
export function playerLines(summary) {
  const cards = list(summary?.matchcards);
  const latest = (kind) => cards.filter((c) => c.headline === kind)
    .sort((a, b) => Number(b.inningsNumber || 0) - Number(a.inningsNumber || 0))[0];
  const bat = latest('Batting');
  const bowl = latest('Bowling');
  const out = [];
  const batters = list(bat?.playerDetails).filter((p) => /not out|batting/i.test(p.dismissal || ''));
  if (batters.length) out.push('', '*🏏 Batting*', ...batters.map((p) => `• ${p.playerName} : ${p.runs} (${p.ballsFaced}b, ${p.fours || 0}x4, ${p.sixes || 0}x6)`));
  const bowlers = list(bowl?.playerDetails);
  if (bowlers.length && (!bat || bowl.inningsNumber === bat.inningsNumber)) out.push('', '*⚾ Bowling*', ...bowlers.map((p) => `• ${p.playerName} : ${p.wickets}/${p.conceded} (${p.overs} ov)`));
  return out;
}

// Second source, used when ESPN's JSON fails or lists nothing: Cricinfo's live score RSS ("*" = batting now).
export async function rssLines() {
  const res = await fetch('https://static.cricinfo.com/rss/livescores.xml', { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Cricket score server error (${res.status}). Try again shortly.`);
  const xml = await res.text();
  return [...xml.matchAll(/<item>[\s\S]*?<title>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/title>/g)]
    .map((m) => m[1].replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").trim())
    .filter((t) => t.includes('*'));
}

export async function getCricket(input = '') {
  const title = '🏏 *LIVE CRICKET*';
  let all = [], failure;
  try { all = await liveMatches(); }
  catch (error) { failure = error; console.error('ESPN cricket failed:', error?.message || error, error?.cause?.code || ''); }
  if (!all.length) {
    try {
      const q = String(input).trim().toLowerCase();
      const lines = (await rssLines()).filter((t) => t.toLowerCase().includes(q));
      if (lines.length) return `${title}\n\n${lines.slice(0, 15).map((t) => `🏏 ${t}`).join('\n\n')}\n\n_* = batting now_`;
    } catch (error) { console.error('Cricinfo RSS failed:', error?.message || error, error?.cause?.code || ''); if (failure) throw failure; }
  }
  if (!all.length) return `${title}\n\nNo match is being played right now.`;
  const q = String(input).trim().toLowerCase();
  const found = q ? all.filter((e) => [e.name, e.shortName, e.leagueName, ...list(e.competitors).flatMap((c) => [c.displayName, c.name, c.abbreviation])]
    .some((v) => String(v || '').toLowerCase().includes(q))) : all;
  if (!found.length) return `${title}\n\nNo live match found for "${q}".\nSend *.cricket* to see all live matches.`;

  if (found.length === 1) {
    const e = found[0];
    let players = [];
    try { players = playerLines(await getJson(`${HOST}/site/v2/sports/cricket/${e.leagueId}/summary?event=${e.id}`)); }
    catch (error) { console.error('Cricket scorecard failed:', error?.message || error); }
    return [title, '', matchBlock(e), ...players].join('\n');
  }
  const more = found.length > 10 ? `\n\n+${found.length - 10} more matches` : '';
  return `${title}\n\n${found.slice(0, 10).map(matchBlock).join('\n\n')}${more}\n\n👉 Batters / bowlers: *.cricket <team name>*`;
}
