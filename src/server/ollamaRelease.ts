/*
 * The Ollama release Settings installs (`ollama.ts`): its version, tag, and its six archives'
 * sizes and SHA-256 checksums, which change together. It imports only `OLLAMA_PINNED_VERSION`
 * from `src/shared/toolVersions.ts` (never any `src/server/` module), so that `scripts/cli-check/ollama.ts`
 * can read it before `isolate()` runs without loading `src/server/settings.ts` or freezing `DATA_DIR`.
 */
import { OLLAMA_PINNED_VERSION } from '../shared/toolVersions';

export const OLLAMA_VERSION = OLLAMA_PINNED_VERSION;
export const OLLAMA_RELEASE_TAG = `v${OLLAMA_VERSION}`;

export const OLLAMA_ASSET_TARGETS = ['darwin', 'linux-x64', 'linux-x64-rocm', 'linux-arm64', 'win32-x64', 'win32-arm64'] as const;
export type OllamaAssetTarget = (typeof OLLAMA_ASSET_TARGETS)[number];

export interface OllamaReleaseAsset {
  filename: string;
  archive: 'tgz' | 'tar.zst' | 'zip';
  sha256: string;
  size: number;
  url: string;
}

// Verified official checksums from:
// https://github.com/ollama/ollama/releases/download/v0.40.25/sha256sum.txt
export const OLLAMA_ASSETS: Record<OllamaAssetTarget, Omit<OllamaReleaseAsset, 'url'>> = {
  darwin: {
    filename: 'ollama-darwin.tgz',
    archive: 'tgz',
    sha256: '156f23311c9c6fe4c103f9f8dcbb9333856993d670991ab77205cfe23eadd988',
    size: 195_338_844,
  },
  'linux-x64': {
    filename: 'ollama-linux-amd64.tar.zst',
    archive: 'tar.zst',
    sha256: '48dae470e2cf4a5d42d36dcf8a9364facef4bd277bf2a7a5e7518a9991d4ef99',
    size: 1_756_992_961,
  },
  'linux-x64-rocm': {
    filename: 'ollama-linux-amd64-rocm.tar.zst',
    archive: 'tar.zst',
    sha256: '7f2078a8515bfb6f01a272469e012e602ac6957e05c4b136e44c755f5ad5b265',
    size: 1_088_215_264,
  },
  'linux-arm64': {
    filename: 'ollama-linux-arm64.tar.zst',
    archive: 'tar.zst',
    sha256: 'cdc2e8b70f6550fc42979eafc2dc1b8d1d2ed9343f430660696bb0a81027c373',
    size: 1_822_796_688,
  },
  'win32-x64': {
    filename: 'ollama-windows-amd64.zip',
    archive: 'zip',
    sha256: '200af8fb0c11526e1f35fff6302edd18908e571da77d30a228eeed49a73b0ec1',
    size: 1_808_745_969,
  },
  'win32-arm64': {
    filename: 'ollama-windows-arm64.zip',
    archive: 'zip',
    sha256: '52b7b14809a96b14f982600a73dac4d23b9d53bdda49ead6018ea0fdb8570d3a',
    size: 466_513_638,
  },
};
