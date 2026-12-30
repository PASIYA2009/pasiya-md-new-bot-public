// .help  -> Sinhala (default)      .help en  -> English
// Every command, how to use it, and an example. Owner-only commands are shown to the owner only.

import { settingsHelp } from './settings-cmd.js';

const SECTIONS = [
  {
    icon: '📥',
    title: { si: 'ඩවුන්ලෝඩ්', en: 'DOWNLOAD' },
    items: [
      ['song <name|link>', 'සින්දු download කරන්න (YouTube)', 'Download a song (YouTube)', 'song funk mandala'],
      ['play <name|link>', 'song වගේම', 'Same as song', 'play believer'],
      ['video <name|link>', 'YouTube video download', 'Download a YouTube video', 'video believer'],
      ['facebook <link>  (.fb)', 'Facebook video download', 'Download a Facebook video', 'fb https://facebook.com/...'],
      ['ig <link>', 'Instagram post / reel download', 'Download an Instagram post / reel', 'ig https://instagram.com/reel/...'],
      ['streamable <link>', 'Streamable video download', 'Download a Streamable video', 'streamable https://streamable.com/moo'],
      ['tiktok <link>  (.tt)', 'TikTok video download', 'Download a TikTok video', 'tt https://tiktok.com/...'],
      ['apk <link>', 'APK file link එකකින් download', 'Download an APK from a direct link', 'apk https://site.com/app.apk'],
      ['mediafire <link>', 'MediaFire file download', 'Download a MediaFire file', 'mediafire https://mediafire.com/...'],
      ['gdrive <link>  (.gd)', 'Google Drive file download', 'Download a public Google Drive file', 'gdrive https://drive.google.com/file/d/...'],
      ['wallpaper <search>  (.wp)', 'Wallpaper search (අංකයක් reply කරන්න, 11 = next)', 'Wallpaper search (reply a number, 11 = next)', 'wallpaper nature'],
      ['wallpaper2 <search>  (.wp2)', 'Wallpaper search 2', 'Wallpaper search 2', 'wallpaper2 mountains'],
      ['document <link>', 'ඕනෑම file එකක් link එකෙන් download', 'Download any file from a direct link', 'document https://site.com/a.pdf']
    ]
  },
  {
    icon: '🎞️',
    title: { si: 'චිත්‍රපට', en: 'MOVIES' },
    items: [
      ['sinhalasub <name>  (.ss)', 'සිංහල subtitle movie search කරන්න', 'Search Sinhala-subtitle movies', 'ss spider man'],
      ['cinesubz <name>  (.cs)', 'CineSubz එකෙන් සිංහල subtitle movie download', 'Search & download movies from CineSubz', 'cs avatar'],
      ['baiscopes <name>  (.bs)', 'Baiscopes එකෙන් සිංහල subtitle movie download', 'Search & download movies from Baiscopes', 'bs spider man'],
      ['cartoonlk <name>  (.cartoon)', 'Cartoons.lk එකෙන් cartoon search කරන්න', 'Search cartoons on Cartoons.lk', 'cartoon tom and jerry']
    ]
  },
  {
    icon: '🤖',
    title: { si: 'AI', en: 'AI' },
    items: [
      ['ai <question>', 'AI එකෙන් ප්‍රශ්නයක් අහන්න', 'Ask the AI a question', 'ai Sri Lanka capital?'],
      ['nano <description>', 'Nano Banana AI image', 'Nano Banana AI image', 'nano a cat astronaut'],
      ['aiimg <description>  (.flux)', 'AI image එකක් හදන්න (Flux)', 'Make an AI image (Flux)', 'aiimg a cat on the moon'],
      ['coder <question>  (.code)', 'code ප්‍රශ්න අහන්න', 'Ask a coding question', 'coder reverse a string in python'],
      ['gpt <question>  (.chatgpt)', 'GPT එකෙන් පිළිතුරු ගන්න', 'Get an answer from GPT', 'gpt Write a haiku about rain']
    ]
  },
  {
    icon: '🎮',
    title: { si: 'ගේම්ස්', en: 'GAMES' },
    items: [
      ['games  (.game)', 'Games menu එක', 'Games menu', 'games'],
      ['snake', 'Snake game (3D view)', 'Snake game (3D view)', 'snake'],
      ['tetris', 'Tetris game (3D view)', 'Tetris game (3D view)', 'tetris'],
      ['carracing  (.car)', '3D car race game', '3D car racing game', 'car'],
      ['hillclimb  (.hill)', 'Hill Climb game', 'Hill Climb game', 'hill'],
      ['carrom', 'Carrom (AI හෝ දෙන්නෙක්ට)', 'Carrom (vs AI or 2 players)', 'carrom'],
      ['chess', 'Chess (AI හෝ දෙන්නෙක්ට)', 'Chess (vs AI or 2 players)', 'chess']
    ]
  },
  {
    icon: '🛠️',
    title: { si: 'ටූල්ස්', en: 'TOOLS' },
    items: [
      ['sticker', 'Image/video එකට reply කරලා sticker හදන්න', 'Reply to an image/video to make a sticker', 'sticker'],
      ['asticker', 'Audio sticker හදන්න', 'Make an audio sticker', 'asticker'],
      ['convert <link> <format>', 'file format මාරු කරන්න (media එකට reply කරලත් හරි)', 'Convert file formats (or reply to media)', 'convert https://site.com/a.mp4 mp3'],
      ['search <text>', 'Web search', 'Web search', 'search sri lanka weather'],
      ['nic <number>', 'NIC එකෙන් උපන්දිනය, වයස, ස්ත්‍රී/පුරුෂ භාවය බලන්න', 'Birthday, age and gender from a Sri Lankan NIC', 'nic 861234567V'],
      ['getdp <number>', 'කෙනෙකුගේ profile photo එක ගන්න', "Get someone's profile photo", 'getdp 94771234567'],
      ['ttspech <text>  (.tts)', 'text එක voice එකක් කරන්න (si, en, ta, hi)', 'Text to speech (si, en, ta, hi)', 'tts en Hello there'],
      ['qr <text|link>', 'QR code එකක් හදන්න', 'Make a QR code', 'qr https://example.com'],
      ['tinyurl <link>', 'දිග link එක කෙටි කරන්න', 'Shorten a long link', 'tinyurl https://example.com/long/link'],
      ['logo <text> | <style>', 'AI logo හදන්න (style optional)', 'Make logos from text (style optional)', 'logo Supun ofc | anime'],
      ['thumbnail <youtube link>', 'YouTube thumbnail එක ගන්න', 'Get a YouTube thumbnail', 'thumbnail https://youtu.be/...'],
      ['wikipedia <search>  (.wiki)', 'Wikipedia search (si / en / ta)', 'Search Wikipedia (si / en / ta)', 'wiki Sigiriya'],
      ['cc <amount> <from> <to>', 'මුදල් පරිවර්තනය', 'Currency converter', 'cc 100 USD LKR'],
      ['webcheck <website>', 'website එකක් check කරන්න', 'Check a website', 'webcheck facebook.com'],
      ['vv', 'View-once photo/video එකකට reply කරන්න', 'Reply to a view-once photo/video', 'vv'],
      ['loveyou <name> [number]', 'නමක් ලොකු අකුරින් love animation එකක්', 'Animated love message with a name', 'loveyou Nimal'],
      ['emojimix [category]', 'Category එකක් select කරලා emoji mix animation එකක් (sad/fun/angry/love/cool/cute)', 'Pick a category for an emoji mix animation (sad/fun/angry/love/cool/cute)', 'emojimix love']
    ]
  },
  {
    icon: '📰',
    title: { si: 'ප්‍රවෘත්ති / කාලගුණය', en: 'NEWS / WEATHER' },
    items: [
      ['hiru', 'Hiru News', 'Hiru News', 'hiru'],
      ['derana', 'Ada Derana News  (.ada)', 'Ada Derana News  (.ada)', 'derana'],
      ['itn', 'ITN News', 'ITN News', 'itn'],
      ['siyatha', 'Siyatha News', 'Siyatha News', 'siyatha'],
      ['weather [city]', 'කාලගුණය', 'Weather', 'weather Colombo'],
      ['slweather', 'ශ්‍රී ලංකා කාලගුණ වාර්තාව', 'Sri Lanka weather report', 'slweather'],
      ['cricket [team]', 'දැනට play වෙන cricket match වල live score', 'Live cricket scores', 'cricket sri lanka']
    ]
  },
  {
    icon: '🎓',
    title: { si: 'අධ්‍යාපනය', en: 'EDUCATION' },
    items: [
      ['paper [search]', 'Past papers (O/L, A/L, Model, Provincial)', 'Past papers (O/L, A/L, Model, Provincial)', 'paper 2025 O/L ICT']
    ]
  },
  {
    icon: '🔞',
    title: { si: '18+', en: '18+' },
    items: [
      ['ph <name>', 'වැඩිහිටියන්ට පමණයි (18+)', 'Adults only (18+)', 'ph <video name>'],
      ['xnxx <name>  (.xn)', 'වැඩිහිටියන්ට පමණයි (18+)', 'Adults only (18+)', 'xnxx <video name>'],
      ['youx <name>', 'වැඩිහිටියන්ට පමණයි (18+)', 'Adults only (18+)', 'youx <video name>']
    ]
  },
  {
    icon: '👥',
    title: { si: 'ග්‍රෲප් (group admin ලාට)', en: 'GROUP (group admins)' },
    items: [
      ['gwelcome on/off', 'අලුත් අයට welcome message', 'Welcome message for new members', 'gwelcome on'],
      ['antilink on/off', 'Group එකේ links delete කරන්න (bot admin වෙන්න ඕනේ)', 'Delete links in the group (bot must be admin)', 'antilink on'],
      ['kick <number>', 'කෙනෙක්ව ඉවත් කරන්න (message එකට reply කරලත් හරි)', 'Remove a member (or reply to their message)', 'kick 94771234567'],
      ['add <number>', 'කෙනෙක්ව add කරන්න', 'Add a member', 'add 94771234567']
    ]
  },
  {
    icon: '⚙️',
    title: { si: 'සිස්ටම්', en: 'SYSTEM' },
    items: [
      ['menu', 'ප්‍රධාන menu එක', 'Main menu', 'menu'],
      ['download  (.dl)', 'Download menu එක', 'Download menu', 'download'],
      ['movie  (.movies)', 'Movie menu එක', 'Movie menu', 'movie'],
      ['tools', 'Tools menu එක', 'Tools menu', 'tools'],
      ['news', 'News menu එක', 'News menu', 'news'],
      ['education  (.edu)', 'Education menu එක', 'Education menu', 'education'],
      ['group', 'Group menu එක', 'Group menu', 'group'],
      ['system', 'System menu එක', 'System menu', 'system'],
      ['help [en]', 'මේ උදව් පණිවිඩය (සිංහල) / .help en = English', 'This help (Sinhala) / .help en = English', 'help en'],
      ['ping', 'bot වේගය බලන්න', 'Check bot speed', 'ping'],
      ['alive', 'bot ජීවතුන් අතරද බලන්න', 'Check the bot is alive', 'alive'],
      ['pair <number>', 'ඔයාගේ number එකට bot pair කරන්න', 'Pair the bot to your number', 'pair 94771234567'],
      ['owner', 'Owner ගැන විස්තර', 'Owner info', 'owner']
    ]
  }
];

const OWNER_SECTION = {
  icon: '👑',
  title: { si: 'OWNER පමණයි', en: 'OWNER ONLY' },
  items: [
    ['welcome <text>', 'පළවෙනි message එකට යන welcome text එක', 'Greeting sent once to each new private chat', 'welcome Hi!'],
    ['autoreply <msg | reply>', 'Auto reply දාන්න (on/off, list, del)', 'Add an auto reply (on/off, list, del)', 'autoreply hi | hallo'],
    ['poll <q | a | b>', 'Poll එකක් හදන්න (number / group link / channel link දාන්නත් පුළුවන්)', 'Create a poll (optionally for a number / group / channel)', 'poll Tea? | Yes | No'],
    ['webpass', 'Web settings panel එකේ password (private chat එකේ විතරයි)', 'Web settings panel password (private chat only)', 'webpass'],
    ['apply logo|name|ainame', 'Bot logo (photo එකකට reply කරලා), bot name, AI name මාරු කරන්න', 'Change the bot logo (reply to a photo), bot name or AI name', 'apply name My Bot'],
    ['autocall', 'තෝරපු numbers වලින් එන voice / video call තත්පර 15කින් auto answer කරලා audio / video play කරන්න', 'Auto answer calls from chosen numbers and play audio / video', 'autocall set'],
    ['botlogo <image link>', 'bot logo මාරු කරන්න', 'Change the bot logo', 'botlogo https://...'],
    ['setpp', 'Image එකකට reply කරලා full profile photo set කරන්න', 'Reply to an image to set a full profile photo', 'setpp'],
    ['status [caption]', 'Photo / video එකකට reply කරලා bot number එකේ status එකක් දාන්න', 'Reply to a photo / video to post it as status', 'status Hello'],
    ['statusadd <numbers>', 'Status බලන්න පුළුවන් contacts add කරන්න', 'Add contacts who may see the status', 'statusadd 0771234567'],
    ['statusclear', 'Status contacts list එක මකන්න', 'Clear the status contact list', 'statusclear'],
    ['save', 'Status එකට reply කරලා save කරන්න', 'Reply to a status to save it', 'save'],
    ['jid [number|link]', 'JID ගන්න', 'Get a JID', 'jid 94771234567'],
    ['csong <channel link> <song>', 'Channel එකට සින්දුවක් post කරන්න', 'Post a song to a channel', 'csong https://whatsapp.com/channel/XXXX Believer'],
    ['csongcap <text>', 'csong caption (clear = අයින් කරන්න)', 'csong caption (clear = remove)', 'csongcap Enjoy!'],
    ['csongch <channel link>', 'default channel එක save කරන්න', 'Save a default channel', 'csongch https://whatsapp.com/channel/XXXX'],
    ['postreact <link> <emoji>', 'Post එකකට react', 'React to a post', 'postreact <link> 😍'],
    ['setreact <command> <emoji>', 'command එකක reaction emoji මාරු කරන්න', "Change a command's reaction emoji", 'setreact song 🎧'],
    ['newyear', 'New Year animation (test, schedule, list, del)', 'New Year animation (test, schedule, list, del)', 'newyear test'],
    ['loveyou2 [name] [number]', 'ලස්සන animated love card එකක් (number දුන්නොත් ඒකට යනවා)', 'Animated love card, optionally sent to a number', 'loveyou2 Kasun 0771234567'],
    ['newyear3 test|me|<number>|<group link>|photo on|off|text on|off|cancel', 'සින්දුවත් එක්ක New Year animation', 'New Year animation with the song', 'newyear3 test'],
    ['newyear2 on|off|test|[name] [number]', '2027 අලුත් අවුරුදු HTML card එක', 'New Year 2027 HTML card', 'newyear2 on'],
    ['psticker add|list|del|clear|test', 'React එක වෙනුවට යන stickers (sticker එකකට reply කරලා add)', 'Stickers sent instead of the react (reply to a sticker to add)', 'psticker add'],
    ['psticker block|unblock|blocklist', 'Number / group වලට sticker react නවත්තන්න (number නැතුව නම් මේ chat එක)', 'Block sticker reacts for a number / group (no number = this chat)', 'psticker block 0771234567'],
    ['settings', 'Bot settings WhatsApp එකෙන්ම වෙනස් කරන්න', 'Change bot settings from WhatsApp', 'settings'],
    ['followchannel <link>', 'Channel එකක් follow කරන්න', 'Follow a channel', 'followchannel https://whatsapp.com/channel/XXXX'],
    ['creact <post link> [count]', 'බොට්ලා ඔක්කොම / ගණනක් ලවා post එකකට react', 'React to a post with all or some bots', 'creact <post link> 10'],
    ['channelreact <link> <emoji>', 'Channel එකකට auto react දාන්න', 'Set an auto reaction for a channel', 'channelreact https://whatsapp.com/channel/XXXX ❤️'],
    ['aikey [key|clear]', 'AI API key එක දාන්න / අයින් කරන්න', 'Set or clear the AI API key', 'aikey clear'],
    ['cookies [clear]', 'YouTube / Facebook cookies (main owner)', 'YouTube / Facebook cookies (main owner)', 'cookies'],
    ['ytcheck', 'YouTube downloader settings check (main owner)', 'Check YouTube downloader settings (main owner)', 'ytcheck'],
    ['buttontest', 'Menu buttons test කරන්න', 'Test the menu buttons', 'buttontest']
  ]
};

export function isEnglishArg(arg) {
  return /^(en|eng|english|e)$/i.test(String(arg || '').trim());
}

export function helpText({ lang = 'si', isOwner = false, isEnvOwner = false, prefix = '.', botName = 'PASIYA MD', footer = '' } = {}) {
  const en = lang === 'en';
  const sections = isOwner ? [...SECTIONS, { ...OWNER_SECTION, items: OWNER_SECTION.items.filter(([cmd]) => isEnvOwner || !/^(creact|followchannel|channelreact|aikey|cookies|ytcheck|buttontest)\b/.test(cmd)) }] : SECTIONS;
  const out = [];
  out.push(en ? `📖 *${botName} - HELP*` : `📖 *${botName} - උදව් (HELP)*`);
  out.push(en
    ? `Type the command with the prefix *${prefix}*  (example: *${prefix}song believer*).\n🇱🇰 සිංහලෙන් බලන්න: *${prefix}help*`
    : `Command එක *${prefix}* එක්ක type කරලා send කරන්න  (උදා: *${prefix}song believer*).\n🇬🇧 English: *${prefix}help en*`);
  for (const sec of sections) {
    const lines = sec.items.map(([cmd, si, e, ex]) => `▫️ *${prefix}${cmd}*\n    ${en ? e : si}\n    ${en ? 'e.g.' : 'උදා:'} ${prefix}${ex}`);
    out.push(`${sec.icon} *${en ? sec.title.en : sec.title.si}*\n${lines.join('\n')}`);
  }
  out.push(en
    ? `💡 *${prefix}menu* opens the button menu. In a menu, reply with a number to pick an item.`
    : `💡 *${prefix}menu* ගහලා button menu එක open කරන්න පුළුවන්. Menu එකේදී number එකක් reply කරලා item එකක් තෝරන්න.`);
  if (isOwner) out.push(`🔧 *${en ? 'SETTINGS (owner)' : 'SETTINGS (OWNER)'}*\n${en ? 'Send *' + prefix + 'settings* for the numbered menu, or set one directly:' : 'Number menu එකට *' + prefix + 'settings*, නැත්නම් කෙලින්ම මෙහෙම:'}\n\n${settingsHelp(prefix)}`);
  if (footer) out.push(footer);
  return out.join('\n\n');
}
