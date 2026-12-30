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
// https://github.com/ollama/ollama/releases/download/v0.40.26/sha256sum.txt
export const OLLAMA_ASSETS: Record<OllamaAssetTarget, Omit<OllamaReleaseAsset, 'url'>> = {
  darwin: {
    filename: 'ollama-darwin.tgz',
    archive: 'tgz',
    sha256: '9398294c675959cbe0e01aa87682dc01efd36a38d307eaa7ce1ba4bae040ab3c',
    size: 199_141_603,
  },
  'linux-x64': {
    filename: 'ollama-linux-amd64.tar.zst',
    archive: 'tar.zst',
    sha256: 'af4d3fd9162092b20626fcf1c28903d45fffe4b32a58a10343121467122a802d',
    size: 1_757_318_934,
  },
  'linux-x64-rocm': {
    filename: 'ollama-linux-amd64-rocm.tar.zst',
    archive: 'tar.zst',
    sha256: '989e254f25f70c16662db7b0119b919900c4b1a693c8bc83de38e0fcf935ea30',
    size: 1_089_350_042,
  },
  'linux-arm64': {
    filename: 'ollama-linux-arm64.tar.zst',
    archive: 'tar.zst',
    sha256: '9be76f2e6c315b9d60b4a4bdcf6620e91bb742ab238f0daffb71a4c8e110aaaa',
    size: 1_822_722_683,
  },
  'win32-x64': {
    filename: 'ollama-windows-amd64.zip',
    archive: 'zip',
    sha256: '29af00634c3e9122d0c48bc4973b96b5a1fd62ce359b0a25043c36c522bfc891',
    size: 1_812_044_673,
  },
  'win32-arm64': {
    filename: 'ollama-windows-arm64.zip',
    archive: 'zip',
    sha256: 'fe1fd4d173883f2f4cc2dee2b33df05412afdc7ca4635690a3048aaa67687984',
    size: 467_698_014,
  },
};
