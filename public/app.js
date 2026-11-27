const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const state = {
  session: null,
  csrf: null,
  connected: false,
  config: {},
  overview: null,
  projects: [],
  aiTask: 'titles',
};

const pages = {
  overview: ['مركز القرار', 'نظرة عامة'],
  research: ['بحث مبني على البيانات', 'رادار المجالات'],
  projects: ['من الفكرة إلى النشر', 'خط الإنتاج'],
  studio: ['صياغة ومراجعة', 'الاستوديو الذكي'],
  publish: ['تحكم مباشر بالقناة', 'النشر والجدولة'],
  analytics: ['الأرقام الفعلية', 'التحليلات والأرباح'],
  settings: ['الحماية والصلاحيات', 'الربط والإعدادات'],
};

const stageNames = ['بحث المجال', 'الفكرة والعنوان', 'النص والمصادر', 'التعليق الصوتي', 'المرئيات والمونتاج', 'الصورة المصغرة', 'فحص الأصالة', 'النشر والتحليل'];

function escapeHtml(value = '') {
  return String(value).replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]);
}

function toast(message, type = '') {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast show ${type}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.className = 'toast'; }, 3600);
}

async function api(path, options = {}) {
  const opts = { ...options, headers: { ...(options.headers || {}) } };
  const mutation = !['GET', 'HEAD'].includes((opts.method || 'GET').toUpperCase());
  if (mutation && state.csrf) opts.headers['x-csrf-token'] = state.csrf;
  if (opts.body && !(opts.body instanceof Blob) && !(opts.body instanceof File) && typeof opts.body !== 'string') {
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(opts.body);
  }
  const response = await fetch(path, opts);
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : await response.blob();
  if (!response.ok) {
    const error = new Error(data?.error || `تعذر تنفيذ الطلب (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function setBusy(button, busy, text = 'جاري التنفيذ…') {
  if (!button) return;
  if (busy) {
    button.dataset.original = button.textContent;
    button.textContent = text;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.original || button.textContent;
    button.disabled = false;
  }
}

function go(page) {
  if (!pages[page]) return;
  $$('.page').forEach((panel) => panel.classList.toggle('active', panel.dataset.pagePanel === page));
  $$('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.page === page));
  $('#page-kicker').textContent = pages[page][0];
  $('#page-title').textContent = pages[page][1];
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (page === 'analytics' && state.connected && !state.overview) loadOverview();
}

function number(value, compact = true) {
  const num = Number(value || 0);
  return new Intl.NumberFormat('ar-KW', { notation: compact ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(num);
}

function money(value) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(Number(value || 0));
}

function analyticsRows(analytics) {
  const headers = (analytics?.columnHeaders || []).map((header) => header.name);
  return (analytics?.rows || []).map((row) => Object.fromEntries(headers.map((name, index) => [name, row[index]])));
}

function chartSvg(rows, metric = 'views') {
  if (!rows.length) return '<span>لا توجد بيانات للفترة المحددة</span>';
  const values = rows.map((row) => Number(row[metric] || 0));
  const max = Math.max(...values, 1);
  const width = 900;
  const height = 210;
  const pad = 16;
  const points = values.map((value, index) => {
    const x = pad + (index / Math.max(1, values.length - 1)) * (width - pad * 2);
    const y = height - pad - (value / max) * (height - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const area = `${pad},${height - pad} ${points} ${width - pad},${height - pad}`;
  return `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="منحنى المشاهدات">
    <defs><linearGradient id="area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#37a8ff" stop-opacity=".34"/><stop offset="1" stop-color="#37a8ff" stop-opacity="0"/></linearGradient></defs>
    <polygon points="${area}" fill="url(#area)"/>
    <polyline points="${points}" fill="none" stroke="#55baff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
  </svg>`;
}

function updateConnectionUI() {
  const connected = state.connected;
  const mini = $('#connection-mini');
  mini.classList.toggle('on', connected);
  mini.querySelector('span').textContent = connected ? 'يوتيوب مرتبط' : 'يوتيوب غير مرتبط';
  $('#connect-button').textContent = connected ? 'القناة مرتبطة ✓' : 'ربط قناة يوتيوب';
  $('#connect-button').disabled = connected;
  $('#settings-connect').classList.toggle('hidden', connected);
  $('#disconnect-button').classList.toggle('hidden', !connected);
  const setting = $('#youtube-setting-state');
  setting.classList.toggle('on', connected);
  setting.querySelector('span').textContent = connected ? 'مرتبط وآمن' : 'غير مرتبط';
  $('#ready-youtube').classList.toggle('done', connected);
  const aiReady = Boolean(state.config.aiConfigured);
  $('#ready-ai').classList.toggle('done', aiReady);
  $('#ai-state').textContent = aiReady ? 'المولد جاهز' : 'المولد غير مربوط';
  $('#ai-state').className = `badge ${aiReady ? 'safe' : 'warning'}`;
  for (const [id, ready] of [['ai-setting-state', aiReady], ['voice-setting-state', Boolean(state.config.voiceConfigured)]]) {
    const el = $(`#${id}`);
    el.classList.toggle('on', ready);
    el.querySelector('span').textContent = ready ? 'مضبوط وجاهز' : 'غير مضبوط';
  }
  const readiness = 35 + (connected ? 40 : 0) + (aiReady ? 25 : 0);
  $('#readiness-value').textContent = `${readiness}%`;
  $('.meter-ring').style.background = `radial-gradient(circle closest-side, #0b192a 76%, transparent 78% 99%), conic-gradient(#39dfd1 0 ${readiness}%, rgba(255,255,255,.08) ${readiness}%)`;
}

async function bootstrap() {
  try {
    const session = await api('/api/session');
    state.session = session;
    state.csrf = session.csrf;
    state.connected = session.youtubeConnected;
    state.config = session.config || {};
    if (session.config?.demoMode) {
      $('#mode-badge').textContent = 'وضع تطوير — دون أرباح وهمية';
      $('#login-help').textContent = 'في المعاينة المحلية استخدم كلمة demo إذا لم تُضبط كلمة مرور.';
    }
    if (session.authenticated) showApp();
    else showLogin();
  } catch (error) {
    showLogin();
    toast(error.message, 'error');
  }
}

function showLogin() {
  $('#login-screen').classList.remove('hidden');
  $('#app-shell').classList.add('hidden');
}

async function showApp() {
  $('#login-screen').classList.add('hidden');
  $('#app-shell').classList.remove('hidden');
  updateConnectionUI();
  handleOauthMessage();
  await loadProjects();
  if (state.connected) await loadOverview();
}

function handleOauthMessage() {
  const status = new URLSearchParams(location.search).get('oauth');
  if (!status) return;
  const el = $('#oauth-message');
  el.classList.remove('hidden');
  if (status === 'connected') {
    el.textContent = 'تم ربط قناة يوتيوب بنجاح. جارٍ تحميل البيانات الحقيقية.';
    state.connected = true;
    updateConnectionUI();
    loadOverview();
  } else {
    el.textContent = 'لم يكتمل ربط الحساب. تحقق من إعداد OAuth وحاول مرة أخرى.';
  }
  history.replaceState({}, '', '/');
}

async function connectYoutube() {
  if (state.connected) return;
  try {
    const result = await api('/api/oauth/start', { method: 'POST', body: {} });
    location.assign(result.url);
  } catch (error) { toast(error.message, 'error'); }
}

async function loadOverview(days = 28) {
  if (!state.connected) return;
  const button = $('#refresh-button');
  setBusy(button, true, 'تحديث…');
  try {
    const data = await api(`/api/youtube/overview?days=${days}`);
    state.overview = data;
    renderOverview(data);
    renderVideos(data.videos || []);
  } catch (error) {
    if (error.status === 401 || error.status === 409) {
      state.connected = false;
      updateConnectionUI();
    }
    toast(error.message, 'error');
  } finally { setBusy(button, false); }
}

function renderOverview(data) {
  const rows = analyticsRows(data.analytics);
  const totals = rows.reduce((acc, row) => ({
    views: acc.views + Number(row.views || 0),
    watch: acc.watch + Number(row.estimatedMinutesWatched || 0),
    gained: acc.gained + Number(row.subscribersGained || 0),
    lost: acc.lost + Number(row.subscribersLost || 0),
    revenue: acc.revenue + Number(row.estimatedRevenue || 0),
  }), { views: 0, watch: 0, gained: 0, lost: 0, revenue: 0 });
  $('#kpi-views').textContent = number(totals.views);
  $('#kpi-watch').textContent = number(totals.watch);
  $('#kpi-subs').textContent = number(totals.gained - totals.lost, false);
  $('#kpi-revenue').textContent = data.analytics?.revenueUnavailable ? 'غير متاح' : money(totals.revenue);
  $('#kpi-views-note').textContent = data.channel?.title || 'القناة المرتبطة';
  $('#kpi-revenue-note').textContent = data.analytics?.revenueUnavailable ? 'القناة غير مؤهلة أو الصلاحية غير متاحة' : 'بيان فعلي من YouTube Analytics';
  $('#overview-chart').innerHTML = chartSvg(rows);
  $('#analytics-chart').innerHTML = chartSvg(rows);
}

function renderVideos(videos) {
  const root = $('#video-table');
  if (!videos.length) {
    root.innerHTML = '<div class="empty-state compact"><b>لا توجد فيديوهات</b><span>ستظهر الفيديوهات بعد أول رفع.</span></div>';
    return;
  }
  root.innerHTML = `<table class="video-table"><thead><tr><th>الفيديو</th><th>المشاهدات</th><th>الإعجابات</th><th>التعليقات</th><th>الحالة</th><th>تحكم</th></tr></thead><tbody>${videos.map((video) => `
    <tr><td><div class="video-title-cell"><img src="${escapeHtml(video.snippet?.thumbnails?.default?.url || '')}" alt=""><span>${escapeHtml(video.snippet?.title || '')}</span></div></td><td>${number(video.statistics?.viewCount, false)}</td><td>${number(video.statistics?.likeCount, false)}</td><td>${number(video.statistics?.commentCount, false)}</td><td>${escapeHtml(video.status?.privacyStatus || '')}</td><td><button class="manage-video" data-video-id="${escapeHtml(video.id)}">إدارة</button></td></tr>`).join('')}</tbody></table>`;
  $$('.manage-video', root).forEach((button) => button.addEventListener('click', () => openVideoManager(button.dataset.videoId)));
}

function openVideoManager(videoId) {
  const video = (state.overview?.videos || []).find((item) => item.id === videoId);
  if (!video) return toast('تعذر تحميل بيانات الفيديو.', 'error');
  $('#video-id').value = video.id;
  $('#video-title').value = video.snippet?.title || '';
  $('#video-description').value = video.snippet?.description || '';
  $('#video-privacy').value = video.status?.privacyStatus || 'private';
  $('#video-thumbnail').value = '';
  $('#video-comment').value = '';
  $('#video-dialog').showModal();
}

async function updateManagedVideo(event) {
  event.preventDefault();
  const videoId = $('#video-id').value;
  const button = event.submitter;
  setBusy(button, true, 'حفظ…');
  try {
    await api(`/api/youtube/videos/${encodeURIComponent(videoId)}`, { method: 'PATCH', body: {
      title: $('#video-title').value,
      description: $('#video-description').value,
      privacyStatus: $('#video-privacy').value,
    } });
    toast('تم تحديث الفيديو على YouTube.');
    $('#video-dialog').close();
    await loadOverview(Number($('#analytics-days').value || 28));
  } catch (error) { toast(error.message, 'error'); }
  finally { setBusy(button, false); }
}

async function uploadManagedThumbnail() {
  const file = $('#video-thumbnail').files[0];
  if (!file) return toast('اختر صورة JPG أو PNG.', 'error');
  const button = $('#thumbnail-submit');
  setBusy(button, true, 'رفع…');
  try {
    await api(`/api/youtube/thumbnail?videoId=${encodeURIComponent($('#video-id').value)}`, { method: 'POST', headers: { 'content-type': file.type || 'image/jpeg' }, body: file });
    toast('تم تغيير الصورة المصغرة.');
    $('#video-thumbnail').value = '';
  } catch (error) { toast(error.message, 'error'); }
  finally { setBusy(button, false); }
}

async function postManagedComment() {
  const text = $('#video-comment').value.trim();
  if (!text) return toast('اكتب التعليق أولاً.', 'error');
  const button = $('#comment-submit');
  setBusy(button, true, 'نشر…');
  try {
    await api('/api/youtube/comments', { method: 'POST', body: { videoId: $('#video-id').value, text } });
    toast('تم نشر التعليق باسم القناة.');
    $('#video-comment').value = '';
  } catch (error) { toast(error.message, 'error'); }
  finally { setBusy(button, false); }
}

async function loadProjects() {
  try {
    const data = await api('/api/projects');
    state.projects = data.projects || [];
    renderProjects();
  } catch (error) { toast(error.message, 'error'); }
}

function renderProjects() {
  const root = $('#project-list');
  const overview = $('#overview-projects');
  if (!state.projects.length) {
    root.innerHTML = '<div class="empty-state"><b>لا توجد مشاريع</b><span>أنشئ مشروعاً وحرّكه عبر مراحل الإنتاج.</span></div>';
    overview.innerHTML = '<div class="empty-state compact"><b>لا توجد مشاريع بعد</b><span>أنشئ أول مشروع من خط الإنتاج.</span></div>';
    return;
  }
  root.innerHTML = state.projects.map(projectCard).join('');
  overview.innerHTML = state.projects.slice(0, 3).map((project) => `<div class="project-mini"><span>${escapeHtml(project.title)}</span><b>${escapeHtml(stageNames[project.stage - 1])}</b></div>`).join('');
  $$('.project-stage-button', root).forEach((button) => button.addEventListener('click', () => moveProject(button.dataset.id, Number(button.dataset.delta))));
}

function projectCard(project) {
  const stage = Math.max(1, Math.min(8, Number(project.stage || 1)));
  return `<article class="project-row"><div class="project-title"><b>${escapeHtml(project.title)}</b><small>${escapeHtml(project.niche || 'دون مجال محدد')}</small></div><span class="stage-badge">${stage}/8 ${escapeHtml(stageNames[stage - 1])}</span><div class="stage-track"><i style="width:${stage / 8 * 100}%"></i></div><div class="stage-controls"><button class="project-stage-button" data-id="${escapeHtml(project.id)}" data-delta="-1" aria-label="المرحلة السابقة">−</button><button class="project-stage-button" data-id="${escapeHtml(project.id)}" data-delta="1" aria-label="المرحلة التالية">+</button></div></article>`;
}

async function moveProject(id, delta) {
  const project = state.projects.find((item) => item.id === id);
  if (!project) return;
  const stage = Math.max(1, Math.min(8, Number(project.stage) + delta));
  try {
    const updated = await api(`/api/projects/${id}`, { method: 'PATCH', body: { stage, status: stage === 8 ? 'published' : 'production' } });
    Object.assign(project, updated);
    renderProjects();
  } catch (error) { toast(error.message, 'error'); }
}

async function runResearch(event) {
  event.preventDefault();
  if (!state.connected) return toast('اربط قناة يوتيوب أولاً لإجراء البحث الرسمي.', 'error');
  const button = event.submitter;
  setBusy(button, true, 'جارٍ التحليل…');
  try {
    const result = await api('/api/youtube/research', { method: 'POST', body: { query: $('#research-query').value, limit: Number($('#research-limit').value) } });
    renderResearch(result);
  } catch (error) { toast(error.message, 'error'); }
  finally { setBusy(button, false); }
}

function renderResearch(result) {
  const summary = $('#research-summary');
  summary.classList.remove('hidden');
  summary.innerHTML = `
    <div class="summary-stat"><span>مؤشر الفرصة</span><b>${number(result.score, false)}/100</b><small>مؤشر تقديري</small></div>
    <div class="summary-stat"><span>متوسط المشاهدات</span><b>${number(result.avgViews)}</b><small>للعينة الحديثة</small></div>
    <div class="summary-stat"><span>متوسط التفاعل</span><b>${(Number(result.avgEngagement || 0) * 100).toFixed(2)}%</b><small>إعجاب وتعليق</small></div>
    <div class="summary-stat"><span>حجم العينة</span><b>${number(result.items?.length, false)}</b><small>نتيجة من YouTube</small></div>`;
  const root = $('#research-results');
  root.innerHTML = (result.items || []).map((item) => `<article class="result-card"><img src="${escapeHtml(item.thumbnail || '')}" alt=""><div class="result-body"><h4>${escapeHtml(item.title)}</h4><p>${escapeHtml(item.channelTitle)} • ${new Date(item.publishedAt).toLocaleDateString('ar-KW')}</p><div class="result-stats"><span>${number(item.views)} views</span><span>${(item.engagement * 100).toFixed(2)}% engage</span></div></div></article>`).join('') || '<div class="empty-state span-all"><b>لا توجد نتائج كافية</b></div>';
}

async function runStudio(event) {
  event.preventDefault();
  const button = event.submitter;
  setBusy(button, true, 'توليد ومراجعة…');
  const topic = $('#studio-topic').value;
  const notes = $('#studio-notes').value;
  const output = $('#studio-output');
  try {
    const input = state.aiTask === 'compliance'
      ? { script: topic, sources: notes }
      : { topic, title: topic, summary: notes, keywords: notes, notes, audience: $('#studio-audience').value, duration: Number($('#studio-duration').value) };
    const result = await api('/api/ai/generate', { method: 'POST', body: { task: state.aiTask, input } });
    output.value = result.text;
    toast('تم إنشاء المسودة. راجعها قبل الاعتماد.');
  } catch (error) { toast(error.message, 'error'); }
  finally { setBusy(button, false); }
}

async function upload(event) {
  event.preventDefault();
  if (!state.connected) return toast('اربط قناة يوتيوب قبل الرفع.', 'error');
  const file = $('#upload-file').files[0];
  if (!file) return toast('اختر ملف الفيديو.', 'error');
  const params = new URLSearchParams({
    title: $('#upload-title').value,
    description: $('#upload-description').value,
    privacyStatus: $('#upload-privacy').value,
    tags: $('#upload-tags').value,
    madeForKids: String($('#upload-kids').checked),
    containsSyntheticMedia: String($('#upload-synthetic').checked),
  });
  if ($('#upload-schedule').value) params.set('publishAt', new Date($('#upload-schedule').value).toISOString());
  const button = $('#upload-button');
  setBusy(button, true, 'جاري الرفع…');
  $('#upload-progress').classList.remove('hidden');
  try {
    const result = await api(`/api/youtube/upload?${params}`, { method: 'POST', headers: { 'content-type': file.type || 'video/mp4' }, body: file });
    toast(`تم رفع الفيديو بنجاح: ${result.id}`);
    event.currentTarget.reset();
    await loadOverview();
  } catch (error) { toast(error.message, 'error'); }
  finally {
    setBusy(button, false);
    $('#upload-progress').classList.add('hidden');
  }
}

function updateCalculator() {
  const views = Number($('#calc-views').value || 0);
  const rpm = Number($('#calc-rpm').value || 0);
  const cost = Number($('#calc-cost').value || 0);
  $('#calc-result').textContent = money((views / 1000) * rpm - cost);
}

function setupEvents() {
  $('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.submitter;
    setBusy(button, true, 'دخول…');
    try {
      const result = await api('/api/login', { method: 'POST', body: { password: $('#password').value } });
      state.csrf = result.csrf;
      const session = await api('/api/session');
      state.connected = session.youtubeConnected;
      state.config = session.config || {};
      await showApp();
    } catch (error) { toast(error.message, 'error'); }
    finally { setBusy(button, false); }
  });
  $('#toggle-password').addEventListener('click', () => {
    const input = $('#password');
    input.type = input.type === 'password' ? 'text' : 'password';
  });
  $$('.nav-item').forEach((item) => item.addEventListener('click', () => go(item.dataset.page)));
  $$('[data-go]').forEach((item) => item.addEventListener('click', () => go(item.dataset.go)));
  $('#connect-button').addEventListener('click', connectYoutube);
  $('#settings-connect').addEventListener('click', connectYoutube);
  $('#refresh-button').addEventListener('click', () => loadOverview(Number($('#analytics-days').value || 28)));
  $('#logout-button').addEventListener('click', async () => {
    try { await api('/api/logout', { method: 'POST', body: {} }); } catch {}
    state.csrf = null;
    showLogin();
  });
  $('#disconnect-button').addEventListener('click', async () => {
    if (!confirm('هل تريد فصل حساب YouTube عن المنصة؟ لن تُحذف أي فيديوهات.')) return;
    try {
      await api('/api/youtube/connection', { method: 'DELETE', body: {} });
      state.connected = false;
      state.overview = null;
      updateConnectionUI();
      toast('تم فصل الحساب من المنصة.');
    } catch (error) { toast(error.message, 'error'); }
  });
  $('#research-form').addEventListener('submit', runResearch);
  $('#studio-form').addEventListener('submit', runStudio);
  $$('.tool-card').forEach((button) => button.addEventListener('click', () => {
    $$('.tool-card').forEach((item) => item.classList.remove('active'));
    button.classList.add('active');
    state.aiTask = button.dataset.aiTask;
    $('#studio-title').textContent = button.querySelector('b').textContent;
    $('#studio-topic').placeholder = state.aiTask === 'compliance' ? 'الصق النص المراد مراجعته' : 'اكتب الموضوع بدقة';
  }));
  $('#copy-output').addEventListener('click', async () => {
    if (!$('#studio-output').value) return toast('لا توجد نتيجة لنسخها.', 'error');
    await navigator.clipboard.writeText($('#studio-output').value);
    toast('تم نسخ النتيجة.');
  });
  $('#upload-form').addEventListener('submit', upload);
  $('#video-edit-form').addEventListener('submit', updateManagedVideo);
  $('#video-dialog-close').addEventListener('click', () => $('#video-dialog').close());
  $('#thumbnail-submit').addEventListener('click', uploadManagedThumbnail);
  $('#comment-submit').addEventListener('click', postManagedComment);
  $('#analytics-days').addEventListener('change', (event) => {
    $('#chart-period').textContent = `${event.target.value} يوماً`;
    loadOverview(Number(event.target.value));
  });
  ['#calc-views', '#calc-rpm', '#calc-cost'].forEach((selector) => $(selector).addEventListener('input', updateCalculator));
  $('#new-project-button').addEventListener('click', () => $('#project-dialog').showModal());
  $('#project-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const project = await api('/api/projects', { method: 'POST', body: { title: $('#project-title').value, niche: $('#project-niche').value, notes: $('#project-notes').value } });
      state.projects.unshift(project);
      renderProjects();
      $('#project-dialog').close();
      event.currentTarget.reset();
      toast('تم إنشاء المشروع.');
    } catch (error) { toast(error.message, 'error'); }
  });
}

setupEvents();
bootstrap();
