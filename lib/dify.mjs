import { createDecipheriv } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const DIFY_BASE = (process.env.DIFY_API_BASE_URL || 'https://api.dify.ai/v1').replace(/\/$/, '');

export async function readApiKey() {
  const key = Buffer.from(process.env.DIFY_ENCRYPTION_KEY || '', 'base64');
  if (key.length !== 32) throw new Error('服务端密钥未配置，请运行 npm run configure。');
  const encrypted = JSON.parse(await readFile(new URL('../.local/dify-key.enc', import.meta.url), 'utf8'));
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(encrypted.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(encrypted.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(encrypted.ciphertext, 'base64')), decipher.final()]).toString('utf8');
}

let credential;
export async function difyRequest(path, options = {}) {
  credential ||= await readApiKey();
  const response = await fetch(DIFY_BASE + path, {
    ...options,
    headers: { ...options.headers, Authorization: `Bearer ${credential}` },
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    const detail = String(error.message || error.code || response.statusText).replaceAll(credential, '[redacted]').slice(0, 500);
    const labels = { 401: 'Dify 密钥无效，请在服务端重新配置。', 403: 'Dify 拒绝了请求，请检查应用权限。', 429: 'Dify 请求过于频繁或额度不足，请稍后重试。' };
    throw new Error(labels[response.status] || `Dify 请求失败（${response.status}）：${detail}`);
  }
  return response;
}

// Chunks are not message boundaries: preserve partial UTF-8, CRLF and multi-line data.
export async function* readSSE(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  const decode = (frame) => {
    const lines = frame.split(/\r?\n/).filter(line => line.startsWith('data:'));
    if (!lines.length) return null;
    const data = lines.map(line => line.slice(5).trimStart()).join('\n');
    if (!data || data === '[DONE]') return null;
    return JSON.parse(data);
  };
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    if (buffer.length > 20_000_000) throw new Error('Dify 返回的单条消息过大。');
    let match;
    while ((match = /\r?\n\r?\n/.exec(buffer))) {
      const frame = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      const event = decode(frame);
      if (event) yield event;
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) { const event = decode(buffer); if (event) yield event; }
}

export function imageCandidates(value) {
  const urls = new Set();
  const add = (url) => {
    if (typeof url !== 'string') return;
    const cleaned = url.trim().replaceAll('&amp;', '&').replace(/[),.;]+$/, '');
    if (/^(https:\/\/|\/files\/)/i.test(cleaned)) urls.add(cleaned);
  };
  const walk = (item, depth = 0) => {
    if (depth > 12 || item == null) return;
    if (typeof item === 'string') {
      for (const match of item.matchAll(/!\[[^\]]*\]\(\s*<?(https:\/\/[^\s)>]+|\/files\/[^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g)) add(match[1]);
      for (const match of item.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)) add(match[1]);
      for (const match of item.matchAll(/https:\/\/[^\s<>"'\\]+/g)) {
        const url = match[0];
        if (/\.(png|jpe?g|webp)(?:\?|$)/i.test(url) || /\/files\/(tools\/|[^/]+\/file-preview)/i.test(url)) add(url);
      }
      if (item.trim().startsWith('{') || item.trim().startsWith('[')) {
        try { walk(JSON.parse(item), depth + 1); } catch {}
      }
    } else if (Array.isArray(item)) item.forEach(child => walk(child, depth + 1));
    else if (typeof item === 'object') {
      if (item.type === 'image' || item.mime_type?.startsWith('image/') || item.image_url) {
        add(item.url || item.remote_url || item.preview_url || item.download_url);
        add(typeof item.image_url === 'string' ? item.image_url : item.image_url?.url);
      }
      for (const [key, child] of Object.entries(item)) {
        if (/^(url|image_url|download_url|preview_url)$/.test(key)) add(child);
        else if (!['inputs', 'product_image', 'process_data'].includes(key)) walk(child, depth + 1);
      }
    }
  };
  walk(value);
  return [...urls];
}
