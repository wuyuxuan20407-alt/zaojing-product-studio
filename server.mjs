import http from 'node:http';
import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { randomUUID, createHmac, timingSafeEqual, createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { difyRequest, readSSE, imageCandidates, DIFY_BASE, readApiKey } from './lib/dify.mjs';
import { adaptToRatio } from './lib/images.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const DATA = resolve(ROOT, '.local/jobs');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const MAX_FILE = 3_000_000;
const RATIOS = ['1:1', '3:4', '4:3', '2:3', '3:2', '16:9', '9:16'];
const SCENES = ['两种都要', '纯商品展示场景', '人机交互场景'];
const SAMPLE = 'KOPICUPBLUE_1000-x-1000px_NOFRAME-800x800.jpg';
const jobs = new Map();
const listeners = new Map();
const activeUsers = new Set();
await mkdir(DATA, { recursive: true, mode: 0o700 });
await readApiKey();
for (const entry of await readdir(DATA)) {
  if (!/^[a-f0-9-]{36}$/.test(entry)) continue;
  try {
    const job = JSON.parse(await readFile(resolve(DATA, entry, 'job.json'), 'utf8'));
    if (job.status === 'running') {
      job.status = 'error'; job.error = '本地服务重启，生成已中断。请重新生成。';
    }
    if (job.images.length) { await normalizeImages(job); refreshWarnings(job); await save(job); }
    jobs.set(job.id, job);
  } catch {}
}

function sign(value) { return createHmac('sha256', process.env.DIFY_ENCRYPTION_KEY).update(value).digest('hex'); }
function session(req, res) {
  const raw = req.headers.cookie?.split(';').map(item => item.trim()).find(item => item.startsWith('studio_session='))?.slice(15);
  if (raw) {
    const [id, signature] = raw.split('.');
    if (/^[a-f0-9-]{36}$/.test(id) && /^[a-f0-9]{64}$/.test(signature || '') && timingSafeEqual(Buffer.from(signature), Buffer.from(sign(id)))) return id;
  }
  const id = randomUUID();
  res.setHeader('Set-Cookie', `studio_session=${id}.${sign(id)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`);
  return id;
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function publicJob(job) {
  const { owner, file, difyTaskId, conversationId, seenUrls, ...safe } = job;
  const answer = (safe.answer || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/<think>[\s\S]*$/, '').trim();
  return { ...safe, answer, canRecover: job.status === 'error' && Boolean(job.conversationId), sourceUrl: `/api/jobs/${job.id}/source`, images: job.images.map(image => ({
    id: image.id, width: image.width, height: image.height, adapted: Boolean(image.adapted),
    url: `/api/jobs/${job.id}/images/${image.filename}`, downloadUrl: `/api/jobs/${job.id}/images/${image.filename}?download=1`,
    originalDownloadUrl: image.originalFilename ? `/api/jobs/${job.id}/images/${image.originalFilename}?download=1` : null,
  })) };
}

async function save(job) {
  await writeFile(resolve(DATA, job.id, 'job.json'), JSON.stringify(job, null, 2), { mode: 0o600 });
}
function publish(job) {
  const frame = `data: ${JSON.stringify(publicJob(job))}\n\n`;
  for (const client of listeners.get(job.id) || []) if (!client.destroyed) client.write(frame);
}
async function update(job, patch = {}) { Object.assign(job, patch); await save(job); publish(job); }

function logStage(job, label, kind = 'work') {
  job.stage = label;
  job.stageKind = kind;
  if (job.steps.at(-1)?.label !== label) job.steps.push({ label, at: new Date().toISOString() });
}

function nodeLabel(data) {
  const title = String(data.title || '').trim();
  const type = data.node_type;
  if (['start', 'if-else', 'code', 'variable-assigner', 'template-transform', 'iteration-start'].includes(type)) return null;
  if (type === 'answer' || type === 'end') return ['正在整理生成结果', 'finish'];
  if (/生图|图像生成|生成图片|image.?gen|flux|recraft|dall.?e|绘图/i.test(title)) return ['正在生成商品场景图', 'render'];
  if (/场景|提示词|prompt|策划/i.test(title)) return ['正在构思场景与光影', 'plan'];
  if (/识别|分析|理解|看图|识商品|vision/i.test(title)) return ['正在分析商品外观与细节', 'analyze'];
  const defaults = { llm: ['正在构思场景与光影', 'plan'], tool: ['正在生成商品场景图', 'render'], iteration: ['正在逐张生成场景', 'render'], 'http-request': ['正在生成商品场景图', 'render'] };
  return defaults[type] || [title ? `正在处理：${title}` : '正在处理生成任务', 'work'];
}

// Only server-observed output URLs are fetched; the browser never supplies a proxy URL.
async function fetchImage(raw, signal, redirects = 0) {
  if (redirects > 4) throw new Error('图片地址重定向次数过多。');
  const url = new URL(raw, DIFY_BASE + '/');
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) throw new Error('图片地址无效。');
  const addresses = await lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some(({ address }) => /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.|::|fc|fd|fe80:|ff)/i.test(address))) throw new Error('图片地址不能指向本地网络。');
  const response = await fetch(url, { signal, redirect: 'manual' });
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel();
    return fetchImage(new URL(response.headers.get('location'), url).href, signal, redirects + 1);
  }
  if (!response.ok) throw new Error(`图片下载失败（${response.status}）。`);
  const type = response.headers.get('content-type')?.split(';')[0];
  const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[type];
  if (!extension) { await response.body?.cancel(); throw new Error('返回的文件不是可用的图片。'); }
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 30_000_000) throw new Error('生成图片超过 30 MB 下载限制。');
    chunks.push(chunk);
  }
  return { buffer: Buffer.concat(chunks), extension };
}

async function normalizeImages(job) {
  for (const image of job.images) {
    if (image.width && image.height) continue;
    const buffer = await readFile(resolve(DATA, job.id, image.filename));
    const result = await adaptToRatio(buffer, job.ratio);
    if (result.adapted) {
      image.originalFilename = image.filename;
      image.filename = `${randomUUID()}.png`;
      await writeFile(resolve(DATA, job.id, image.filename), result.buffer, { mode: 0o600 });
      image.bytes = result.buffer.length;
    }
    Object.assign(image, { width: result.width, height: result.height, sourceWidth: result.sourceWidth, sourceHeight: result.sourceHeight, adapted: result.adapted });
  }
  job.sizeWarning = job.images.some(image => image.adapted) ? `上游原图比例与 ${job.ratio} 不一致，已用柔和背景适配画布，完整保留商品。可另行下载未适配的原图。` : '';
}

function refreshWarnings(job) {
  const warnings = [job.workflowWarning, job.sizeWarning].filter(Boolean);
  if (job.images.length !== job.count || job.failedDownloads) warnings.push(`请求 ${job.count} 张，成功保存 ${job.images.length} 张。${job.failedDownloads ? '有图片下载失败。' : 'Dify 返回数量与请求不一致。'}`);
  job.warning = warnings.join(' ');
}

async function storeResults(job, candidates, signal) {
  logStage(job, '正在保存高清图片', 'finish'); await update(job);
  const seen = new Set();
  let failedDownloads = 0;
  for (const url of candidates) {
    const canonical = new URL(url, DIFY_BASE + '/');
    for (const param of ['timestamp', 'nonce', 'sign']) canonical.searchParams.delete(param);
    const sourceKey = createHash('sha256').update(canonical.href).digest('hex');
    if (seen.has(sourceKey) || job.images.some(image => image.sourceKey === sourceKey)) continue;
    seen.add(sourceKey);
    try {
      const { buffer, extension } = await fetchImage(url, signal);
      const hash = createHash('sha256').update(buffer).digest('hex');
      if (job.images.some(image => image.hash === hash)) continue;
      const id = randomUUID(); const filename = `${id}.${extension}`;
      await writeFile(resolve(DATA, job.id, filename), buffer, { mode: 0o600 });
      job.images.push({ id, filename, bytes: buffer.length, hash, sourceKey });
      await update(job);
    } catch (error) {
      failedDownloads++;
      console.log(`[${job.id.slice(0, 8)}] image download: ${error.message}`);
    }
  }
  if (!job.images.length) throw new Error(candidates.size || candidates.length ? '图片已生成，但下载失败。可点击「重新获取已有结果」，无需重新生成。' : 'Dify 已回复，但没有返回可下载的图片。请查看回复，并检查 Dify 生图节点。');
  await normalizeImages(job);
  job.failedDownloads = failedDownloads;
  refreshWarnings(job);
}

async function recoverJob(job) {
  const signal = AbortSignal.timeout(120_000);
  try {
    logStage(job, '正在获取已生成的图片', 'finish'); await update(job, { status: 'running', error: null });
    const params = new URLSearchParams({ conversation_id: job.conversationId, user: `studio-${job.owner}`, limit: '10' });
    const result = await (await difyRequest(`/messages?${params}`, { signal })).json();
    const message = result.data?.find(item => item.answer || item.message_files?.length);
    if (!message) throw new Error('Dify 还没有可恢复的输出，请稍后再试。');
    const candidates = new Set([...imageCandidates(message.answer), ...imageCandidates(message.message_files?.filter(file => file.belongs_to === 'assistant'))]);
    job.answer = message.answer || job.answer;
    if (message.error || (message.status && message.status !== 'normal')) job.workflowWarning = 'Dify 会话包含异常，已保留可用的生成图片。';
    await storeResults(job, candidates, signal);
    logStage(job, '生成完成', 'done');
    await update(job, { status: 'completed', recoveredAt: new Date().toISOString(), finishedAt: job.finishedAt || new Date().toISOString() });
    console.log(`[${job.id.slice(0, 8)}] recovered: ${job.images.length} images (no new generation)`);
  } catch (error) {
    await update(job, { status: 'error', error: String(error.message || '获取结果失败，请稍后重试。').replace(/app-[A-Za-z0-9_-]+/g, '[redacted]').slice(0, 600) });
  } finally {
    activeUsers.delete(job.owner);
    for (const client of listeners.get(job.id) || []) client.end();
    listeners.delete(job.id);
  }
}

async function generate(job, inputFile) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8 * 60_000);
  const user = `studio-${job.owner}`;
  const candidates = new Set();
  const addCandidates = (value) => imageCandidates(value).forEach(url => candidates.add(url));
  let finished = false;
  const started = Date.now();
  try {
    logStage(job, '正在上传商品图', 'upload'); await update(job);
    const form = new FormData();
    form.append('file', new Blob([inputFile], { type: job.file.mime }), job.file.name);
    form.append('user', user);
    const upload = await (await difyRequest('/files/upload', { method: 'POST', body: form, signal: controller.signal })).json();
    if (!upload.id) throw new Error('Dify 未返回上传文件编号。');
    logStage(job, '正在分析商品外观与细节', 'analyze'); await update(job);
    const payload = {
      inputs: { product_image: { type: 'image', transfer_method: 'local_file', upload_file_id: upload.id }, ratio: job.ratio, scene: job.scene, count: job.count },
      query: `请基于上传的商品图生成 ${job.count} 张商业摄影图片，图片比例 ${job.ratio}，场景类型：${job.scene}。保留商品外观、颜色、结构和品牌细节，严格按指定数量输出。${job.prompt ? `补充要求：${job.prompt}` : '自然真实的商业摄影质感，清晰、精致，突出商品。'}请直接生成图片并返回可访问的图片，不要只描述方案。`,
      response_mode: 'streaming', user, auto_generate_name: false,
    };
    const response = await difyRequest('/chat-messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: controller.signal });
    if (!response.headers.get('content-type')?.includes('text/event-stream')) throw new Error('Dify 未返回预期的流式响应。');
    let lastPublish = 0;
    for await (const event of readSSE(response.body)) {
      if (event.task_id) job.difyTaskId = event.task_id;
      if (event.conversation_id) job.conversationId = event.conversation_id;
      const data = event.data || {};
      switch (event.event) {
        case 'node_started': {
          const label = nodeLabel(data);
          if (label) { logStage(job, ...label); await update(job); }
          console.log(`[${job.id.slice(0, 8)}] node: ${data.title} (${data.node_type})`);
          break;
        }
        case 'node_finished':
          if (data.node_type === 'tool' || data.node_type === 'http-request') addCandidates(data.outputs);
          if (data.status === 'failed') console.log(`[${job.id.slice(0, 8)}] node failed: ${data.title}`);
          break;
        case 'message': case 'agent_message':
          job.answer = (job.answer + (event.answer || '')).slice(0, 100_000);
          if (Date.now() - lastPublish > 400) { publish(job); lastPublish = Date.now(); }
          break;
        case 'message_replace': job.answer = (event.answer || '').slice(0, 100_000); break;
        case 'message_file': if (event.belongs_to !== 'user' && event.type === 'image') addCandidates(event); break;
        case 'workflow_finished':
          job.workflowStatus = data.status;
          if (data.status === 'failed' || data.status === 'stopped') throw new Error(data.error || 'Dify 工作流未完整执行成功。');
          if (data.status === 'partial-succeeded') job.workflowWarning = 'Dify 有部分节点未成功，已保存本次可用图片。';
          addCandidates(data.outputs); break;
        case 'message_end': finished = true; addCandidates(event.files); break;
        case 'error': throw new Error(event.message || 'Dify 生成失败，请稍后重试。');
        case 'human_input_required': case 'workflow_paused': throw new Error('Dify 工作流需要人工确认，请在 Dify 中移除暂停节点后重试。');
      }
    }
    if (!finished) throw new Error('Dify 连接提前结束，未收到完成确认。请稍后重试。');
    addCandidates(job.answer);
    await storeResults(job, candidates, controller.signal);
    logStage(job, '生成完成', 'done');
    await update(job, { status: 'completed', finishedAt: new Date().toISOString(), duration: Math.round((Date.now() - started) / 1000) });
    console.log(`[${job.id.slice(0, 8)}] completed: ${job.images.length} images, ${job.duration}s`);
  } catch (error) {
    if (job.difyTaskId) await difyRequest(`/chat-messages/${encodeURIComponent(job.difyTaskId)}/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user }), signal: AbortSignal.timeout(5000) }).catch(() => {});
    let message = controller.signal.aborted ? '生成超过 8 分钟，请稍后重试。' : error.message || '生成失败，请稍后重试。';
    message = message.replace(/app-[A-Za-z0-9_-]+/g, '[redacted]').slice(0, 600);
    console.error(`[${job.id.slice(0, 8)}] ${message}`);
    await update(job, { status: 'error', error: message, finishedAt: new Date().toISOString(), duration: Math.round((Date.now() - started) / 1000) });
  } finally {
    clearTimeout(timeout); activeUsers.delete(job.owner);
    for (const client of listeners.get(job.id) || []) client.end();
    listeners.delete(job.id);
  }
}

async function readBody(req, limit = MAX_FILE + 32_000) {
  if (Number(req.headers['content-length']) > limit) throw Object.assign(new Error('上传图片必须小于 3 MB。'), { status: 413 });
  let length = 0; const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw Object.assign(new Error('上传图片必须小于 3 MB。'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function sendFile(res, path, type, downloadName) {
  const info = await stat(path);
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': info.size, 'Cache-Control': 'private, no-cache', ...(downloadName ? { 'Content-Disposition': `attachment; filename="${downloadName}"` } : {}) });
  createReadStream(path).on('error', () => res.destroy()).pipe(res);
}

const staticFiles = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['public/app.js', 'text/javascript; charset=utf-8']],
  ['/compress.js', ['public/compress.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['public/styles.css', 'text/css; charset=utf-8']],
  ['/favicon.svg', ['public/favicon.svg', 'image/svg+xml']],
  ['/vendor/heic-to.js', ['node_modules/heic-to/dist/csp/heic-to.js', 'text/javascript; charset=utf-8']],
]);

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
  try {
    const host = req.headers.host || '';
    const allowed = [`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`];
    if (!allowed.includes(host)) return json(res, 403, { error: '本地工作台仅允许 localhost 访问。' });
    if (req.headers['sec-fetch-site'] === 'cross-site') return json(res, 403, { error: '不允许跨站访问。' });
    if (req.method === 'POST' && req.headers.origin && !allowed.some(host => req.headers.origin === `http://${host}`)) return json(res, 403, { error: '请求来源无效。' });
    const url = new URL(req.url, `http://${host}`);
    if (!['GET', 'POST'].includes(req.method)) return json(res, 405, { error: '不支持的请求方法。' });
    if (req.method === 'GET' && staticFiles.has(url.pathname)) {
      const [path, type] = staticFiles.get(url.pathname); return await sendFile(res, resolve(ROOT, path), type);
    }
    const owner = session(req, res);
    if (req.method === 'GET' && url.pathname === '/api/health') return json(res, 200, { ready: true, app: '造景师' });
    if (req.method === 'GET' && url.pathname === '/api/sample') return await sendFile(res, resolve(ROOT, SAMPLE), 'image/jpeg');
    if (req.method === 'GET' && url.pathname === '/api/jobs') return json(res, 200, { jobs: [...jobs.values()].filter(job => job.owner === owner).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-30).map(publicJob) });
    if (req.method === 'POST' && url.pathname === '/api/jobs') {
      if (activeUsers.has(owner)) return json(res, 409, { error: '上一组图片还在生成，请完成后再开始。' });
      if (activeUsers.size >= 2) return json(res, 429, { error: '工作台正忙，请稍后重试。' });
      activeUsers.add(owner);
      let job;
      try {
        const body = await readBody(req);
        const request = new Request(`http://${host}/api/jobs`, { method: 'POST', headers: { 'Content-Type': req.headers['content-type'] || '' }, body });
        const form = await request.formData();
        const image = form.get('image'); const ratio = form.get('ratio'); const scene = form.get('scene'); const count = Number(form.get('count'));
        const prompt = String(form.get('prompt') || '').trim();
        if (!(image instanceof File) || !image.size) throw new Error('请先上传一张商品图。');
        if (image.size > MAX_FILE) throw new Error('图片超过 3 MB，请等待浏览器压缩完成。');
        if (!RATIOS.includes(ratio) || !SCENES.includes(scene) || !Number.isInteger(count) || count < 1 || count > 4) throw new Error('请选择有效的尺寸、场景和数量。');
        if (prompt.length > 2000) throw new Error('补充要求请控制在 2000 字以内。');
        const bytes = Buffer.from(await image.arrayBuffer());
        const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
        const isPng = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        const isWebp = bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
        if (!isJpeg && !isPng && !isWebp) throw new Error('图片格式不支持，请上传 JPG、PNG、WebP，或等待 HEIC 转换完成。');
        const extension = isJpeg ? 'jpg' : isPng ? 'png' : 'webp';
        job = { id: randomUUID(), owner, ratio, scene, count, prompt, status: 'running', createdAt: new Date().toISOString(), stage: '准备生成', stageKind: 'upload', steps: [], images: [], answer: '', file: { name: `product.${extension}`, mime: `image/${isJpeg ? 'jpeg' : extension}`, bytes: bytes.length } };
        await mkdir(resolve(DATA, job.id), { mode: 0o700 });
        await writeFile(resolve(DATA, job.id, 'source.' + extension), bytes, { mode: 0o600 });
        await save(job); jobs.set(job.id, job);
        json(res, 202, publicJob(job));
        void generate(job, bytes).catch(error => { activeUsers.delete(owner); console.error('Background job failed:', error.message); });
      } catch (error) { activeUsers.delete(owner); throw Object.assign(error, { status: error.status || 400 }); }
      return;
    }
    const recoverRoute = /^\/api\/jobs\/([a-f0-9-]{36})\/recover$/.exec(url.pathname);
    if (req.method === 'POST' && recoverRoute) {
      const job = jobs.get(recoverRoute[1]);
      if (!job || job.owner !== owner) return json(res, 404, { error: '找不到这次生成记录。' });
      if (!job.conversationId) return json(res, 400, { error: '没有可恢复的 Dify 会话，请重新生成。' });
      if (job.status === 'completed') return json(res, 200, publicJob(job));
      if (activeUsers.has(owner) || activeUsers.size >= 2) return json(res, 409, { error: '工作台正忙，请稍后再试。' });
      activeUsers.add(owner);
      job.status = 'running'; job.error = null;
      json(res, 202, publicJob(job));
      void recoverJob(job).catch(error => { activeUsers.delete(owner); console.error('Recovery failed:', error.message); });
      return;
    }
    const route = /^\/api\/jobs\/([a-f0-9-]{36})(?:\/(source|events|images\/([a-f0-9-]{36}\.(?:jpg|png|webp))))?$/.exec(url.pathname);
    if (req.method === 'GET' && route) {
      const job = jobs.get(route[1]);
      if (!job || job.owner !== owner) return json(res, 404, { error: '找不到这次生成记录。' });
      if (!route[2]) return json(res, 200, publicJob(job));
      if (route[2] === 'source') return await sendFile(res, resolve(DATA, job.id, 'source.' + job.file.name.split('.').at(-1)), job.file.mime);
      if (route[3]) {
        const index = job.images.findIndex(image => image.filename === route[3] || image.originalFilename === route[3]);
        if (index < 0) return json(res, 404, { error: '图片不存在。' });
        const original = job.images[index].originalFilename === route[3];
        const type = { '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }[extname(route[3])];
        return await sendFile(res, resolve(DATA, job.id, route[3]), type, url.searchParams.has('download') ? `zaojing-${job.id.slice(0, 8)}-${index + 1}${original ? '-original' : ''}${extname(route[3])}` : null);
      }
      if (route[2] === 'events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.write(`data: ${JSON.stringify(publicJob(job))}\n\n`);
        if (job.status !== 'running') return res.end();
        if (!listeners.has(job.id)) listeners.set(job.id, new Set());
        listeners.get(job.id).add(res);
        const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15_000);
        res.on('close', () => { clearInterval(heartbeat); listeners.get(job.id)?.delete(res); });
        return;
      }
    }
    return json(res, 404, { error: '未找到此页面。' });
  } catch (error) {
    if (!res.headersSent) json(res, error.status || (error.code === 'ENOENT' ? 404 : 500), { error: error.status ? error.message : '服务暂时不可用，请检查本地服务是否正常运行。' });
    else res.end();
    console.error('Request error:', error.code || error.name);
  }
});
server.requestTimeout = 60_000;
server.listen(PORT, HOST, () => console.log(`造景工作台已启动：http://localhost:${PORT}\n密钥：服务端 AES-256-GCM 加密配置已加载`));
