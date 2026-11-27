const DATA_API = 'https://www.googleapis.com/youtube/v3';
const ANALYTICS_API = 'https://youtubeanalytics.googleapis.com/v2';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';

export const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
  'https://www.googleapis.com/auth/yt-analytics-monetary.readonly',
];

const jsonOrThrow = async (response) => {
  const text = await response.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  if (!response.ok) {
    const message = body?.error?.message || body?.error_description || `Google API ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    error.details = body;
    throw error;
  }
  return body;
};

export function buildGoogleAuthUrl(config, state) {
  const params = new URLSearchParams({
    client_id: config.google.clientId,
    redirect_uri: config.google.redirectUri,
    response_type: 'code',
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    scope: YOUTUBE_SCOPES.join(' '),
    state,
  });
  return `${AUTH_URL}?${params}`;
}

export async function exchangeCode(config, code) {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: config.google.clientId,
      client_secret: config.google.clientSecret,
      redirect_uri: config.google.redirectUri,
      grant_type: 'authorization_code',
    }),
  });
  const tokens = await jsonOrThrow(response);
  return {
    ...tokens,
    obtained_at: Date.now(),
    expires_at: Date.now() + (Number(tokens.expires_in || 3600) * 1000),
  };
}

export async function refreshAccessToken(config, tokens) {
  if (tokens.access_token && Number(tokens.expires_at || 0) > Date.now() + 60_000) return tokens;
  if (!tokens.refresh_token) throw new Error('انتهت جلسة Google ولا يوجد رمز تحديث. أعد ربط الحساب.');
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: tokens.refresh_token,
      client_id: config.google.clientId,
      client_secret: config.google.clientSecret,
      grant_type: 'refresh_token',
    }),
  });
  const next = await jsonOrThrow(response);
  return {
    ...tokens,
    ...next,
    refresh_token: next.refresh_token || tokens.refresh_token,
    obtained_at: Date.now(),
    expires_at: Date.now() + (Number(next.expires_in || 3600) * 1000),
  };
}

export async function authorized(config, store, callback) {
  const saved = store.getYoutubeTokens();
  if (!saved) {
    const error = new Error('حساب YouTube غير مرتبط');
    error.status = 409;
    throw error;
  }
  const tokens = await refreshAccessToken(config, saved);
  if (tokens.access_token !== saved.access_token) await store.setYoutubeTokens(tokens);
  return callback(tokens.access_token);
}

async function googleGet(url, accessToken) {
  return jsonOrThrow(await fetch(url, {
    headers: { authorization: `Bearer ${accessToken}` },
  }));
}

export async function getChannel(accessToken) {
  const params = new URLSearchParams({ part: 'snippet,statistics,contentDetails', mine: 'true' });
  const data = await googleGet(`${DATA_API}/channels?${params}`, accessToken);
  const item = data.items?.[0];
  if (!item) throw new Error('لم يتم العثور على قناة مرتبطة بهذا الحساب');
  return {
    id: item.id,
    title: item.snippet?.title,
    description: item.snippet?.description,
    thumbnail: item.snippet?.thumbnails?.high?.url || item.snippet?.thumbnails?.default?.url,
    country: item.snippet?.country || null,
    publishedAt: item.snippet?.publishedAt,
    statistics: item.statistics || {},
    uploadsPlaylist: item.contentDetails?.relatedPlaylists?.uploads,
  };
}

export async function getAnalytics(accessToken, { startDate, endDate }) {
  const params = new URLSearchParams({
    ids: 'channel==MINE',
    startDate,
    endDate,
    metrics: 'views,estimatedMinutesWatched,averageViewDuration,subscribersGained,subscribersLost,estimatedRevenue',
    dimensions: 'day',
    sort: 'day',
  });
  try {
    return await googleGet(`${ANALYTICS_API}/reports?${params}`, accessToken);
  } catch (error) {
    // القنوات غير المنضمة إلى برنامج الشركاء لا تستطيع جلب مؤشرات الإيراد.
    if (error.status !== 403) throw error;
    params.set('metrics', 'views,estimatedMinutesWatched,averageViewDuration,subscribersGained,subscribersLost');
    const data = await googleGet(`${ANALYTICS_API}/reports?${params}`, accessToken);
    return { ...data, revenueUnavailable: true };
  }
}

export async function listVideos(accessToken, maxResults = 20) {
  const channel = await getChannel(accessToken);
  if (!channel.uploadsPlaylist) return { channel, videos: [] };
  const playlistParams = new URLSearchParams({
    part: 'snippet,contentDetails',
    playlistId: channel.uploadsPlaylist,
    maxResults: String(Math.max(1, Math.min(50, maxResults))),
  });
  const playlist = await googleGet(`${DATA_API}/playlistItems?${playlistParams}`, accessToken);
  const ids = (playlist.items || []).map((item) => item.contentDetails?.videoId).filter(Boolean);
  if (!ids.length) return { channel, videos: [] };
  const videoParams = new URLSearchParams({
    part: 'snippet,statistics,status,contentDetails',
    id: ids.join(','),
  });
  const videoData = await googleGet(`${DATA_API}/videos?${videoParams}`, accessToken);
  const byId = new Map((videoData.items || []).map((item) => [item.id, item]));
  return { channel, videos: ids.map((id) => byId.get(id)).filter(Boolean) };
}

const ratio = (a, b) => b > 0 ? a / b : 0;

export async function researchNiche(accessToken, query, maxResults = 12) {
  const searchParams = new URLSearchParams({
    part: 'snippet',
    type: 'video',
    q: query,
    order: 'viewCount',
    maxResults: String(Math.max(5, Math.min(25, maxResults))),
    publishedAfter: new Date(Date.now() - 180 * 864e5).toISOString(),
  });
  const search = await googleGet(`${DATA_API}/search?${searchParams}`, accessToken);
  const ids = (search.items || []).map((item) => item.id?.videoId).filter(Boolean);
  if (!ids.length) return { query, score: 0, items: [], note: 'لا توجد نتائج كافية' };
  const statsParams = new URLSearchParams({ part: 'snippet,statistics,contentDetails', id: ids.join(',') });
  const stats = await googleGet(`${DATA_API}/videos?${statsParams}`, accessToken);
  const items = (stats.items || []).map((item) => ({
    id: item.id,
    title: item.snippet?.title,
    channelTitle: item.snippet?.channelTitle,
    publishedAt: item.snippet?.publishedAt,
    thumbnail: item.snippet?.thumbnails?.medium?.url,
    views: Number(item.statistics?.viewCount || 0),
    likes: Number(item.statistics?.likeCount || 0),
    comments: Number(item.statistics?.commentCount || 0),
    engagement: ratio(Number(item.statistics?.likeCount || 0) + Number(item.statistics?.commentCount || 0), Number(item.statistics?.viewCount || 0)),
  }));
  const avgViews = items.reduce((sum, item) => sum + item.views, 0) / items.length;
  const avgEngagement = items.reduce((sum, item) => sum + item.engagement, 0) / items.length;
  const freshCount = items.filter((item) => Date.now() - new Date(item.publishedAt).getTime() < 45 * 864e5).length;
  const score = Math.round(Math.min(100,
    Math.log10(Math.max(10, avgViews)) * 11 +
    Math.min(20, avgEngagement * 650) +
    Math.min(20, freshCount * 3),
  ));
  return {
    query,
    score,
    avgViews: Math.round(avgViews),
    avgEngagement,
    items,
    disclaimer: 'النتيجة مؤشر بحثي تقديري وليست توقعاً مضموناً للأرباح.',
  };
}

export async function updateVideo(accessToken, id, patch) {
  const currentParams = new URLSearchParams({ part: 'snippet,status', id });
  const current = await googleGet(`${DATA_API}/videos?${currentParams}`, accessToken);
  const item = current.items?.[0];
  if (!item) throw new Error('الفيديو غير موجود');
  const body = {
    id,
    snippet: {
      title: patch.title ?? item.snippet.title,
      description: patch.description ?? item.snippet.description,
      categoryId: patch.categoryId ?? item.snippet.categoryId,
      tags: patch.tags ?? item.snippet.tags,
    },
    status: {
      privacyStatus: patch.privacyStatus ?? item.status.privacyStatus,
      selfDeclaredMadeForKids: patch.madeForKids ?? item.status.selfDeclaredMadeForKids,
    },
  };
  const response = await fetch(`${DATA_API}/videos?part=snippet,status`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return jsonOrThrow(response);
}

export async function uploadVideo(accessToken, incoming, metadata) {
  const status = {
    privacyStatus: metadata.publishAt ? 'private' : (metadata.privacyStatus || 'private'),
    selfDeclaredMadeForKids: Boolean(metadata.madeForKids),
    containsSyntheticMedia: Boolean(metadata.containsSyntheticMedia),
  };
  if (metadata.publishAt) status.publishAt = metadata.publishAt;
  const body = {
    snippet: {
      title: metadata.title,
      description: metadata.description || '',
      categoryId: metadata.categoryId || '22',
      tags: metadata.tags || [],
      defaultLanguage: metadata.defaultLanguage || 'ar',
    },
    status,
  };
  const init = await fetch(`${DATA_API.replace('/youtube/v3', '/upload/youtube/v3')}/videos?uploadType=resumable&part=snippet,status`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json; charset=UTF-8',
      'x-upload-content-type': incoming.headers['content-type'] || 'video/mp4',
      ...(incoming.headers['content-length'] ? { 'x-upload-content-length': incoming.headers['content-length'] } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!init.ok) await jsonOrThrow(init);
  const location = init.headers.get('location');
  if (!location) throw new Error('لم ترجع YouTube جلسة رفع صالحة');
  const uploaded = await fetch(location, {
    method: 'PUT',
    headers: {
      'content-type': incoming.headers['content-type'] || 'video/mp4',
      ...(incoming.headers['content-length'] ? { 'content-length': incoming.headers['content-length'] } : {}),
    },
    body: incoming,
    duplex: 'half',
  });
  return jsonOrThrow(uploaded);
}

export async function setThumbnail(accessToken, incoming, videoId) {
  const response = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': incoming.headers['content-type'] || 'image/jpeg',
    },
    body: incoming,
    duplex: 'half',
  });
  return jsonOrThrow(response);
}

export async function postComment(accessToken, videoId, text) {
  const response = await fetch(`${DATA_API}/commentThreads?part=snippet`, {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      snippet: { videoId, topLevelComment: { snippet: { textOriginal: text } } },
    }),
  });
  return jsonOrThrow(response);
}
