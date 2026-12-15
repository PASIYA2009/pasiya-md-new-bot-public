import youtubeDlExec from 'youtube-dl-exec';

const YOUTUBE_HOSTS = [
  'youtube.com',
  'www.youtube.com',
  'youtu.be',
  'music.youtube.com',
  'm.youtube.com'
];

function hostnameOf(input) {
  try {
    return new URL(String(input).trim()).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function isYouTubeUrl(input) {
  return YOUTUBE_HOSTS.includes(hostnameOf(input));
}

export function getYouTubeId(input) {
  try {
    const url = new URL(String(input).trim());
    const host = url.hostname.toLowerCase();

    if (host === 'youtu.be') {
      return (
        url.pathname
          .replace(/^\/+/, '')
          .split('/')[0] || null
      );
    }

    if (url.pathname.startsWith('/shorts/')) {
      return (
        url.pathname
          .split('/shorts/')[1]
          ?.split('/')[0] || null
      );
    }

    if (url.pathname.startsWith('/embed/')) {
      return (
        url.pathname
          .split('/embed/')[1]
          ?.split('/')[0] || null
      );
    }

    if (url.pathname.startsWith('/live/')) {
      return (
        url.pathname
          .split('/live/')[1]
          ?.split('/')[0] || null
      );
    }

    return url.searchParams.get('v') || null;
  } catch {
    return null;
  }
}

export function normalizeYouTubeUrl(input) {
  const id = getYouTubeId(input);

  return id
    ? `https://www.youtube.com/watch?v=${id}`
    : null;
}

export function getYouTubeThumbnail(input) {
  const id = getYouTubeId(input);

  return id
    ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
    : null;
}

function cleanError(error) {
  return String(
    error?.stderr ||
    error?.shortMessage ||
    error?.message ||
    'YouTube search failed.'
  )
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/\r/g, '')
    .trim()
    .slice(0, 1000);
}

async function runSearch(source, options) {
  return youtubeDlExec(
    source,
    {
      dumpSingleJson: true,
      flatPlaylist: true,
      skipDownload: true,
      noWarnings: true,
      noCheckCertificates: true,
      noPlaylist: true,
      preferFreeFormats: true,
      retries: 2,
      extractorRetries: 2,
      socketTimeout: 30000,
      jsRuntimes: 'node',
      extractorArgs: 'youtube:player_client=android,web',
      ...options
    }
  );
}

export async function searchYouTube(query, limit = 5) {
  const input = String(query || '').trim();

  if (!input) {
    return {
      query: input,
      provider: 'yt-dlp',
      results: [],
      message: 'Search query is empty.'
    };
  }

  if (isYouTubeUrl(input)) {
    const url =
      normalizeYouTubeUrl(input) || input;

    const id = getYouTubeId(input);

    return {
      query: input,
      provider: 'direct-url',
      results: [
        {
          number: 1,
          id,
          title: 'YouTube Video',
          url,
          thumbnail: getYouTubeThumbnail(input)
        }
      ]
    };
  }

  const count = Math.max(
    1,
    Math.min(Number(limit) || 5, 10)
  );

  try {
    let data;

    try {
      data = await runSearch(
        `ytsearch${count}:${input}`
      );
    } catch (firstError) {
      data = await runSearch(
        `ytsearch${count}:${input}`,
        {
          extractorArgs:
            'youtube:player_client=android'
        }
      );
    }

    const entries = Array.isArray(data?.entries)
      ? data.entries
      : [];

    return {
      query: input,
      provider: 'yt-dlp',

      results: entries.map((item, index) => ({
        number: index + 1,
        id: item.id || null,
        title: item.title || 'Unknown title',

        url:
          item.webpage_url ||
          item.url ||
          (
            item.id
              ? `https://www.youtube.com/watch?v=${item.id}`
              : null
          ),

        duration: item.duration || 0,

        uploader:
          item.uploader ||
          item.channel ||
          null,

        thumbnail:
          item.thumbnail ||
          (
            item.id
              ? `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`
              : null
          )
      }))
    };
  } catch (error) {
    return {
      query: input,
      provider: 'yt-dlp',
      results: [],
      message: cleanError(error)
    };
  }
}
