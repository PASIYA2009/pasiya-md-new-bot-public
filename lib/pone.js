// Pone.rs uploader (plain ESM port of pasiya-pone-uploader, using Node's own fetch / FormData - no extra packages).
//   POST https://pone.rs/upload   form field: files[]
// Env: PONE_ENDPOINT (optional)
const endpoint = () => process.env.PONE_ENDPOINT || 'https://pone.rs/upload';

// Collects every http(s) URL from whatever shape the API answers with.
function findUrls(value, found = []) {
  if (typeof value === 'string') {
    for (const m of value.match(/https?:\/\/[^\s"'<>]+/g) || []) found.push(m.replace(/[),.;]+$/, ''));
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) findUrls(item, found);
  }
  return [...new Set(found)];
}

export async function uploadToPone(buffer, filename = 'file.bin', contentType = 'application/octet-stream') {
  const form = new FormData();
  form.append('files[]', new Blob([buffer], { type: contentType }), filename);
  const res = await fetch(endpoint(), { method: 'POST', body: form, headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(120000) });
  const body = await res.text();
  if (!res.ok) throw new Error(`Pone.rs upload failed (HTTP ${res.status}).`);
  let data = body;
  try { data = JSON.parse(body); } catch {}
  if (data?.success === false) throw new Error(`Pone.rs: ${data.description || data.error || data.message || 'upload failed'}`);
  const urls = findUrls(data);
  if (!urls.length) throw new Error('Pone.rs did not return a file link.');
  return urls[0];
}
