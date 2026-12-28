// Fetch only public video metadata for the draft title.
async function getYouTubeTitle(url) {
  try {
    const endpoint = new URL('https://www.youtube.com/oembed');
    endpoint.searchParams.set('url', url);
    endpoint.searchParams.set('format', 'json');
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(8000) });
    if (response.ok) {
      const data = await response.json();
      if (typeof data.title === 'string' && data.title.trim()) return data.title.trim().slice(0, 240);
    }
  } catch {}
  return 'YouTube video';
}

module.exports = { getYouTubeTitle };
