/**
 * Content-Addressable Store (CAS) for immutable benchmark evidence & artifacts.
 * Layout: <root>/cas/sha256/<2>/<62> (Runner Architecture §6.1, §6.4).
 */

import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson, sha256 } from '../contracts/hashing.ts';

export class ContentAddressableStore {
  readonly baseDir: string;

  constructor(storeRoot: string) {
    this.baseDir = path.join(storeRoot, 'cas', 'sha256');
    fs.mkdirSync(this.baseDir, { recursive: true });
  }

  private pathForHash(hash: string): string {
    if (!/^[a-f0-9]{64}$/.test(hash)) {
      throw new Error(`Invalid sha256 hash: ${hash}`);
    }
    return path.join(this.baseDir, hash.slice(0, 2), hash.slice(2));
  }

  putBytes(data: Buffer): { ref: string; hash: string; bytes: number } {
    const hash = sha256(data);
    const dest = this.pathForHash(hash);
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
      const fd = fs.openSync(tmp, 'wx');
      try {
        fs.writeSync(fd, data);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      try {
        fs.renameSync(tmp, dest);
      } catch {
        // Concurrent identical write is fine for CAS
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      }
    }
    return { ref: `cas://sha256/${hash}`, hash, bytes: data.length };
  }

  putText(text: string): { ref: string; hash: string; bytes: number } {
    return this.putBytes(Buffer.from(text, 'utf8'));
  }

  putJson(value: unknown): { ref: string; hash: string; bytes: number } {
    return this.putText(canonicalJson(value));
  }

  getBytes(ref: string): Buffer {
    const hash = this.parseRef(ref);
    const fullPath = this.pathForHash(hash);
    const data = fs.readFileSync(fullPath);
    if (sha256(data) !== hash) {
      throw new Error(`CAS integrity mismatch for ${ref}`);
    }
    return data;
  }

  getText(ref: string): string {
    return this.getBytes(ref).toString('utf8');
  }

  getJson<T = unknown>(ref: string): T {
    return JSON.parse(this.getText(ref)) as T;
  }

  has(ref: string): boolean {
    try {
      const hash = this.parseRef(ref);
      return fs.existsSync(this.pathForHash(hash));
    } catch {
      return false;
    }
  }

  private parseRef(ref: string): string {
    const prefix = 'cas://sha256/';
    if (!ref.startsWith(prefix)) {
      throw new Error(`Unsupported CAS ref: ${ref}`);
    }
    return ref.slice(prefix.length);
  }
}
