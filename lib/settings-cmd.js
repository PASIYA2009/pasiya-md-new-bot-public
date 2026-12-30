// .settings - the owner changes EVERY setting of the web panel straight from WhatsApp.
//
//   .settings                      -> current values by category + numbered choices (reply with the number)
//   .settings autoreact off        -> change one setting directly
//   .settings mode private
//   .settings botname My Bot
//   .public  .private  .autoreact on  ...   (the old short commands work too, they are routed here)
//
// Menu position is kept in the bot's per-user state ({ kind: 'settings', step, key }); the handler sends every number
// (or the free text on a "text" step) the owner types while that state is alive to handleSettingsReply().
// The values are saved with updateSettings(), the same store the web panel reads and writes, so both always agree.
import { getSettings, updateSettings, getAiMode } from './settings.js';
import { parseEmojiList } from './status.js';
import { syncAutoCall, cleanNumber, MAX_NUMBERS } from './auto-call.js';
import { blockList, blockEntry, blockText } from './sticker-block.js';

export const SETTINGS_TTL = 10 * 60e3;   // the settings menu stays alive for 10 minutes of inactivity

const onoff = (v) => (v ? 'ON ✅' : 'OFF ❌');
const RESET = /^(reset|default|clear|off|none)$/i;

// type: toggle | choice | text | emoji | emojis        (same fields and the same limits as the web panel)
const DEFS = [
  { key: 'mode', icon: '🌐', name: 'Bot Mode', type: 'choice', choices: [['public', '🌐 Public'], ['private', '🔒 Private'], ['grouponly', '👥 Group only'], ['inboxonly', '📩 Inbox only']],
    aliases: ['mode'], note: 'Who can use the bot.' },
  { key: 'replyMode', icon: '🔘', name: 'Reply Mode', type: 'choice', choices: [['both', '🔢+🔘 Number + Button'], ['button', '🔘 Button only'], ['number', '🔢 Number only']],
    aliases: ['replymode', 'buttons', 'button', 'buttonmode'], note: 'How menus are shown.' },
  { key: 'botName', icon: '📝', name: 'Bot Name', type: 'text', max: 40, required: true, aliases: ['botname', 'name'], prompt: 'Send the *new bot name* (max 40 characters).' },
  { key: 'botLogo', icon: '🖼️', name: 'Bot Logo', type: 'info', aliases: ['botlogo', 'logo'], help: '🖼️ *BOT LOGO*\n\nSend / reply to a photo with *.apply logo*\nOr: *.apply logo <image link>*\nDefault again: *.apply logo reset*',
    view: (v) => (/^https?:/i.test(String(v || '')) ? 'Custom ✅' : 'Default') },
  { key: 'reaction', icon: '✨', name: 'Default Reaction', type: 'emoji', aliases: ['reaction', 'react'], prompt: 'Send ONE *emoji* to use as the default reaction.' },
  { key: 'autoReact', icon: '❤️', name: 'Auto React', type: 'toggle', aliases: ['autoreact'] },
  { key: 'premiumSticker', icon: '🌟', name: 'Premium Sticker React', type: 'toggle', aliases: ['premiumsticker', 'stickerreact'] },
  { key: 'premiumStickerWhere', icon: '📍', name: 'Sticker React Where', type: 'choice', choices: [['public', '🌐 Public'], ['private', '🔒 Private'], ['grouponly', '👥 Group only'], ['inboxonly', '📩 Inbox only']],
    aliases: ['stickerwhere', 'stickermode'], note: 'Where stickers replace the emoji react.\nPrivate = only your own chat. Add stickers with .psticker add' },
  { key: 'premiumStickerCount', icon: '🔢', name: 'Stickers Per Message', type: 'choice', choices: [['1', '1 sticker'], ['2', '2 stickers'], ['3', '3 stickers'], ['4', '4 stickers'], ['5', '5 stickers'], ['random', '🎲 Random (1-5)']],
    aliases: ['stickercount'], note: 'How many stickers one message gets.' },
  { key: 'premiumStickerOrder', icon: '🔀', name: 'Sticker Order', type: 'choice', choices: [['random', '🎲 Random'], ['order', '📑 In order']],
    aliases: ['stickerorder'], note: 'Random, or one after another in the saved order.' },
  { key: 'premiumStickerStyle', icon: '💠', name: 'Sticker Style', type: 'choice', choices: [['reaction', '💠 On the message'], ['chat', '💬 Sticker reply']],
    aliases: ['stickerstyle'], note: 'On the message = like an emoji react. Use Sticker reply if it does not show.' },
  { key: 'premiumStickerCollect', icon: '📥', name: 'Collect Stickers', type: 'choice', choices: [['all', '🌍 From everyone'], ['mine', '👑 Only mine'], ['off', '❌ Off']],
    aliases: ['stickercollect'], note: 'Premium stickers seen in chats are saved automatically.' },
  { key: 'premiumStickerFrom', icon: '🗂️', name: 'Sticker List', type: 'choice', choices: [['both', '🗂️ Mine + Shared'], ['mine', '⭐ My favourites'], ['shared', '🌍 Shared only']],
    aliases: ['stickerlist'], note: 'Mine = the 20 you added. Shared = collected by all bots.' },
  { key: 'premiumStickerBlock', icon: '🚫', name: 'Sticker React Block List', type: 'blocklist', aliases: ['stickerblock'],
    prompt: 'Send *numbers / group ids* to BLOCK (commas between).\nTo unblock: *unblock 0771234567*\nSend *reset* to clear the list.\nGroup id: send *.jid* in the group.' },
  { key: 'autoTyping', icon: '⌨️', name: 'Auto Typing', type: 'toggle', aliases: ['autotyping'] },
  { key: 'fakeQuote', icon: '🎭', name: 'Fake Quote', type: 'toggle', aliases: ['fakequote', 'fq'] },
  { key: 'antiDelete', icon: '🗑️', name: 'Anti Delete', type: 'toggle', aliases: ['antidelete'] },
  { key: 'autoVoiceCall', icon: '📞', name: 'Auto Voice Call Answer', type: 'toggle', aliases: ['autocallvoice', 'voicecall'] },
  { key: 'autoVideoCall', icon: '📹', name: 'Auto Video Call Answer', type: 'toggle', aliases: ['autocallvideo', 'videocall'] },
  { key: 'callMode', icon: '🌐', name: 'Auto Call Mode', type: 'choice', choices: [['numbers', '🔒 Selected numbers only'], ['groups', '👥 Group calls only'], ['public', '🌍 All incoming calls']], aliases: ['callmode', 'autocallmode'], note: 'Numbers = only your allow-list. Groups = group calls. Public = any caller.' },
  { key: 'callNumbers', icon: '🔢', name: 'Call Numbers', type: 'numbers', aliases: ['callnumbers'],
    prompt: 'Send the *phone numbers* the bot should answer, separated by commas.\nExample: 0771234567, 94712345678\nSend *reset* to clear the list.' },
  { key: 'callAudio', icon: '🎵', name: 'Voice Call Audio', type: 'media', media: 'audio', aliases: ['callaudio'] },
  { key: 'callVideo', icon: '🎬', name: 'Video Call Video', type: 'media', media: 'video', aliases: ['callvideo'] },
  { key: 'autoViewOnce', icon: '👁️', name: 'Auto View Once', type: 'toggle', aliases: ['autovv', 'autoviewonce'] },
  { key: 'onlineVisibility', icon: '🟢', name: 'Online Visibility', type: 'choice', choices: [['hidden', '🙈 Hidden'], ['everyone', '🌍 Everyone'], ['owner', '👑 Owner only']],
    aliases: ['online', 'onlinevisibility', 'presence'], note: 'Who sees the bot as online / typing.' },
  { key: 'statusSeen', icon: '👀', name: 'Status Seen', type: 'toggle', aliases: ['statusseen'] },
  { key: 'statusReact', icon: '💖', name: 'Status React', type: 'toggle', aliases: ['statusreact'] },
  { key: 'statusEmoji', icon: '😍', name: 'Status Emojis', type: 'emojis', aliases: ['statusemoji', 'statusemojis'],
    prompt: 'Send one or more *emojis* for status auto react, e.g. ❤️ 😍 🔥\nSend *reset* to use the default emoji pool.' },
  { key: 'statusEmojiRandom', icon: '🎲', name: 'Status Emoji Random', type: 'toggle', aliases: ['statusemojirandom', 'statusrandom'] },
  { key: 'welcomeOn', icon: '💌', name: 'Welcome Message', type: 'toggle', aliases: ['welcome', 'welcomemsg'] },
  { key: 'autoReply', icon: '💬', name: 'Auto Reply', type: 'toggle', aliases: ['autoreply'] },
  { key: 'newYearOn', icon: '🎆', name: 'New Year Reply', type: 'toggle', aliases: ['newyear', 'newyearon'] },
  { key: 'newYear3Photo', icon: '📷', name: 'New Year 3 Photo Reply', type: 'toggle', aliases: ['newyear3photo'] },
  { key: 'newYear3Text', icon: '🎉', name: 'New Year 3 Wish Reply', type: 'toggle', aliases: ['newyear3text'] },
  { key: 'newYear2On', icon: '🎇', name: 'New Year 2 Card', type: 'toggle', aliases: ['newyear2'] },
  { key: 'aiMode', icon: '🧠', name: 'AI Mode', type: 'choice', choices: [['cmd', '.ai only'], ['chat', 'Normal chat only'], ['both', '.ai + normal chat'], ['off', 'AI off ❌']],
    aliases: ['aimode', 'aichat'], note: 'When the AI answers.' },
  { key: 'aiName', icon: '🤖', name: 'AI Name', type: 'text', max: 30, aliases: ['ainame'], prompt: 'Send the *new AI name* (max 30 characters).\nSend *reset* to use the default name (PASIYA AI).' },
  { key: 'aiGroups', icon: '👥', name: 'AI in Groups', type: 'toggle', aliases: ['aigroups'] }
];
const BY_KEY = Object.fromEntries(DEFS.map((d) => [d.key, d]));
const BY_ALIAS = {};
for (const d of DEFS) for (const a of [d.key.toLowerCase(), ...d.aliases]) BY_ALIAS[a] = d;
// old one-word commands that already include the value
const VALUE_ALIASES = { public: ['mode', 'public'], private: ['mode', 'private'], grouponly: ['mode', 'grouponly'], 'group-only': ['mode', 'grouponly'], inboxonly: ['mode', 'inboxonly'] };

function valueOf(def, s) {
  if (def.key === 'aiMode') return getAiMode();
  return s[def.key];
}

function show(def, s) {
  const v = valueOf(def, s);
  switch (def.type) {
    case 'toggle': return onoff(v);
    case 'choice': { const c = def.choices.find(([id]) => id === v); return c ? c[1] : String(v ?? '-'); }
    case 'emojis': return String(v || '').trim() || 'default pool';
    case 'info': return def.view(v, s);
    case 'media': return v ? 'Set ✅' : 'None';
    case 'blocklist': { const l = blockList(s); return l.length ? `${l.length} blocked` : 'None'; }
    case 'numbers': return String(v || '').split(',').filter(Boolean).join(', ') || 'None';
    case 'text': return String(v || '').trim() || (def.key === 'aiName' ? 'PASIYA AI (default)' : '-');
    default: return String(v || '-');
  }
}

// text typed by the owner -> { value } or { error }
function parseValue(def, raw) {
  const text = String(raw ?? '').trim();
  switch (def.type) {
    case 'toggle': {
      if (/^(on|enable|enabled|true|1|yes)$/i.test(text)) return { value: true };
      if (/^(off|disable|disabled|false|0|no)$/i.test(text)) return { value: false };
      return { error: 'Use *on* or *off*.' };
    }
    case 'choice': {
      const t = text.toLowerCase();
      const n = Number(t);
      let hit = Number.isInteger(n) && n >= 1 && n <= def.choices.length ? def.choices[n - 1] : def.choices.find(([id, label]) => id === t || label.toLowerCase().replace(/[^a-z]/g, '') === t.replace(/[^a-z]/g, ''));
      if (!hit && (def.key === 'mode' || def.key === 'premiumStickerWhere')) { const m = { 'group-only': 'grouponly', group: 'grouponly', inbox: 'inboxonly', 'inbox-only': 'inboxonly' }[t]; if (m) hit = def.choices.find(([id]) => id === m); }
      if (!hit && def.key === 'replyMode') { const m = { buttons: 'button', numbers: 'number', 'number+button': 'both', 'number + button': 'both' }[t]; if (m) hit = def.choices.find(([id]) => id === m); }
      if (!hit && def.key === 'aiMode') { const m = { ai: 'cmd', command: 'cmd', '.ai': 'cmd', normal: 'chat', normalchat: 'chat', all: 'both', disable: 'off', disabled: 'off' }[t]; if (m) hit = def.choices.find(([id]) => id === m); }
      if (!hit && def.key === 'onlineVisibility') { const m = { show: 'everyone', all: 'everyone', hide: 'hidden', off: 'hidden', me: 'owner' }[t]; if (m) hit = def.choices.find(([id]) => id === m); }
      return hit ? { value: hit[0] } : { error: `Choose a number from *1* to *${def.choices.length}*.` };
    }
    case 'text': {
      if (def.key === 'aiName' && RESET.test(text)) return { value: '' };
      const v = text.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, def.max || 40);
      return v || !def.required ? { value: v } : { error: 'The value cannot be empty.' };
    }
    case 'emoji': {
      const r = text.split(/\s+/)[0].slice(0, 8);
      return r && /\p{Extended_Pictographic}/u.test(r) ? { value: r } : { error: 'Send a real *emoji*.' };
    }
    case 'emojis': {
      if (RESET.test(text)) return { value: '' };
      const list = parseEmojiList(text);
      return list.length ? { value: list.join(' ') } : { error: 'Send one or more *emojis* (or *reset* for the default pool).' };
    }
    case 'blocklist': {
      if (RESET.test(text)) return { value: '' };
      const remove = /^unblock\s+/i.test(text);
      const entries = text.replace(/^(un)?block\s+/i, '').split(/[,;\n]+/).map(blockEntry);
      if (entries.some((e) => !e)) return { error: 'Send numbers like 0771234567 or group ids ending in @g.us.' };
      const set = new Set(blockList());
      for (const e of entries) { if (remove) set.delete(e); else set.add(e); }
      return { value: [...set].join(',') };
    }
    case 'numbers': {
      if (RESET.test(text)) return { value: '' };
      const parts = text.split(/[,;\n]+/).map((p) => p.trim()).filter(Boolean);
      const list = parts.map(cleanNumber);
      if (!list.length || list.some((n) => !n)) return { error: 'Send phone numbers like 0771234567, separated by commas.' };
      if (new Set(list).size > MAX_NUMBERS) return { error: `Maximum ${MAX_NUMBERS} numbers.` };
      return { value: [...new Set(list)].join(',') };
    }
    default: return { error: 'Not supported.' };
  }
}

// The settings menu: values on top, then numbered choices under each category.
const CATEGORIES = [
  ['🤖 Bot Profile', ['botName', 'botLogo', 'reaction']],
  ['⚙️ UI & Work Mode', ['replyMode', 'mode', 'onlineVisibility']],
  ['✨ Auto Features', ['autoReact', 'autoTyping', 'fakeQuote', 'welcomeOn', 'autoReply', 'newYearOn', 'newYear2On', 'newYear3Photo', 'newYear3Text']],
  ['👀 Status', ['statusSeen', 'statusReact', 'statusEmoji', 'statusEmojiRandom']],
  ['🛡️ Protection', ['antiDelete', 'autoViewOnce']],
  ['📞 Auto Call', ['autoVoiceCall', 'callAudio', 'autoVideoCall', 'callVideo', 'callMode', 'callNumbers']],
  ['🌟 Premium Sticker', ['premiumSticker', 'premiumStickerWhere', 'premiumStickerCount', 'premiumStickerOrder', 'premiumStickerStyle', 'premiumStickerCollect', 'premiumStickerFrom', 'premiumStickerBlock']],
  ['🧠 AI', ['aiMode', 'aiName', 'aiGroups']]
];

// Every numbered line of the menu, in the order shown: [{ def, value, label }]  (value undefined = ask for it)
const OPTIONS = CATEGORIES.map(([title, keys]) => [title, keys.flatMap((key) => {
  const def = BY_KEY[key];
  if (def.type === 'toggle') return [{ def, value: true, label: `${def.icon} ${def.name}: ON` }, { def, value: false, label: `${def.icon} ${def.name}: OFF` }];
  if (def.type === 'choice') return def.choices.map(([id, label]) => ({ def, value: id, label: `${def.name}: ${label}` }));
  return [{ def, label: `${def.icon} Change ${def.name}` }];
})]);
const FLAT = OPTIONS.flatMap(([, list]) => list);

const tree = (lines) => lines.map((l, i) => `${i === 0 ? '╭' : i === lines.length - 1 ? '╰' : '│'} ◦ ${l}`).join('\n');
const num = (n) => String(n).padStart(2, '0');

function menuText() {
  const s = getSettings();
  const current = CATEGORIES.map(([title, keys]) => `*${title}*\n${tree(keys.map((k) => `${BY_KEY[k].name} : *${show(BY_KEY[k], s)}*`))}`).join('\n\n');
  let n = 0;
  const choices = OPTIONS.map(([title, list]) => `*${title}*\n${tree(list.map((o) => `*${num(++n)}.* ${o.label}`))}`).join('\n\n');
  return `乂 *S E T T I N G S*\n\n${current}\n\n*Reply with a number:*\n\n${choices}\n\n*0.* ❌ Close`;
}
const menuRows = () => [...FLAT.map((o, i) => ({ id: String(i + 1), title: o.label, description: '' })), { id: '0', title: '❌ Close' }];

// For .help : every setting of the menu, by category, as a command that sets it.
export function settingsHelp(prefix = '.') {
  return CATEGORIES.map(([title, keys]) => `*${title}*\n${keys.map((k) => {
    const d = BY_KEY[k];
    const how = d.type === 'toggle' ? 'on|off' : d.type === 'choice' ? d.choices.map(([id]) => id).join('|')
      : d.type === 'blocklist' || d.type === 'numbers' ? '<numbers>' : d.type === 'text' || d.type === 'emoji' || d.type === 'emojis' ? '<value>' : '';
    return `▫️ ${d.name}\n    ${prefix}settings ${d.aliases[0]}${how ? ` ${how}` : ''}`;
  }).join('\n')}`).join('\n\n');
}

export function makeSettings({ say, card, setState, clearState, footer, hint }) {
  const fresh = () => ({ kind: 'settings', step: 'main', key: '' });

  // Saves one setting and does the small side effects the web panel does too.
  async function apply(ctx, def, value) {
    const patch = { [def.key]: value };
    if (def.key === 'aiMode') patch.aiMode = value;
    if (def.key === 'replyMode') patch.buttonMode = value !== 'number';
    updateSettings(patch);
    if (def.key === 'autoVoiceCall' || def.key === 'autoVideoCall') {
      const problem = await syncAutoCall();
      if (problem) return `⚠️ *${def.name}* saved, but calls could not start: ${problem.slice(0, 150)}`;
    }
    if (def.key === 'onlineVisibility') { try { await ctx.sock.sendPresenceUpdate(value === 'everyone' ? 'available' : 'unavailable'); } catch {} }
    return `✅ *${def.name}* ➜ ${show(def, getSettings())}`;
  }

  async function showMain(ctx, state, note = '') {
    state.step = 'main'; state.key = '';
    setState(ctx.key, state);
    // after a change only a short confirmation: the menu stays active, more numbers can be sent
    if (note) return say(ctx, `${note}\n\n🔢 Send another number, or *.settings* to see the menu.`);
    return card(ctx, `${menuText()}\n\n${hint()}\n\n${footer}`, 'BOT SETTINGS', menuRows());
  }

  async function showChoice(ctx, state, def) {
    state.step = 'choice'; state.key = def.key;
    setState(ctx.key, state);
    const cur = valueOf(def, getSettings());
    const rows = [...def.choices.map(([id, label], i) => ({ id: String(i + 1), title: `${i + 1}. ${label}`.slice(0, 24), description: id === cur ? '✅ current' : '' })), { id: '0', title: '⬅️ Back' }];
    const lines = def.choices.map(([id, label], i) => `${i + 1} ➜ ${label}${id === cur ? ' ✅' : ''}`).join('\n');
    const text = `${def.icon} *${def.name.toUpperCase()}*\n${def.note ? `\n${def.note}\n` : ''}\nNow: *${show(def, getSettings())}*\n\n${lines}\n\n0 ➜ ⬅️ Back\n\n${hint()}\n\n${footer}`;
    return card(ctx, text, def.name.toUpperCase(), rows);
  }

  async function askText(ctx, state, def) {
    state.step = 'text'; state.key = def.key;
    setState(ctx.key, state);
    return say(ctx, `${def.icon} *${def.name.toUpperCase()}*\n\nNow: *${show(def, getSettings())}*\n\n${def.type === 'blocklist' ? `${blockText()}\n\n` : ''}${def.prompt}\n\n↩️ Reply *0* to go back.\n\n${footer}`);
  }

  // Opens the right sub step for one setting (toggle: flips it right away).
  async function open(ctx, state, def) {
    if (def.type === 'media') {
      state.step = 'media'; state.key = def.key;
      setState(ctx.key, state);
      return say(ctx, `${def.icon} *${def.name.toUpperCase()}*\n\nNow: *${show(def, getSettings())}*\n\nSend the *${def.media}* now (or reply to one with *.autocall set*). Up to 5 minutes is played.\n\nSend *reset* to remove it, or *0* to go back.`);
    }
    if (def.type === 'info') {
      setState(ctx.key, state);
      return say(ctx, def.help);
    }
    if (def.type === 'toggle') {
      const note = await apply(ctx, def, !valueOf(def, getSettings()));
      return showMain(ctx, state, note);
    }
    return def.type === 'choice' ? showChoice(ctx, state, def) : askText(ctx, state, def);
  }

  /* .settings            -> the list
     .settings <name>     -> toggles it / opens its choices / asks for the value
     .settings <name> <value> -> sets it directly */
  async function startSettings(ctx, input) {
    const state = fresh();
    const parts = String(input || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return showMain(ctx, state);
    const head = parts.shift().toLowerCase().replace(/^[.:]+/, '');
    let def; let value = parts.join(' ');
    if (VALUE_ALIASES[head]) { def = BY_KEY[VALUE_ALIASES[head][0]]; value = VALUE_ALIASES[head][1]; }
    else def = BY_ALIAS[head.replace(/[_-]/g, '')] || BY_ALIAS[head];
    if (!def) return showMain(ctx, state, `❓ Unknown setting *${head}*. Pick one from the list:`);
    if (!value || def.type === 'info' || def.type === 'media') return open(ctx, state, def);
    const r = parseValue(def, value);
    if (r.error) return say(ctx, `❌ ${r.error}\n\nExample: *.settings ${def.aliases[0]} ${def.type === 'toggle' ? 'on' : def.type === 'choice' ? '1' : '...'}*\n\n${footer}`);
    const note = await apply(ctx, def, r.value);
    return showMain(ctx, state, note);
  }

  // Every message the owner sends while the settings menu is alive (numbers, or free text on a text step).
  async function handleSettingsReply(ctx, state, text) {
    const input = String(text || '').trim();
    const n = Number(input);
    if (state.step === 'main') {
      if (input === '0') { clearState(ctx.key); return say(ctx, `👋 Settings closed.\n\nSend *.settings* to open them again.\n\n${footer}`); }
      const opt = Number.isInteger(n) ? FLAT[n - 1] : null;
      if (!opt) return say(ctx, `❌ Reply with a number from *1* to *${FLAT.length}* (or *0* to close).`);
      if (opt.value === undefined) return open(ctx, state, opt.def);
      return showMain(ctx, state, await apply(ctx, opt.def, opt.value));
    }
    const def = BY_KEY[state.key];
    if (!def || input === '0') return showMain(ctx, state);
    // A menu number typed while a sub step is waiting for something else: run that menu option instead of
    // answering "send numbers like 077..." and leaving the owner stuck there.
    if (/^\d{1,2}$/.test(input) && FLAT[n - 1] && (def.type === 'media' || parseValue(def, input).error)) {
      state.step = 'main'; state.key = '';
      setState(ctx.key, state);
      return handleSettingsReply(ctx, state, input);
    }
    if (def.type === 'media') {
      if (!RESET.test(input)) return say(ctx, `📎 Send the *${def.media}*, or *0* to go back.`);
      return showMain(ctx, state, await apply(ctx, def, ''));
    }
    const r = parseValue(def, input);
    if (r.error) return say(ctx, `❌ ${r.error}\n\n↩️ Reply *0* to go back.`);
    const note = await apply(ctx, def, r.value);
    return showMain(ctx, state, note);
  }

  return { startSettings, handleSettingsReply };
}
