// WhatsApp "sound sticker" (animated sticker that plays audio).
// The vanilla Baileys protobuf does NOT know this message, so it is built by hand (format reverse-engineered by the community,
// see WhiskeySockets/Baileys issue #2932):
//   Message.field134 (FutureProofMessage)
//     .field1  = Message
//        .field26 = StickerMessage (normal fields 1..22)
//           .field26 = AudioMessage (ogg/opus + streamingSidecar)
// A runtime override of proto.Message.encode writes those bytes for MARKED messages only; every other message is encoded as before.
import { createHmac, createCipheriv, hkdfSync, randomBytes } from 'crypto';
import { prepareWAMessageMedia, proto } from './baileys.js';

const SOUND = Symbol.for('pasiya.soundSticker');
const CHUNK = 64 * 1024;

const varint = (n) => { const o = []; n = Number(n); while (n > 127) { o.push((n & 127) | 128); n = Math.floor(n / 128); } o.push(n); return Buffer.from(o); };
export const ld = (field, buf) => Buffer.concat([varint(field * 8 + 2), varint(buf.length), buf]);   // length-delimited protobuf field

// streamingSidecar = HMAC-SHA256(macKey, 64 KiB block + 16 bytes overlap) cut to 10 bytes, for every block of the ENCRYPTED audio.
export function audioSidecar(plain, mediaKey) {
  const k = Buffer.from(hkdfSync('sha256', Buffer.from(mediaKey), Buffer.alloc(32), Buffer.from('WhatsApp Audio Keys'), 112));
  const iv = k.subarray(0, 16), cipherKey = k.subarray(16, 48), macKey = k.subarray(48, 80);
  const c = createCipheriv('aes-256-cbc', cipherKey, iv);
  const enc = Buffer.concat([c.update(plain), c.final()]);
  const parts = [];
  for (let i = 0; i < enc.length; i += CHUNK) parts.push(createHmac('sha256', macKey).update(enc.subarray(i, i + CHUNK + 16)).digest().subarray(0, 10));
  return Buffer.concat(parts);
}

let patched = false;
function patchEncode() {
  if (patched) return;
  const orig = proto.Message.encode;
  proto.Message.encode = function (m, w) {
    const out = orig.call(this, m && m[SOUND] ? {} : m, w);
    if (m && m[SOUND]) out.uint32(134 * 8 + 2).bytes(m[SOUND]);   // field 134 only, nothing else
    return out;
  };
  patched = true;
}

export async function sendSoundSticker(sock, jid, { sticker, audio }) {
  const upload = sock.waUploadToServer?.bind(sock);
  if (!upload) throw new Error('Upload is not ready yet, try again in a moment.');
  const [sMed, aMed] = await Promise.all([
    prepareWAMessageMedia({ sticker }, { upload, jid }),
    prepareWAMessageMedia({ audio, mimetype: 'audio/ogg; codecs=opus', ptt: true }, { upload, jid })
  ]);
  const st = sMed?.stickerMessage, au = aMed?.audioMessage;
  if (!st || !au) throw new Error('Could not prepare the sticker/audio for WhatsApp.');
  st.isAnimated = true;

  const audioBytes = Buffer.from(proto.Message.AudioMessage.encode(proto.Message.AudioMessage.create({
    url: au.url, mimetype: 'audio/ogg; codecs=opus', fileSha256: au.fileSha256, fileLength: au.fileLength, seconds: au.seconds,
    mediaKey: au.mediaKey, fileEncSha256: au.fileEncSha256, directPath: au.directPath, mediaKeyTimestamp: au.mediaKeyTimestamp,
    streamingSidecar: audioSidecar(audio, au.mediaKey)
  })).finish());
  const stickerBytes = Buffer.concat([Buffer.from(proto.Message.StickerMessage.encode(st).finish()), ld(26, audioBytes)]);
  const wrapper = ld(1, ld(26, stickerBytes));          // FutureProofMessage { message: Message { stickerMessage } }

  patchEncode();
  // a normal stickerMessage is kept on the object only so the library sets the right media type; the encoder replaces its bytes
  const message = proto.Message.create({ stickerMessage: st });
  message[SOUND] = wrapper;
  const messageId = '3EB0' + randomBytes(9).toString('hex').toUpperCase();
  await sock.relayMessage(jid, message, { messageId });
  return messageId;
}
