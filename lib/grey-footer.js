// WhatsApp has no text colours. A line that starts with "> " (quote) is drawn in grey,
// so every "powered by" line in a text / caption is sent that way.
// Button cards already use WhatsApp's own footer line (grey), so `footer` fields are left alone.
import { config } from '../config.js';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LINE = new RegExp(`^[ \\t]*[_*~]*(${esc(config.footer)}|©?[ \\t]*Powered by Pasidu Eshan)[_*~]*[ \\t]*$`, 'gmi');

export const greyText = (text) => (typeof text === 'string' ? text.replace(LINE, '> $1') : text);

export function greyFooter(content) {
  if (!content || typeof content !== 'object') return content;
  let out = content;
  for (const k of ['text', 'caption']) {
    if (typeof out[k] !== 'string') continue;
    const v = greyText(out[k]);
    if (v !== out[k]) out = { ...out, [k]: v };
  }
  return out;
}
