// YouTube DIRECT download URL scraper - yt-dlp only (no 3rd party API).
// One `yt-dlp --dump-single-json` call -> the googlevideo links of the best audio / video format.
// The call goes through lib/youtube.js (ytdlpJson) so it shares the request queue, bot-check cooldown, cookies and proxy rules of every other yt-dlp call.
// lib/youtube.js downloads the returned links (downloadDirect) and merges video + audio with ffmpeg when needed.
import { ytdlpJson, videoIdOf, isYouTubeLink } from './youtube.js';

async function getInfo(url) {
  if (!isYouTubeLink(url)) throw new Error('Valid YouTube link ekak danna.');
  const data = await ytdlpJson(url, { dumpSingleJson: true, skipDownload: true }, 60000);
  if (!data?.formats?.length) throw new Error('No formats found for this video.');
  return data;
}

// Only plain https files: no HLS / DASH manifests, no storyboards (they have no codec at all).
const isFile = (f) => f?.url && /^https?$/.test(String(f.protocol || 'https').split('_')[0]) && !/m3u8|dash/i.test(String(f.protocol || ''));
const isAudio = (f) => isFile(f) && f.vcodec === 'none' && f.acodec && f.acodec !== 'none';
const isMuxed = (f) => isFile(f) && f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none';
const isVideoOnly = (f) => isFile(f) && f.vcodec && f.vcodec !== 'none' && (!f.acodec || f.acodec === 'none');
const h = (f) => Number(f.height) || 0;
const rate = (f) => Number(f.tbr) || Number(f.abr) || 0;

// m4a first (WhatsApp plays it as it is), then the original language (not a dubbed track), then the highest bitrate. DRC copies are skipped.
export function pickAudio(formats) {
  return formats.filter((f) => isAudio(f) && !/drc/i.test(String(f.format_id)))
    .sort((a, b) => (Number(b.ext === 'm4a') - Number(a.ext === 'm4a')) || ((b.language_preference || 0) - (a.language_preference || 0)) || (rate(b) - rate(a)))[0] || null;
}

// A file that already has sound (normally 360p mp4) - the best one that is not taller than `height`.
export function pickMuxed(formats, height) {
  return formats.filter((f) => isMuxed(f) && f.ext === 'mp4' && h(f) && h(f) <= height).sort((a, b) => (h(b) - h(a)) || (rate(b) - rate(a)))[0] || null;
}

// Video-only H.264 (avc1) mp4 - the only kind WhatsApp plays. Best one <= height, else the smallest there is.
export function pickVideoOnly(formats, height) {
  const list = formats.filter((f) => isVideoOnly(f) && f.ext === 'mp4' && /^avc1/i.test(f.vcodec || '') && h(f)).sort((a, b) => (h(b) - h(a)) || (rate(b) - rate(a)));
  return list.find((f) => h(f) <= height) || list[list.length - 1] || null;
}

const meta = (data, url, fallbackTitle) => ({
  id: data.id || videoIdOf(url),
  title: data.title || fallbackTitle,
  uploader: data.uploader || data.channel || 'Unknown',
  duration: Number(data.duration || 0),
  thumbnail: data.thumbnail || `https://i.ytimg.com/vi/${data.id || videoIdOf(url)}/hqdefault.jpg`
});

// googlevideo links are tied to the headers yt-dlp used (User-Agent etc.): keep them next to the link.
const stream = (f) => ({ url: f.url, ext: f.ext || 'm4a', vcodec: f.vcodec, acodec: f.acodec, abr: f.abr || f.tbr || 0, height: f.height || 0, width: f.width || 0, filesize: f.filesize || 0, filesizeApprox: f.filesize_approx || 0, headers: f.http_headers || null });

// AUDIO direct URL
export async function getAudioUrl(url) {
  const data = await getInfo(url);
  const audio = pickAudio(data.formats);
  if (!audio) throw new Error('Audio format not found.');
  return { ...meta(data, url, 'YouTube audio'), audio: stream(audio) };
}

// VIDEO direct URL: { type: 'combined', video } or { type: 'separate', video, audio } (video has no sound, merge with ffmpeg)
export async function getVideoUrl(url, height = 360) {
  const limit = Math.max(144, Math.min(1080, Number(height) || 360));
  const data = await getInfo(url);
  // 360p and below: the muxed file is enough (the smallest one when everything is taller). Above 360p the HD video + the audio are merged.
  const smallestMuxed = data.formats.filter((f) => isMuxed(f) && f.ext === 'mp4' && h(f)).sort((a, b) => h(a) - h(b))[0] || null;
  const m = pickMuxed(data.formats, limit) || smallestMuxed;
  if (limit <= 360 && m) {
    return { ...meta(data, url, 'YouTube video'), type: 'combined', height: m.height, width: m.width, video: stream(m) };
  }
  const videoOnly = pickVideoOnly(data.formats, limit);
  const audio = pickAudio(data.formats);
  if (videoOnly && audio) return { ...meta(data, url, 'YouTube video'), type: 'separate', height: videoOnly.height, width: videoOnly.width, video: stream(videoOnly), audio: stream(audio) };
  const fallback = pickMuxed(data.formats, 1080) || smallestMuxed;
  if (!fallback) throw new Error('Video format not found.');
  return { ...meta(data, url, 'YouTube video'), type: 'combined', height: fallback.height, width: fallback.width, video: stream(fallback) };
}

// BOTH in one yt-dlp call (audio + video links)
export async function getDirectUrl(url, height = 360) {
  const limit = Math.max(144, Math.min(1080, Number(height) || 360));
  const data = await getInfo(url);
  const audio = pickAudio(data.formats);
  const video = pickMuxed(data.formats, limit) || pickVideoOnly(data.formats, limit);
  return { ...meta(data, url, 'YouTube video'), audioUrl: audio?.url || null, videoUrl: video?.url || null, videoHeight: video?.height || null, type: video && isMuxed(video) ? 'combined' : 'separate' };
}
