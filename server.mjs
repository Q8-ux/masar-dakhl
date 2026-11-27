import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, publicConfig } from './lib/config.mjs';
import { JsonStore } from './lib/crypto-store.mjs';
import { SessionManager, parseCookies, sessionCookie, clearSessionCookie, verifyPassword } from './lib/session.mjs';
import {
  authorized,
  buildGoogleAuthUrl,
  exchangeCode,
  getChannel,
  getAnalytics,
  listVideos,
  researchNiche,
  updateVideo,
  uploadVideo,
  setThumbnail,
  postComment,
} from './lib/youtube.mjs';
import { generateText, generateVoice } from './lib/ai.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, 'public');
const config = loadConfig();
const store = new JsonStore(config.dataDir, config.encryptionKey || config.sessionSecret || 'local-development-key');
const sessions = new SessionManager(config.sessionSecret);
const oauthStates = new Map();
const loginAttempts = new Map();

await store.init();

const secureCookies = config.publicUrl.startsWith('https://');
const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

const securityHeaders = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), geolocation=(), payment=()',
  'content-security-policy': "default-src 'self'; img-src 'self' data: https://i.ytimg.com https://yt3.ggpht.com; media-src 'self' blob:; connect-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self' https://accounts.google.com",
};

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { ...securityHeaders, 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), ...extraHeaders });
  res.end(body);
}

function redirect(res, location, extraHeaders = {}) {
  res.writeHead(302, { ...securityHeaders, location, ...extraHeaders });
  res.end();
}

async function readJson(req, limit = 1_000_000) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error('حجم الطلب أكبر من المسموح');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch {
    const error = new Error('صيغة JSON غير صالحة');
    error.status = 400;
    throw error;
  }
}

function sessionFrom(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  return { session: sessions.get(cookies.md_session), cookieValue: cookies.md_session };
}

function requireSession(req) {
  const current = sessionFrom(req);
  if (!current.session) {
    const error = new Error('يلزم تسجيل الدخول');
    error.status = 401;
    throw error;
  }
  return current;
}

function requireCsrf(req, session) {
  if (!verifyPassword(req.headers['x-csrf-token'] || '', session.csrf)) {
    const error = new Error('رمز حماية الطلب غير صالح');
    error.status = 403;
    throw error;
  }
}

function dateDaysAgo(days) {
  return new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
}

function cleanTags(value) {
  if (Array.isArray(value)) return value.map(String).map((x) => x.trim()).filter(Boolean).slice(0, 30);
  return String(value || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 30);
}

async function youtube(callback) {
  return authorized(config, store, callback);
}

function throttleLogin(ip) {
  const now = Date.now();
  const attempts = (loginAttempts.get(ip) || []).filter((at) => now - at < 15 * 60_000);
  if (attempts.length >= 8) {
    const error = new Error('محاولات دخول كثيرة. انتظر 15 دقيقة.');
    error.status = 429;
    throw error;
  }
  attempts.push(now);
  loginAttempts.set(ip, attempts);
}

async function api(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, service: 'masar-dakhl', time: new Date().toISOString() });
  }

  if (req.method === 'GET' && url.pathname === '/api/session') {
    const current = sessionFrom(req);
    let youtubeConnected = false;
    try { youtubeConnected = Boolean(store.getYoutubeTokens()); } catch { youtubeConnected = false; }
    return sendJson(res, 200, {
      authenticated: Boolean(current.session),
      csrf: current.session?.csrf || null,
      youtubeConnected: Boolean(current.session && youtubeConnected),
      config: publicConfig(config),
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/login') {
    throttleLogin(req.socket.remoteAddress || 'unknown');
    const body = await readJson(req, 20_000);
    const allowed = config.demoMode && !config.adminPassword
      ? body.password === 'demo'
      : verifyPassword(body.password || '', config.adminPassword);
    if (!allowed) return sendJson(res, 401, { error: 'كلمة المرور غير صحيحة' });
    const created = sessions.create();
    loginAttempts.delete(req.socket.remoteAddress || 'unknown');
    await store.audit('session.login', { ipHash: crypto.createHash('sha256').update(req.socket.remoteAddress || '').digest('hex').slice(0, 12) });
    await store.persist();
    return sendJson(res, 200, { ok: true, csrf: created.session.csrf }, { 'set-cookie': sessionCookie(created.cookieValue, secureCookies) });
  }

  if (req.method === 'GET' && url.pathname === '/api/oauth/callback') {
    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    const pending = oauthStates.get(state);
    oauthStates.delete(state);
    const current = sessionFrom(req);
    if (!state || !code || !pending || pending.expiresAt < Date.now() || pending.sessionId !== current.session?.id) {
      return redirect(res, '/?oauth=failed');
    }
    const tokens = await exchangeCode(config, code);
    await store.setYoutubeTokens(tokens);
    return redirect(res, '/?oauth=connected');
  }

  const current = requireSession(req);
  const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (isMutation) requireCsrf(req, current.session);

  if (req.method === 'POST' && url.pathname === '/api/logout') {
    sessions.destroy(current.cookieValue);
    return sendJson(res, 200, { ok: true }, { 'set-cookie': clearSessionCookie(secureCookies) });
  }

  if (req.method === 'POST' && url.pathname === '/api/oauth/start') {
    if (!config.google.clientId || !config.google.clientSecret) return sendJson(res, 409, { error: 'بيانات Google OAuth غير مضبوطة على الخادم' });
    const state = crypto.randomBytes(24).toString('base64url');
    oauthStates.set(state, { sessionId: current.session.id, expiresAt: Date.now() + 10 * 60_000 });
    return sendJson(res, 200, { url: buildGoogleAuthUrl(config, state) });
  }

  if (req.method === 'DELETE' && url.pathname === '/api/youtube/connection') {
    await store.clearYoutubeTokens();
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/youtube/overview') {
    const days = Math.max(7, Math.min(365, Number(url.searchParams.get('days') || 28)));
    const data = await youtube(async (accessToken) => {
      const [channel, analytics, videoData] = await Promise.all([
        getChannel(accessToken),
        getAnalytics(accessToken, { startDate: dateDaysAgo(days), endDate: dateDaysAgo(1) }),
        listVideos(accessToken, 12),
      ]);
      return { channel, analytics, videos: videoData.videos };
    });
    return sendJson(res, 200, data);
  }

  if (req.method === 'GET' && url.pathname === '/api/youtube/videos') {
    const data = await youtube((accessToken) => listVideos(accessToken, Number(url.searchParams.get('limit') || 20)));
    return sendJson(res, 200, data);
  }

  if (req.method === 'POST' && url.pathname === '/api/youtube/research') {
    const body = await readJson(req);
    if (!String(body.query || '').trim()) return sendJson(res, 400, { error: 'اكتب مجالاً أو عبارة بحث' });
    const result = await youtube((accessToken) => researchNiche(accessToken, String(body.query).slice(0, 150), body.limit || 12));
    await store.audit('youtube.research', { query: String(body.query).slice(0, 150), score: result.score });
    await store.persist();
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/youtube/upload') {
    const title = String(url.searchParams.get('title') || '').slice(0, 100);
    if (!title) return sendJson(res, 400, { error: 'عنوان الفيديو مطلوب' });
    const metadata = {
      title,
      description: String(url.searchParams.get('description') || '').slice(0, 5000),
      categoryId: String(url.searchParams.get('categoryId') || '22'),
      tags: cleanTags(url.searchParams.get('tags')),
      privacyStatus: ['private', 'unlisted', 'public'].includes(url.searchParams.get('privacyStatus')) ? url.searchParams.get('privacyStatus') : 'private',
      publishAt: url.searchParams.get('publishAt') || null,
      madeForKids: url.searchParams.get('madeForKids') === 'true',
      containsSyntheticMedia: url.searchParams.get('containsSyntheticMedia') === 'true',
      defaultLanguage: 'ar',
    };
    const result = await youtube((accessToken) => uploadVideo(accessToken, req, metadata));
    await store.audit('youtube.video_uploaded', { videoId: result.id, privacyStatus: metadata.privacyStatus, scheduled: Boolean(metadata.publishAt) });
    await store.persist();
    return sendJson(res, 201, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/youtube/thumbnail') {
    const videoId = url.searchParams.get('videoId');
    if (!videoId) return sendJson(res, 400, { error: 'معرّف الفيديو مطلوب' });
    const result = await youtube((accessToken) => setThumbnail(accessToken, req, videoId));
    await store.audit('youtube.thumbnail_set', { videoId });
    await store.persist();
    return sendJson(res, 200, result);
  }

  const videoMatch = url.pathname.match(/^\/api\/youtube\/videos\/([\w-]+)$/);
  if (req.method === 'PATCH' && videoMatch) {
    const body = await readJson(req);
    const result = await youtube((accessToken) => updateVideo(accessToken, videoMatch[1], { ...body, tags: body.tags ? cleanTags(body.tags) : undefined }));
    await store.audit('youtube.video_updated', { videoId: videoMatch[1], fields: Object.keys(body) });
    await store.persist();
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/youtube/comments') {
    const body = await readJson(req);
    if (!body.videoId || !String(body.text || '').trim()) return sendJson(res, 400, { error: 'الفيديو والتعليق مطلوبان' });
    const result = await youtube((accessToken) => postComment(accessToken, body.videoId, String(body.text).slice(0, 9000)));
    await store.audit('youtube.comment_posted', { videoId: body.videoId });
    await store.persist();
    return sendJson(res, 201, result);
  }

  if (req.method === 'GET' && url.pathname === '/api/projects') {
    return sendJson(res, 200, { projects: store.listProjects() });
  }

  if (req.method === 'POST' && url.pathname === '/api/projects') {
    const project = await store.createProject(await readJson(req));
    return sendJson(res, 201, project);
  }

  const projectMatch = url.pathname.match(/^\/api\/projects\/([0-9a-f-]+)$/i);
  if (req.method === 'PATCH' && projectMatch) {
    const project = await store.updateProject(projectMatch[1], await readJson(req));
    return project ? sendJson(res, 200, project) : sendJson(res, 404, { error: 'المشروع غير موجود' });
  }

  if (req.method === 'POST' && url.pathname === '/api/ai/generate') {
    const body = await readJson(req, 2_000_000);
    const result = await generateText(config, body.task, body.input || {});
    await store.audit('ai.generated', { task: body.task, model: result.model });
    await store.persist();
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/ai/voice') {
    const body = await readJson(req, 50_000);
    const voice = await generateVoice(config, body.text || '', body.voiceId);
    res.writeHead(200, { ...securityHeaders, 'content-type': 'audio/mpeg', 'cache-control': 'no-store' });
    for await (const chunk of voice.body) res.write(chunk);
    res.end();
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/audits') {
    return sendJson(res, 200, { audits: store.listAudits(url.searchParams.get('limit')) });
  }

  return sendJson(res, 404, { error: 'المسار غير موجود' });
}

async function serveStatic(req, res, url) {
  const requested = url.pathname === '/' ? '/index.html' : url.pathname;
  const safePath = path.normalize(requested).replace(/^(\.\.(\/|\\|$))+/, '');
  const file = path.join(publicDir, safePath);
  if (!file.startsWith(publicDir)) return sendJson(res, 403, { error: 'مرفوض' });
  try {
    const content = await fs.readFile(file);
    res.writeHead(200, {
      ...securityHeaders,
      'content-type': mimeTypes[path.extname(file)] || 'application/octet-stream',
      'cache-control': path.extname(file) === '.html' ? 'no-cache' : 'public, max-age=3600',
      'content-length': content.length,
    });
    res.end(content);
  } catch (error) {
    if (error.code === 'ENOENT') return serveStatic(req, res, new URL('/index.html', config.publicUrl));
    throw error;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, config.publicUrl);
  try {
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else await serveStatic(req, res, url);
  } catch (error) {
    console.error(JSON.stringify({ level: 'error', path: url.pathname, message: error.message, stack: config.env === 'development' ? error.stack : undefined }));
    if (!res.headersSent) sendJson(res, Number(error.status || 500), { error: error.message || 'حدث خطأ داخلي' });
    else res.destroy();
  }
});

server.listen(config.port, config.host, () => {
  console.log(`مسار الدخل يعمل على ${config.publicUrl}`);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
