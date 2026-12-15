// .paper - Past papers (Education category). Ported from the PastPaper Pro bot.
//
//   .paper                       -> menu: O/L - A/L - Search - Help - Model - Provincial
//   .paper 2025 O/L ICT Sinhala  -> direct search, the PDF is sent straight away
//
// The user's menu position is kept in the bot's per-user state ({ kind: 'paper', step, ... }); the handler routes every
// number the user types while that state is alive to handlePaperReply().
import { OL_SUBJECTS, AL_SUBJECTS, YEARS } from './paper-data.js';
import { openPaperStream } from './paper-scraper.js';

const PROVINCES = ['Western', 'Central', 'Southern', 'Northern', 'Eastern', 'North Western', 'North Central', 'Uva', 'Sabaragamuwa'];
const MEDIUMS = { 1: 'Sinhala', 2: 'English', 3: 'Tamil' };
const STREAMS = { 1: 'Arts', 2: 'Commerce', 3: 'Science', 4: 'Technology', 5: 'Maths' };
const SITE = String(process.env.PAPER_SITE_URL || 'https://pastpaper-pro.vercel.app/');

export const PAPER_TTL = 30 * 60e3;   // the menu stays alive for 30 minutes of inactivity

const fresh = () => ({ kind: 'paper', step: 'main', exam: '', stream: '', medium: '', subject: '', year: '', paperType: '', province: '' });

const safeFileName = (name) => String(name || '').replace(/[<>:"/\\|?*\x00-\x1F]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100) || 'past-paper';

function errorHint(err) {
  switch (err && err.code) {
    case 'DRIVE_PRIVATE': return 'Google Drive file එක public නැහැ (Anyone with the link කරන්න ඕන).';
    case 'DRIVE_QUOTA': return 'Google Drive download limit එක ඉවරයි. පසුව try කරන්න.';
    case 'TOO_LARGE': return 'PDF එක ලොකු වැඩියි (limit එක ඉක්මවා ඇත).';
    case 'FIRESTORE': return 'Website database එකට connect වෙන්න බැරි වුණා.';
    case 'NOT_PDF': return 'Link එකෙන් PDF එකක් ආවේ නැහැ.';
    case 'NETWORK': return 'Download server එකට connect වෙන්න බැරි වුණා.';
    default: return '';
  }
}

// Only one paper is downloaded / uploaded at a time (small hosts run out of RAM otherwise).
let busy = false;
const waiters = [];
async function acquire() { if (busy) await new Promise((r) => waiters.push(r)); busy = true; }
function release() { const next = waiters.shift(); if (next) next(); else busy = false; }

export function makePaper({ say, card, setState, clearState, footer, hint }) {
  const list = (items) => items.map((x, i) => `${i + 1} ➜ ${x}`).join('\n');
  // Rows for the SELECT button list (the id that comes back is the number the user would have typed).
  const rowsOf = (items, back = '⬅️ Back') => [
    ...items.map((x, i) => { const title = `${i + 1}. ${x}`; return { id: String(i + 1), title, description: title.length > 24 ? String(x) : '' }; }),
    { id: '0', title: back }
  ];
  const BACK = '\n\n0 ➜ ⬅️ Back';
  const body = (head, ask, items, back = BACK) => `${head}\n\n${ask}\n\n${list(items)}${back}\n\n${hint()}\n\n${footer}`;

  /* ───────── menus: every step = { text, heading, rows } (text numbers always shown, rows = tap buttons) ───────── */
  const MAIN = ['📘 O/L Papers', '📕 A/L Papers', '🔎 Search Paper', 'ℹ️ Help', '📝 Model Papers', '🏛️ Provincial Papers'];
  const MEDIUM_ITEMS = ['Sinhala Medium', 'English Medium', 'Tamil Medium'];
  const views = {
    main: () => ({ heading: 'PAST PAPERS', rows: rowsOf(MAIN, '❌ Exit'), text: body('📚 *PAST PAPERS*', 'Paper එකක් ලබාගැනීමට option එකක් තෝරන්න:', MAIN, '\n\n0 ➜ ❌ Exit') }),
    pp_exam: (st) => ({ heading: 'SELECT EXAM', rows: rowsOf(['O/L', 'A/L']), text: body(st.paperType === 'model' ? '📝 *MODEL PAPERS*' : '🏛️ *PROVINCIAL PAPERS*', 'Exam එක තෝරන්න:', ['O/L', 'A/L']) }),
    province: () => ({ heading: 'SELECT PROVINCE', rows: rowsOf(PROVINCES), text: body('🏛️ *PROVINCIAL PAPERS*', 'Province එක තෝරන්න:', PROVINCES) }),
    ol_medium: () => ({ heading: 'SELECT MEDIUM', rows: rowsOf(MEDIUM_ITEMS), text: body('📘 *O/L PAPERS*', 'Medium එක තෝරන්න:', MEDIUM_ITEMS) }),
    al_stream: () => ({ heading: 'SELECT STREAM', rows: rowsOf(['Arts', 'Commerce', 'Science', 'Technology', 'Mathematics']), text: body('📕 *A/L PAPERS*', 'Stream එක තෝරන්න:', ['Arts', 'Commerce', 'Science', 'Technology', 'Mathematics']) }),
    al_medium: (st) => ({ heading: 'SELECT MEDIUM', rows: rowsOf(MEDIUM_ITEMS), text: body(`📚 *A/L ${String(st.stream).toUpperCase()}*`, 'Medium එක තෝරන්න:', MEDIUM_ITEMS) }),
    ol_subject: () => ({ heading: 'SELECT SUBJECT', rows: rowsOf(OL_SUBJECTS), text: body('📚 *O/L SUBJECTS*', 'Subject එක තෝරන්න:', OL_SUBJECTS) }),
    al_subject: (st) => { const l = AL_SUBJECTS[st.stream] || []; return { heading: 'SELECT SUBJECT', rows: rowsOf(l), text: body(`📕 *A/L ${String(st.stream).toUpperCase()} SUBJECTS*`, 'Subject එක තෝරන්න:', l) }; },
    year: () => { const y = YEARS.map(String); return { heading: 'SELECT YEAR', rows: rowsOf(y), text: body('📅 *YEAR SELECT*', 'Year එක තෝරන්න:', y) }; },
    search: () => ({ heading: 'SEARCH PAPER', rows: [{ id: '0', title: '⬅️ Back' }], text: `🔎 *SEARCH PAPER*\n\nSearch format එක:\n\n\`2025 O/L ICT Sinhala\`\n\`2024 O/L Mathematics English\`\n\`2023 A/L ICT Sinhala\`\n\`2024 Model O/L Science Sinhala\`\n\`2023 Western Provincial O/L Mathematics\`\n\nඒ format එකෙන් message එක යවන්න.\n\n0 ➜ ⬅️ Back\n\n${footer}` }),
    help: () => ({ heading: 'PAST PAPER HELP', rows: [{ id: '0', title: '⬅️ Back' }], text: `ℹ️ *PAST PAPER HELP*\n\n1. *.paper* යවන්න\n2. O/L හෝ A/L තෝරන්න\n3. Medium එක තෝරන්න\n4. Subject එක තෝරන්න\n5. Year එක තෝරන්න\n\nඉක්මනින් ගන්න:\n*.paper 2025 O/L ICT Sinhala*\n\n0 ➜ ⬅️ Back\n\n${footer}` })
  };

  const show = (ctx, state, step) => {
    state.step = step;
    setState(ctx.key, state);
    const v = views[step](state);
    return card(ctx, v.text, v.heading, v.rows);   // bot logo + text + tap buttons (or numbered text in NUMBER ONLY mode)
  };

  /* ───────── sending ───────── */
  async function deliver(ctx, criteria, label) {
    await acquire();
    let result = null;
    try {
      result = await openPaperStream(criteria);   // the PDF is opened as a live HTTP stream and piped into WhatsApp
      if (!result) return void await say(ctx, `❌ *Paper එක හමු වුණේ නැහැ.*\n\nSearch: ${label}\n\nවෙන year එකක් හෝ subject එකක් try කරන්න.\n\n${footer}`);
      if (result.tooLarge) return void await say(ctx, `📄 *${result.title}*\n\nFile එක ලොකු නිසා WhatsApp එකට යවන්න බැහැ. මේ link එකෙන් download කරන්න:\n${result.link}\n\n${footer}`);
      await ctx.sock.sendMessage(ctx.jid, {
        document: { stream: result.stream },
        mimetype: 'application/pdf',
        fileName: `${safeFileName(result.title)}.pdf`,
        caption: `📄 ${result.title}\n\n📚 Past Paper Pro\n🌐 Website එක හරහා papers download කරගන්න:\n${SITE}\n\n${footer}`
      }, { quoted: ctx.message });
      console.log('📚 Paper sent (streamed):', result.title);
    } catch (err) {
      console.error('📚 Paper error:', err?.stack || err);
      try { result?.stream?.destroy(); } catch {}
      const hint = errorHint(err);
      await say(ctx, `⚠️ Paper එක ලබාගන්න error එකක් ආවා.\n${hint ? `${hint}\n` : ''}${result?.link ? `\n🔗 Direct link:\n${result.link}\n` : ''}\nටිකකින් නැවත try කරන්න.\n\n${footer}`).catch(() => {});
    } finally {
      try { if (result?.stream && !result.stream.destroyed) result.stream.destroy(); } catch {}
      release();
    }
  }

  async function sendPaper(ctx, s) {
    const label = [s.year, s.paperType === 'model' ? 'Model' : '', s.paperType === 'provincial' ? 'Provincial' : '', s.province, s.exam, s.stream, s.subject, s.medium].filter(Boolean).join(' ');
    await say(ctx, `🔎 *Paper එක හොයනවා...*\n\n${s.paperType === 'model' ? '📝 Model Paper\n' : ''}${s.paperType === 'provincial' ? `🏛️ Provincial Paper${s.province ? ` - ${s.province}` : ''}\n` : ''}📚 ${s.exam}${s.stream ? ` ${s.stream}` : ''}\n📖 ${s.subject}\n🌐 ${s.medium || '-'}\n📅 ${s.year}`);
    console.log('📚 Searching:', label);
    await deliver(ctx, {
      exam: s.exam, stream: s.stream, medium: s.medium, subject: s.subject, year: s.year,
      ...(s.paperType ? { paperType: s.paperType } : {}),
      ...(s.paperType === 'provincial' && s.province ? { province: s.province } : {})
    }, label);
  }

  /* ───────── entry points ───────── */
  // .paper            -> menu
  // .paper <text>     -> direct search
  async function startPaper(ctx, input) {
    const text = String(input || '').trim();
    if (text) {
      await say(ctx, `🔎 *Paper එක හොයනවා...*\n\n${text}`);
      return deliver(ctx, text, text);
    }
    const state = fresh();
    setState(ctx.key, state);
    const v = views.main();
    return card(ctx, v.text, v.heading, v.rows);
  }

  // Back (0): one step up.
  function back(ctx, state) {
    const typed = Boolean(state.paperType);
    const upFromExamMenu = typed ? (state.paperType === 'provincial' ? 'province' : 'pp_exam') : 'main';
    switch (state.step) {
      case 'main': clearState(ctx.key); return say(ctx, `👋 Menu එකෙන් ඉවත් වුණා.\n\n*.paper* යවලා නැවත ආරම්භ කරන්න.\n\n${footer}`);
      case 'help': case 'search': return showMain(ctx, state);
      case 'ol_medium': case 'al_stream': return upFromExamMenu === 'main' ? showMain(ctx, state) : show(ctx, state, upFromExamMenu);
      case 'province': state.province = ''; return show(ctx, state, 'pp_exam');
      case 'pp_exam': return showMain(ctx, state, true);
      case 'al_medium': return show(ctx, state, 'al_stream');
      case 'ol_subject': return show(ctx, state, 'ol_medium');
      case 'al_subject': return show(ctx, state, 'al_medium');
      case 'year': return show(ctx, state, state.exam === 'O/L' ? 'ol_subject' : 'al_subject');
      default: return showMain(ctx, state);
    }
  }
  function showMain(ctx, state, reset = false) {
    if (reset) { state.paperType = ''; state.province = ''; }
    return show(ctx, state, 'main');
  }

  // Every message the user sends while the paper menu is alive (numbers, or free text on the search step).
  async function handlePaperReply(ctx, state, text) {
    const input = String(text || '').trim();
    const n = Number(input);
    const idx = Number.isInteger(n) ? n - 1 : -1;
    if (input === '0') return back(ctx, state);

    switch (state.step) {
      case 'main': {
        if (n === 1) { Object.assign(state, { paperType: '', province: '', exam: 'O/L' }); return show(ctx, state, 'ol_medium'); }
        if (n === 2) { Object.assign(state, { paperType: '', province: '', exam: 'A/L' }); return show(ctx, state, 'al_stream'); }
        if (n === 3) { Object.assign(state, { paperType: '', province: '' }); return show(ctx, state, 'search'); }
        if (n === 4) return show(ctx, state, 'help');
        if (n === 5 || n === 6) { Object.assign(state, { paperType: n === 5 ? 'model' : 'provincial', province: '', exam: '', stream: '', medium: '', subject: '', year: '' }); return show(ctx, state, 'pp_exam'); }
        return;
      }
      case 'pp_exam': {
        if (n !== 1 && n !== 2) return;
        state.exam = n === 1 ? 'O/L' : 'A/L';
        return show(ctx, state, state.paperType === 'provincial' ? 'province' : state.exam === 'O/L' ? 'ol_medium' : 'al_stream');
      }
      case 'province': {
        if (!PROVINCES[idx]) return;
        state.province = PROVINCES[idx];
        return show(ctx, state, state.exam === 'O/L' ? 'ol_medium' : 'al_stream');
      }
      case 'ol_medium': { if (!MEDIUMS[n]) return; state.medium = MEDIUMS[n]; return show(ctx, state, 'ol_subject'); }
      case 'al_stream': { if (!STREAMS[n]) return; state.stream = STREAMS[n]; return show(ctx, state, 'al_medium'); }
      case 'al_medium': { if (!MEDIUMS[n]) return; state.medium = MEDIUMS[n]; return show(ctx, state, 'al_subject'); }
      case 'ol_subject': { if (!OL_SUBJECTS[idx]) return; state.subject = OL_SUBJECTS[idx]; return show(ctx, state, 'year'); }
      case 'al_subject': { const l = AL_SUBJECTS[state.stream] || []; if (!l[idx]) return; state.subject = l[idx]; return show(ctx, state, 'year'); }
      case 'year': {
        if (!YEARS[idx]) return;
        state.year = String(YEARS[idx]);
        if (state.sending) return;
        state.sending = true;
        try { await sendPaper(ctx, state); } finally { state.sending = false; }
        state.step = 'main';
        setState(ctx.key, state);
        return say(ctx, `⬅️ වෙනත් paper එකක් ගන්න *.paper* යවන්න.\n\n${footer}`);
      }
      case 'search': {
        await say(ctx, `🔎 *Paper එක හොයනවා...*\n\n${input}`);
        return deliver(ctx, input, input);
      }
      default: return;   // help: only menu options answer
    }
  }

  return { startPaper, handlePaperReply };
}
