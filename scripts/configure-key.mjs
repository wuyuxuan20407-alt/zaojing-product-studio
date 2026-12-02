import { randomBytes, createCipheriv } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envFile = resolve(root, '.env.local');
let env = await readFile(envFile, 'utf8').catch(() => 'DIFY_API_BASE_URL=https://api.dify.ai/v1\nPORT=3000\nHOST=127.0.0.1\n');
let apiKey = env.match(/^DIFY_API_KEY=(.+)$/m)?.[1]?.trim();
if (!apiKey) {
  process.stdout.write('输入 Dify App API Key（输入不会显示），按回车保存：\n');
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.resume();
  apiKey = await new Promise((done) => {
    let value = '';
    const onData = (chunk) => {
      for (const char of chunk.toString()) {
        if (char === '\u0003') process.exit(130);
        if (char === '\r' || char === '\n') {
          process.stdin.off('data', onData);
          if (process.stdin.isTTY) process.stdin.setRawMode(false);
          process.stdin.pause();
          done(value.trim());
          return;
        }
        if (char === '\u007f') value = value.slice(0, -1);
        else value += char;
      }
    };
    process.stdin.on('data', onData);
  });
}
apiKey = apiKey.replace(/^<|>$/g, '');
if (!/^app-[A-Za-z0-9_-]+$/.test(apiKey)) throw new Error('请输入有效的 Dify App API Key。');
const key = randomBytes(32);
const iv = randomBytes(12);
const cipher = createCipheriv('aes-256-gcm', key, iv);
const ciphertext = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()]);
await mkdir(resolve(root, '.local'), { recursive: true, mode: 0o700 });
await writeFile(resolve(root, '.local/dify-key.enc'), JSON.stringify({
  version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64'),
}), { mode: 0o600 });
env = env.replace(/^DIFY_API_KEY=.*\n?/gm, '').replace(/^DIFY_ENCRYPTION_KEY=.*\n?/gm, '');
await writeFile(envFile, env.trimEnd() + '\nDIFY_ENCRYPTION_KEY=' + key.toString('base64') + '\n', { mode: 0o600 });
console.log('已加密保存密钥，并移除 .env.local 中的明文 API Key。');
