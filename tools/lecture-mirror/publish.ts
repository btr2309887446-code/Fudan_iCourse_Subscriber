import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { maxBlob, maxIndex, sha256, sourceId, validateEnvelope, type Publisher, type Manifest, type BlobInfo } from './protocol.ts';

export async function publish(url: string, config: Publisher, repo: string, branch: string, checkout: string) {
  const target = new URL(url);
  if (target.username || target.password || target.href !== target.origin + '/' ||
      (target.protocol !== 'https:' && !(target.protocol === 'http:' && target.hostname === '127.0.0.1'))) {
    throw Error('必须指定 HTTPS 服务器根地址；HTTP 仅允许 127.0.0.1 本机测试');
  }
  if (config.sourceId !== sourceId(repo, branch) || !/^[\w-]{43}$/.test(config.token)) throw Error('发布来源或令牌格式错误');
  const key = createPrivateKey({ key: Buffer.from(config.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
  const publicKey = createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: checkout, maxBuffer: maxBlob + 1024 });
  const commit = git('rev-parse', 'HEAD').toString().trim();
  const sequence = Number(git('show', '-s', '--format=%ct', commit).toString().trim());
  // Never publish arbitrary working-tree files, symlinks or untracked secrets.
  const tree = git('ls-tree', '-rz', commit, '--', 'data/').toString().split('\0');
  const entries = tree.flatMap(line => {
    const match = /^100644 blob ([0-9a-f]{40})\tdata\/(icourse-index\.enc|shards\/[\w.-]+\.db\.gz\.enc)$/.exec(line);
    return match ? [{ oid: match[1], index: match[2] === 'icourse-index.enc' }] : [];
  });
  if (!entries.some(e => e.index) || entries.length > 2001) throw Error('未找到 v4 加密数据，或分片数超限');
  async function send(method: 'HEAD' | 'PUT', path: string, body?: string | Buffer) {
    const r = await fetch(target.origin + '/v1/' + path, {
      method, headers: { Authorization: 'Bearer ' + config.token }, body,
      redirect: 'error', signal: AbortSignal.timeout(300000),
    });
    if (method === 'HEAD' && r.status === 404) return false;
    if (!r.ok) throw Error('发布请求失败 HTTP ' + r.status + '；未确认发布，请重试或核对版本');
    return true;
  }
  let index: BlobInfo | undefined, uploaded = 0;
  const shards: BlobInfo[] = [];
  for (const entry of entries) {
    const bytes = git('cat-file', 'blob', entry.oid);
    if (bytes.length < 32 || bytes.length % 16 || bytes.length > (entry.index ? maxIndex : maxBlob) ||
        bytes.subarray(0, 8).toString() !== 'Salted__') throw Error('文件不是受支持的密文');
    const blob = { hash: sha256(bytes), size: bytes.length };
    if (entry.index) index = blob; else shards.push(blob);
    const path = 'blobs/' + blob.hash;
    if (!await send('HEAD', path)) { await send('PUT', path, bytes); uploaded++; }
  }
  const manifest: Manifest = { version: 1, sourceId: config.sourceId, sequence, commit, index: index!, shards };
  const payload = JSON.stringify(manifest);
  const envelope = { payload, signature: sign(null, Buffer.from(payload), key).toString('base64') };
  validateEnvelope(envelope, config.sourceId, publicKey);
  await send('PUT', 'latest', JSON.stringify(envelope));
  return { commit, uploaded, files: entries.length };
}

if (import.meta.main) {
  const [checkout, repo = 'btr2309887446-code/Fudan_iCourse_Subscriber', branch = 'data'] = process.argv.slice(2);
  const secret = process.env.MIRROR_PUBLISHER || (process.env.MIRROR_KEY_FILE && await readFile(process.env.MIRROR_KEY_FILE, 'utf8'));
  if (!checkout || !secret || !process.env.MIRROR_URL) throw Error('需要数据分支检出目录、MIRROR_URL 和发布配置');
  let config: Publisher;
  try { config = JSON.parse(secret); } catch { throw Error('发布配置 JSON 格式错误'); }
  console.log(await publish(process.env.MIRROR_URL, config, repo, branch, checkout));
}
