// Single source of truth for every menu. The menu text, the number -> action mapping and the
// button rows are all generated from these lists, so they can never get out of sync.
// Item format: [id, icon, name]

export const MENUS = {
  main: [
    ['download', '📥', 'Download'], ['movie', '🎞️', 'Movie'], ['ai', '🤖', 'AI Assistant'], ['games', '🎮', 'Games'], ['tools', '🛠️', 'Tools'], ['news', '📰', 'News'],
    ['education', '🎓', 'Education'], ['adult', '🔞', '18+'], ['group', '👥', 'Group'], ['system', '⚙️', 'System'], ['owner', '👑', 'Owner']
  ],
  download: [
    ['song', '🎵', 'Song'], ['play', '▶️', 'Play'], ['video', '🎬', 'Video'], ['facebook', '📘', 'Facebook'], ['ig', '📸', 'Instagram'], ['streamable', '📺', 'Streamable'],
    ['tiktok', '🎵', 'TikTok'], ['apk', '📱', 'APK'], ['mediafire', '📁', 'MediaFire'], ['document', '📄', 'Document'], ['gdrive', '💽', 'Google Drive'], ['wallpaper', '🌄', 'Wallpaper'], ['wallpaper2', '🏞️', 'Wallpaper 2'], ['thumbnail', '🖼️', 'Thumbnail']
  ],
  movie: [['sinhalasub', '🍿', 'SinhalaSub'], ['cinesubz', '🎞️', 'CineSubz'], ['baiscopes', '🎬', 'Baiscopes'], ['cartoonlk', '🧩', 'CartoonLK']],
  ai: [['ask', '✨', 'Ask AI'], ['gpt', '🧠', 'GPT'], ['nano', '🍌', 'Nano Banana'], ['aiimg', '🎨', 'AI Image'], ['coder', '💻', 'Coder']],   // AI API Key lives in Owner / Settings (and .aikey), not here
  tools: [['sticker', '🖼️', 'Sticker'], ['asticker', '🔊', 'Audio Sticker'], ['convert', '🔄', 'Convert'], ['search', '🔎', 'Search'], ['getdp', '🖼️', 'Get DP'], ['nic', '🆔', 'NIC Check'], ['setpp', '🖼️', 'Set Full PP'], ['ttspech', '🗣️', 'Text to Speech'], ['qr', '🔳', 'QR Code'], ['tinyurl', '🔗', 'TinyURL'], ['cc', '💱', 'Currency'], ['wikipedia', '📚', 'Wikipedia'], ['webcheck', '🩺', 'Web Check'], ['logo', '🎨', 'Logo Maker'], ['vv', '👁️', 'VV'],
    ['csong', '📡', 'Channel Song'], ['csongcap', '📝', 'CSong Caption'], ['csongch', '📌', 'CSong Channel'], ['jid', '🆔', 'JID'], ['save', '💾', 'Save Status'], ['welcome', '💌', 'Welcome Msg'], ['poll', '📊', 'Poll'], ['autoreply', '💬', 'Auto Reply'], ['loveyou', '💗', 'LoveYou'], ['loveyou2', '💖', 'LoveYou 2'], ['newyear', '🎆', 'New Year'], ['newyear2', 'newyear3', '🎇', 'New Year 2'], ['newyear3', '🎉', 'New Year 3'], ['emojimix', '🎨', 'Emoji Mix'], ['psticker', '🌟', 'Premium Sticker React'], ['settings', '⚙️', 'Bot Settings'], ['apply', '🛠️', 'Apply Logo / Names'], ['autocall', '📞', 'Auto Call Answer'], ['status', '📤', 'Post Status'], ['statusadd', '📇', 'Status Contacts'], ['statusclear', '🧹', 'Clear Status Contacts']],
  games: [['snake', '🐍', 'Snake'], ['tetris', '🧱', 'Tetris'], ['carracing', '🏎️', 'Car Racing'], ['hillclimb', '🚙', 'Hill Climb'], ['carrom', '🎯', 'Carrom'], ['chess', '♟️', 'Chess']],
  news: [['hiru', '🔴', 'Hiru News'], ['derana', '🟠', 'Derana News'], ['itn', '🔵', 'ITN News'], ['siyatha', '🟢', 'Siyatha News'], ['weather', '🌦️', 'Weather'], ['slweather', '🇱🇰', 'SL Weather'], ['cricket', '🏏', 'Live Cricket']],
  education: [['paper', '📚', 'Past Papers']],
  adult: [['ph', '🔞', 'PH Video'], ['xnxx', '🔞', 'XNXX Video'], ['youx', '🔞', 'YOUX Video']],   // 18+ (adults only)
  group: [['gwelcome', '👋', 'Group Welcome'], ['antilink', '🔗', 'Anti-Link'], ['kick', '❌', 'Kick'], ['add', '➕', 'Add']],
  system: [['ping', '🏓', 'Ping'], ['alive', '💚', 'Alive'], ['pair', '🔗', 'Pair'], ['menu', '📋', 'Menu']],
  // Settings are changed on the web panel (.webpass). The Owner item opens the owner profile card.
};

export const TITLES = {
  download: '📥 *DOWNLOAD MENU*', movie: '🎞️ *MOVIE MENU*', ai: '🤖 *AI MENU*', games: '🎮 *GAMES MENU*', tools: '🛠️ *TOOLS MENU*', news: '📰 *NEWS MENU*', education: '🎓 *EDUCATION MENU*', adult: '🔞 *18+ MENU*', group: '👥 *GROUP MENU*',
  system: '⚙️ *SYSTEM MENU*'
};

// Menus that open as sub menus (everything in MENUS except "main").
export const CATEGORIES = new Set(['download', 'movie', 'ai', 'games', 'tools', 'news', 'education', 'adult', 'group', 'system']);

// Only the owner may use these.
export const OWNER_ONLY = new Set([
  'cookies', 'ytcheck', 'botlogo', 'apply', 'autocall', 'status', 'statusadd', 'statusclear', 'aikey', 'webpass', 'settings', 'csong', 'csongcap', 'csongch', 'jid', 'creact', 'followchannel', 'channelreact', 'postreact', 'buttontest', 'save', 'setpp', 'welcome', 'poll', 'autoreply', 'newyear', 'newyear2', 'newyear3', 'psticker'
]);

// Typed command aliases.
export const ALIASES = {
  poststatus: 'status',
  car: 'carracing', racing: 'carracing', hill: 'hillclimb', game: 'games',
  link: 'pair', cartoon: 'cartoonlk', cartoons: 'cartoonlk', paircode: 'pair', hirunews: 'hiru', adaderana: 'derana', ada: 'derana', itnnews: 'itn', siyathanews: 'siyatha', wthr: 'weather', slw: 'slweather', slweather: 'slweather', score: 'cricket', livescore: 'cricket', audiosticker: 'asticker', astc: 'asticker', stickeraudio: 'asticker', dl: 'download', fb: 'facebook', fbdl: 'facebook', tt: 'tiktok', ttdl: 'tiktok', csongchannel: 'csongch', setcsong: 'csongch', csongset: 'csongch', getjid: 'jid', movies: 'movie', ss: 'sinhalasub', sinhala: 'sinhalasub', sinhalasubs: 'sinhalasub', cs: 'cinesubz', cinesub: 'cinesubz', bs: 'baiscopes', baiscope: 'baiscopes', baiscopeslk: 'baiscopes', logomaker: 'logo', makelogo: 'logo', logogen: 'logo', xn: 'xnxx', nicno: 'nic', nicinfo: 'nic', idcard: 'nic', webpassword: 'webpass', webpanel: 'webpass', panel: 'webpass', channelsong: 'csong', csongcaption: 'csongcap', savestatus: 'save', statussave: 'save', ssave: 'save', papers: 'paper', pastpaper: 'paper', pastpapers: 'paper', pp: 'paper', edu: 'education', education: 'education', pornhub: 'ph', fullpp: 'setpp', setdp: 'setpp', setfullpp: 'setpp', setprofile: 'setpp', tts: 'ttspech', ttspeech: 'ttspech', qrcode: 'qr', tiny: 'tinyurl', shorturl: 'tinyurl', short: 'tinyurl', chatgpt: 'gpt', gd: 'gdrive', currency: 'cc', wiki: 'wikipedia', instagram: 'ig', igdl: 'ig', insta: 'ig', streamble: 'streamable', nanobanana: 'nano', flux: 'aiimg', code: 'coder', wp: 'wallpaper', wp2: 'wallpaper2', googledrive: 'gdrive'
};

// Settings now live on the web panel only. If the owner still types one of these, the bot points to the panel.
export const LEGACY_SETTING_COMMANDS = new Set(['settings', 'public', 'private', 'grouponly', 'group-only', 'autoreact', 'autotyping', 'statusseen', 'statusreact', 'replymode', 'buttons', 'button', 'buttonmode', 'mode', 'fakequote', 'fq', 'botname', 'reaction', 'setreact', 'aimode', 'aichat']);

// Every command the bot understands (anything else is ignored silently).
export const COMMANDS = new Set([
  'menu', 'help', 'ping', 'alive', 'pair', 'download', 'ai', 'tools', 'news', 'education', 'ph', 'xnxx', 'youx', 'cinesubz', 'cartoonlk', 'loveyou', 'loveyou2', 'newyear', 'newyear2', 'newyear3', 'games', 'snake', 'tetris', 'carracing', 'hillclimb', 'carrom', 'chess', 'nic', 'group', 'system', 'owner', 'paper',
  'hiru', 'derana', 'itn', 'siyatha', 'weather', 'slweather', 'cricket',
  'song', 'play', 'video', 'facebook', 'tiktok', 'apk', 'mediafire', 'document', 'sinhalasub', 'movie', 'baiscopes', 'logo',
  'sticker', 'asticker', 'convert', 'search', 'getdp', 'thumbnail', 'vv', 'welcome', 'gwelcome', 'poll', 'autoreply', 'emojimix', 'antilink', 'kick', 'add', 'cookies', 'ytcheck',
  'botlogo', 'apply', 'autocall', 'status', 'statusadd', 'statusclear', 'aikey', 'webpass', 'settings', 'csong', 'csongcap', 'csongch', 'jid', 'creact', 'followchannel', 'channelreact', 'postreact', 'buttontest', 'save', 'setpp', 'gpt', 'ttspech', 'qr', 'tinyurl', 'gdrive', 'cc', 'webcheck', 'wallpaper', 'wallpaper2', 'nano', 'aiimg', 'coder', 'ig', 'streamable', 'wikipedia', 'psticker'
]);

// A different reaction for every command. Owner can override any of them with: .setreact <command> <emoji>
export const commandReactions = {
  menu: '📋', help: '📖', ping: '🏓', alive: '💚', pair: '🔗', system: '⚙️',
  download: '📥', song: '🎵', play: '▶️', video: '🎬', facebook: '📘', tiktok: '🎶', apk: '📱', mediafire: '📁', document: '📄', gdrive: '💽', cc: '💱', wikipedia: '📚', ig: '📸', streamable: '📺', nano: '🍌', aiimg: '🖌️', coder: '💻', webcheck: '🩺', wallpaper: '🌄', wallpaper2: '🏞️', sinhalasub: '🍿', movie: '🎞️',
  ai: '🤖', tools: '🛠️', news: '📰', hiru: '🔴', derana: '🟠', itn: '🔵', siyatha: '🟢', weather: '🌦️', slweather: '🇱🇰', cricket: '🏏', sticker: '🖼️', asticker: '🔊', convert: '🔄', search: '🔎', getdp: '🖼️', setpp: '🖼️', gpt: '🧠', ttspech: '🗣️', qr: '🔳', tinyurl: '🔗', thumbnail: '🖼️', vv: '👁️', csong: '📡', csongcap: '📝', csongch: '📌', jid: '🆔', save: '💾', education: '🎓', paper: '📚', adult: '🔞', ph: '🔞', xnxx: '🔞', youx: '🔞', cinesubz: '🎞️', cartoonlk: '🧩', baiscopes: '🎬', logo: '🎨', nic: '🆔',
  group: '👥', welcome: '💌', gwelcome: '👋', poll: '📊', autoreply: '💬', emojimix: '🎨', newyear: '🎆', newyear2: '🎇', newyear3: '🎉', loveyou2: '💖', games: '🎮', snake: '🐍', tetris: '🧱', carracing: '🏎️', hillclimb: '🚙', carrom: '🎯', chess: '♟️', antilink: '🔗', kick: '🚫', add: '➕',
  owner: '👑', settings: '⚙️', public: '🌐', private: '🔒', grouponly: '👥',
  autoreact: '❤️', autotyping: '⌨️', statusseen: '👀', statusreact: '❤️‍🔥', replymode: '🔘', fakequote: '🎭',
  cookies: '🍪', botname: '📝', botlogo: '🖼️', apply: '🛠️', autocall: '📞', status: '📤', statusadd: '📇', statusclear: '🧹', reaction: '✨', setreact: '🎨', psticker: '🌟', aikey: '🔑', aimode: '🧠', webpass: '🔐',
  // replies to a download / search list
  choice: '⏬', pick: '🔗', movie: '🎞️'
};

export function reactionFor(name, settings) {
  return settings.reactions?.[name] || commandReactions[name] || settings.reaction || '✨';
}




// Names shown on the MAIN menu box (the sub menus use the names from MENUS).
export const MAIN_LABELS = {
  download: 'DOWNLOAD HUB', movie: 'MOVIE ZONE', ai: 'AI ASSISTANT', games: 'GAME ZONE', tools: 'TOOLS CENTER', news: 'NEWS ZONE', education: 'EDUCATION HUB', adult: '18+ ZONE',
  group: 'GROUP CONTROL', system: 'SYSTEM', owner: 'OWNER'
};

// Safety net: if WhatsApp returns only the visible button label (e.g. "📥 Download") instead of our id,
// map it back to the id the bot understands.
const norm = (t) => String(t || '').replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();
export function buttonTextToId(text) {
  const t = norm(text);
  if (!t) return null;
  if (t === 'main menu') return 'menu:menu';
  for (const id of Object.keys(MENUS.main.reduce((o, [k]) => (o[k] = 1, o), {}))) {
    if (t === norm(MENUS.main.find(([k]) => k === id)[2])) return `menu:${id}`;
  }
  for (const [cat, items] of Object.entries(MENUS)) {
    if (cat === 'main') continue;
    for (const [id, , name] of items) if (t === norm(name)) return `${cat === 'owner' ? 'owner' : 'cmd'}:${id}`;
  }
  return null;
}
