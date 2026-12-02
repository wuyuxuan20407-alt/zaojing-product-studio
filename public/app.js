import { compressImage } from './compress.js';

const paths = {
  plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>', x: '<path d="m6 6 12 12M18 6 6 18"/>',
  sparkles: '<path d="m12 3 2.7 6.3L21 12l-6.3 2.7L12 21l-2.7-6.3L3 12l6.3-2.7L12 3ZM20 2v4M18 4h4"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 14h7v7h-7z"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m21 15-5-5L5 21"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.8 9a2.3 2.3 0 1 1 3 2.2c-.8.4-.8 1.1-.8 1.8M12 16h.01"/>',
  external: '<path d="M14 3h7v7M10 14 21 3M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5"/>',
  scan: '<path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3M3 12h18"/>',
  ratio: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 9h4M7 9v4M17 15h-4M17 15v-4"/>',
  layers: '<path d="m12 3 10 6-10 6L2 9l10-6ZM2 14l10 6 10-6"/>', chevron: '<path d="m6 9 6 6 6-6"/>',
  shield: '<path d="m12 3 8 3v6c0 4-4 7-8 9-4-2-8-5-8-9V6l8-3Z"/><path d="m8 12 3 3 5-6"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
  check: '<path d="m5 12 4 4L19 6"/>', refresh: '<path d="M20 7v5h-5M4 17v-5h5M6.2 6a8 8 0 0 1 13.3 3M4.5 15a8 8 0 0 0 13.3 3"/>',
};
function icon(name) { return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${paths[name] || paths.sparkles}</svg>`; }
document.querySelectorAll('[data-icon]').forEach(element => element.outerHTML = icon(element.dataset.icon));
const $ = (id) => document.getElementById(id);
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const bytes = size => size >= 1_000_000 ? `${(size / 1_000_000).toFixed(2)} MB` : `${Math.round(size / 1000)} KB`;
const time = value => new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
const duration = seconds => seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
const state = { file: null, preview: null, count: 2, compressing: false, submitting: false, selection: 0, jobs: new Map(), streams: new Map(), ready: false, visibleIds: null };
let toastTimer;
function toast(message) { $('toast').textContent = message; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').hidden = true, 4000); }
function formError(message = '') { $('form-error').textContent = message; $('form-error').hidden = !message; }
function running() { return [...state.jobs.values()].some(job => job.status === 'running'); }
function syncControls() {
  const busy = running() || state.submitting;
  $('generate-button').disabled = !state.file || state.compressing || busy || !state.ready;
  $('generate-button').classList.toggle('working', busy || state.compressing);
  $('generate-label').textContent = state.compressing ? '正在处理照片' : busy ? '正在生成中' : '生成图片';
  $('count-output').textContent = `${state.count} 张`;
  $('count-minus').disabled = state.count <= 1;
  $('count-plus').disabled = state.count >= 4;
  $('use-sample').disabled = state.compressing || state.submitting;
}

async function selectFile(file) {
  const selection = ++state.selection;
  state.compressing = true; state.file = null; syncControls(); formError();
  $('upload-button').hidden = false; $('file-preview').hidden = true;
  $('upload-button').querySelector('strong').textContent = '正在准备图片…';
  try {
    const compressed = await compressImage(file, label => {
      if (selection === state.selection) $('upload-button').querySelector('strong').textContent = label;
    });
    if (selection !== state.selection) return;
    state.file = compressed.file;
    if (state.preview) URL.revokeObjectURL(state.preview);
    state.preview = URL.createObjectURL(compressed.file);
    $('preview-image').src = state.preview;
    $('file-name').textContent = file.name;
    $('file-size').textContent = `${bytes(compressed.originalSize)} → ${bytes(compressed.file.size)} · ${compressed.width} × ${compressed.height}`;
    $('file-ready').textContent = `${compressed.converted ? 'HEIC 已转换 · ' : ''}已优化，可以开始创作`;
    $('file-preview').hidden = false; $('upload-button').hidden = true; $('upload-format').hidden = true;
  } catch (error) { if (selection === state.selection) formError(error.message); }
  finally { if (selection === state.selection) { state.compressing = false; $('upload-button').querySelector('strong').textContent = '上传商品图'; syncControls(); } }
}
function removeFile() {
  state.selection++; state.file = null; state.compressing = false;
  if (state.preview) URL.revokeObjectURL(state.preview);
  state.preview = null;
  $('file-input').value = ''; $('preview-image').removeAttribute('src'); $('file-preview').hidden = true; $('upload-button').hidden = false; $('upload-format').hidden = false;
  $('upload-button').querySelector('strong').textContent = '上传商品图'; syncControls();
}

$('upload-button').addEventListener('click', () => $('file-input').click());
$('file-input').addEventListener('change', event => { if (event.target.files[0]) void selectFile(event.target.files[0]); event.target.value = ''; });
$('remove-file').addEventListener('click', removeFile);
let dragCounter = 0;
$('generate-form').addEventListener('dragenter', event => { event.preventDefault(); dragCounter++; $('drop-zone').classList.add('dragging'); });
$('generate-form').addEventListener('dragover', event => event.preventDefault());
$('generate-form').addEventListener('dragleave', event => { event.preventDefault(); if (--dragCounter <= 0) $('drop-zone').classList.remove('dragging'); });
$('generate-form').addEventListener('drop', event => { event.preventDefault(); dragCounter = 0; $('drop-zone').classList.remove('dragging'); if (event.dataTransfer.files[0]) void selectFile(event.dataTransfer.files[0]); });
document.addEventListener('paste', event => {
  const file = [...(event.clipboardData?.items || [])].find(item => item.type.startsWith('image/'))?.getAsFile();
  if (file) { event.preventDefault(); void selectFile(file); }
});
$('count-minus').addEventListener('click', () => { state.count = Math.max(1, state.count - 1); syncControls(); });
$('count-plus').addEventListener('click', () => { state.count = Math.min(4, state.count + 1); syncControls(); });
$('use-sample').addEventListener('click', async () => {
  try {
    const response = await fetch('/api/sample');
    if (!response.ok) throw new Error('示例照片暂时不可用。');
    await selectFile(new File([await response.blob()], '蓝色随行杯.jpg', { type: 'image/jpeg' }));
    $('prompt').focus({ preventScroll: true });
  } catch (error) { formError(error.message); }
});

function shownJobs() { return [...state.jobs.values()].filter(job => state.visibleIds === null || state.visibleIds.has(job.id)); }
function syncVisibility() {
  const hasJobs = shownJobs().length > 0;
  $('welcome').hidden = hasJobs; $('chat').hidden = !hasJobs;
  $('composer-section').querySelector('h2').textContent = hasJobs ? '继续你的创作' : '开始你的创作';
}
function renderHistory() {
  const jobs = [...state.jobs.values()].reverse();
  $('history-count').textContent = jobs.length;
  $('history').innerHTML = jobs.length ? jobs.map(job => `<button class="history-item" data-job="${escape(job.id)}">${icon('image')}<span>${escape(job.prompt?.slice(0, 12) || '商品场景创作')}</span><small>${job.status === 'running' ? '生成中' : job.count + ' 张'}</small></button>`).join('') : '<p class="history-empty">你的灵感，将从这里开始</p>';
  $('history').querySelectorAll('[data-job]').forEach(button => button.addEventListener('click', () => {
    state.visibleIds = new Set([button.dataset.job]); renderAll(); window.scrollTo({ top: 0, behavior: 'smooth' });
  }));
}
function progressMarkup(job) {
  const kindIndex = { upload: 0, analyze: 1, work: 1, plan: 2, render: 2, finish: 3 }[job.stageKind] ?? 1;
  return `<div class="progress-card"><div class="progress-title">${icon('sparkles')}<strong data-current-stage role="status">${escape(job.stage)}</strong><span class="elapsed" data-started="${escape(job.createdAt)}">0 秒</span></div><p class="progress-caption">正在为你的商品打造新场景，通常需要 1–3 分钟。刷新页面也能继续查看。</p><div class="progress-track"><span></span></div><div class="progress-stages">${['上传商品', '分析细节', '生成场景', '保存成片'].map((label, index) => `<span class="${index === kindIndex ? 'active' : index < kindIndex ? 'done' : ''}"><i></i>${label}</span>`).join('')}</div><details class="progress-details"><summary>查看实时步骤</summary><ol>${job.steps.map(step => `<li><time>${time(step.at)}</time>${escape(step.label)}</li>`).join('')}</ol></details></div>`;
}
function imagesMarkup(job) {
  return `<div class="image-wall">${job.images.map((image, index) => `<figure class="image-card"><button class="image-preview-button" data-preview="${image.id}" aria-label="放大第 ${index + 1} 张商品场景图"><img src="${escape(image.url)}" alt="第 ${index + 1} 张生成的商品场景图" loading="lazy" /></button><figcaption><span>场景 ${String(index + 1).padStart(2, '0')} · ${escape(job.ratio)}${image.width ? `<small>${image.width} × ${image.height}</small>` : ''}</span><div class="image-downloads">${image.originalDownloadUrl ? `<a class="original-link" href="${escape(image.originalDownloadUrl)}" download aria-label="下载未适配的原图">原图</a>` : ''}<a class="download-link" href="${escape(image.downloadUrl)}" download>${icon('download')}下载</a></div></figcaption></figure>`).join('')}</div>`;
}
function answerMarkup(job) {
  return job.answer ? `<details class="answer-details"><summary>查看 Agent 完整回复</summary><pre>${escape(job.answer)}</pre></details>` : '';
}
function assistantMarkup(job) {
  if (job.status === 'running') return progressMarkup(job) + (job.images.length ? imagesMarkup(job) : '');
  if (job.status === 'error') return `<div class="error-card"><h3>这次创作没有完成</h3><p>${escape(job.error)}</p><div class="result-actions">${job.canRecover ? `<button class="reuse-button" data-recover="${escape(job.id)}">${icon('download')}重新获取已有结果</button>` : ''}<button class="reuse-button" data-reuse="${escape(job.id)}">${icon('refresh')}恢复参数，重新尝试</button></div></div>${job.images.length ? imagesMarkup(job) : ''}${answerMarkup(job)}`;
  return `<h3 class="result-heading">${icon('check')}你的商品，有了 ${job.images.length} 个新场景。</h3><p class="result-subtitle">用时 ${duration(job.duration || 0)} · 图片已保存，点击放大查看细节。</p>${job.warning ? `<div class="warning-note">${escape(job.warning)}</div>` : ''}${imagesMarkup(job)}<div class="result-actions"><button class="reuse-button" data-reuse="${escape(job.id)}">${icon('refresh')}用这张商品图继续创作</button></div>${answerMarkup(job)}`;
}
function attachJobEvents(element, job) {
  element.querySelectorAll('[data-preview]').forEach(button => button.addEventListener('click', () => {
    const index = job.images.findIndex(image => image.id === button.dataset.preview);
    const image = job.images[index];
    $('full-image').src = image.url; $('dialog-download').href = image.downloadUrl;
    $('image-dialog-label').textContent = `场景 ${index + 1} / ${job.images.length} · ${image.width || ''} × ${image.height || ''}`;
    $('image-dialog').showModal();
  }));
  element.querySelectorAll('[data-reuse]').forEach(button => button.addEventListener('click', () => void reuseJob(job)));
  element.querySelectorAll('[data-recover]').forEach(button => button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const response = await fetch(`/api/jobs/${job.id}/recover`, { method: 'POST' });
      const fresh = await response.json();
      if (!response.ok) throw new Error(fresh.error || '恢复失败，请稍后重试。');
      acceptJob(fresh); watchJob(fresh);
    } catch (error) { toast(error.message); button.disabled = false; }
  }));
}
function renderJob(job) {
  if (state.visibleIds && !state.visibleIds.has(job.id)) return;
  let element = $(`job-${job.id}`);
  if (!element) {
    element = document.createElement('article'); element.className = 'turn'; element.id = `job-${job.id}`;
    element.innerHTML = `<div class="user-message"><div class="user-bubble"><img src="${escape(job.sourceUrl)}" alt="这次创作的商品原图" /><div><p class="user-message-text">${escape(job.prompt || '为这件商品，创造新的场景。')}</p><div class="user-params"><span>${escape(job.ratio)}</span><span>${escape(job.scene)}</span><span>${job.count} 张</span></div></div></div></div><div class="assistant-message"><div class="message-byline"><img src="/favicon.svg" alt="" /><strong>造景</strong><span class="agent-label">AGENT</span><time>${time(job.createdAt)}</time></div><div class="assistant-body"></div></div>`;
    $('chat').append(element);
  }
  const body = element.querySelector('.assistant-body');
  const detailsOpen = body.querySelector('.progress-details')?.open;
  // Stream snapshots include answer chunks; redraw only on meaningful visual changes.
  const version = `${job.status}:${job.stage}:${job.steps.length}:${job.images.length}:${job.warning || ''}:${job.error || ''}`;
  if (body.dataset.version !== version) {
    body.innerHTML = assistantMarkup(job); body.dataset.version = version;
    if (detailsOpen && body.querySelector('.progress-details')) body.querySelector('.progress-details').open = true;
    attachJobEvents(body, job);
  }
  updateElapsed();
}
function renderAll() { $('chat').replaceChildren(); for (const job of shownJobs()) renderJob(job); renderHistory(); syncVisibility(); syncControls(); }
function acceptJob(job) {
  const wasRunning = state.jobs.get(job.id)?.status === 'running';
  state.jobs.set(job.id, job); renderJob(job); renderHistory(); syncVisibility(); syncControls();
  if (wasRunning && job.status === 'completed') toast(`${job.images.length} 张商品图已生成，可以下载了。`);
}
function watchJob(job) {
  if (state.streams.has(job.id) || job.status !== 'running') return;
  const stream = new EventSource(`/api/jobs/${job.id}/events`);
  state.streams.set(job.id, stream);
  stream.onopen = () => {
    const stage = $(`job-${job.id}`)?.querySelector('[data-current-stage]');
    if (stage) stage.textContent = state.jobs.get(job.id)?.stage || '正在恢复进度';
  };
  stream.onmessage = event => {
    const fresh = JSON.parse(event.data); acceptJob(fresh);
    if (fresh.status !== 'running') { stream.close(); state.streams.delete(job.id); }
  };
  stream.onerror = () => {
    // EventSource reconnects; the server immediately sends the latest persisted snapshot.
    const stage = $(`job-${job.id}`)?.querySelector('[data-current-stage]');
    if (stage && state.jobs.get(job.id)?.status === 'running') stage.textContent = '连接暂时中断，正在恢复进度…';
  };
}
function updateElapsed() { document.querySelectorAll('[data-started]').forEach(element => { element.textContent = duration(Math.max(0, Math.floor((Date.now() - new Date(element.dataset.started).getTime()) / 1000))); }); }
setInterval(updateElapsed, 1000);

$('generate-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!state.file || state.compressing || running() || state.submitting) return;
  formError(); state.submitting = true; syncControls();
  const form = new FormData();
  form.append('image', state.file); form.append('ratio', $('ratio').value); form.append('scene', $('scene').value); form.append('count', String(state.count)); form.append('prompt', $('prompt').value.trim());
  try {
    const response = await fetch('/api/jobs', { method: 'POST', body: form });
    const job = await response.json();
    if (!response.ok) throw new Error(job.error || '提交失败，请稍后重试。');
    if (state.visibleIds) state.visibleIds.add(job.id);
    acceptJob(job); watchJob(job);
    removeFile(); $('prompt').value = '';
    $(`job-${job.id}`).scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) { formError(error.message === 'Failed to fetch' ? '无法连接本地服务，请确认 npm run dev 正在运行。' : error.message); }
  finally { state.submitting = false; syncControls(); }
});

async function reuseJob(job) {
  try {
    const response = await fetch(job.sourceUrl);
    if (!response.ok) throw new Error('无法读取原始商品图。');
    await selectFile(new File([await response.blob()], '商品原图.jpg', { type: response.headers.get('content-type') }));
    $('ratio').value = job.ratio; $('scene').value = job.scene; state.count = job.count; $('prompt').value = job.prompt || ''; syncControls();
    $('composer-section').scrollIntoView({ behavior: 'smooth', block: 'center' }); $('prompt').focus({ preventScroll: true });
    toast('已恢复商品图和参数，调整后点击生成即可。');
  } catch (error) { toast(error.message); }
}
function newProject() {
  if (running()) { toast('当前图片还在生成，完成后再开始新创作。'); return; }
  state.visibleIds = new Set(); $('prompt').value = ''; removeFile(); formError(); renderAll(); window.scrollTo({ top: 0, behavior: 'smooth' });
}
$('new-project').addEventListener('click', newProject);
$('workspace-nav').addEventListener('click', () => { state.visibleIds = null; renderAll(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
document.addEventListener('keydown', event => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); newProject(); } });
$('help-button').addEventListener('click', () => $('help-dialog').showModal());
$('close-help').addEventListener('click', () => $('help-dialog').close());
$('close-image').addEventListener('click', () => $('image-dialog').close());
for (const id of ['help-dialog', 'image-dialog']) $(id).addEventListener('click', event => { if (event.target === $(id)) { const rect = $(id).getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) $(id).close(); } });

async function init() {
  try {
    const response = await fetch('/api/jobs');
    if (!response.ok) throw new Error('连接失败');
    const { jobs } = await response.json();
    for (const job of jobs) state.jobs.set(job.id, job);
    state.ready = true; renderAll(); for (const job of jobs) watchJob(job);
    $('connection').innerHTML = '<span></span> 造景师已连接';
  } catch {
    $('connection').classList.add('offline'); $('connection').innerHTML = '<span></span> 服务未连接';
    formError('无法连接本地服务，请启动 npm run dev 后刷新页面。');
  }
  syncControls();
}
void init();
