import { createHash, createPublicKey, verify } from 'node:crypto';

export const sha256 = (b: string | Uint8Array) => createHash('sha256').update(b).digest('hex');
export const sourceId = (repo: string, branch: string) => sha256(repo.toLowerCase() + '\n' + branch).slice(0, 32);
export const hashPattern = /^[0-9a-f]{64}$/;
export const maxBlob = 128 * 1024 * 1024;
export const maxIndex = 4 * 1024 * 1024;
export const maxEnvelope = 512 * 1024;
export type BlobInfo = { hash: string; size: number };
export type Manifest = {
  version: 1; sourceId: string; sequence: number; commit: string; index: BlobInfo; shards: BlobInfo[];
};
export type Envelope = { payload: string; signature: string };
export type ServerConfig = { sourceId: string; publicKey: string; publisherHash: string; readers: Record<string, string> };
export type Publisher = { sourceId: string; token: string; privateKey: string };
export type Device = { publicKey: string; token: string };

export function publicKey(base64: string) {
  const key = createPublicKey({ key: Buffer.from(base64, 'base64'), format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ed25519') throw Error('发布公钥类型无效');
  return key;
}

// Sign the exact UTF-8 bytes, not a platform-specific re-serialization of JSON.
export function validateEnvelope(envelope: Envelope, source: string, key: string): Manifest {
  if (!envelope || typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string' ||
      Buffer.byteLength(envelope.payload) > maxEnvelope || !verify(null, Buffer.from(envelope.payload),
        publicKey(key), Buffer.from(envelope.signature, 'base64'))) throw Error('笔记发布签名无效');
  const m: Manifest = JSON.parse(envelope.payload);
  function valid(blob: BlobInfo, limit: number) {
    return blob && typeof blob.hash === 'string' && hashPattern.test(blob.hash) &&
      Number.isSafeInteger(blob.size) && blob.size >= 32 && blob.size % 16 === 0 && blob.size <= limit;
  }
  if (!m || m.version !== 1 || m.sourceId !== source || !Number.isSafeInteger(m.sequence) || m.sequence <= 0 ||
      typeof m.commit !== 'string' || !/^[a-f0-9]{40}$/.test(m.commit) || !valid(m.index, maxIndex) ||
      !Array.isArray(m.shards) || m.shards.length > 2000 || !m.shards.every(b => valid(b, maxBlob))) {
    throw Error('笔记发布清单格式或来源无效');
  }
  return m;
}
