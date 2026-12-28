export const config = {
  botName: 'PASIYA MD',
  ownerName: 'PASIDU ESHAN',
  ownerNumber: process.env.OWNER_NUMBER || '',   // several owners: 9471xxxxxxx,9477xxxxxxx
  prefix: process.env.PREFIX || '.',
  sessionId: process.env.SESSION_ID || 'main',
  port: Number(process.env.PORT || process.env.SERVER_PORT || 3000),
  // The web server opens every one of these (the ones that are busy or not allowed are skipped).
  // PORT / SERVER_PORT come from the host; PORTS=3000,26809 replaces the whole list.
  ports: [...new Set(String(process.env.PORTS || [process.env.PORT, process.env.SERVER_PORT, 3000, 24214].filter(Boolean).join(','))
    .split(',').map((p) => Number(p.trim())).filter((p) => Number.isInteger(p) && p > 0 && p < 65536))],
  footer: '©ᴩᴏᴡᴇʀᴅ ʙʏ ᴩᴀꜱɪᴅᴜ ᴇꜱʜᴀɴ',
  imagePath: './media/pasiya-md.jpg'
};
