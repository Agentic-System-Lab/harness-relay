/*
 * The Cua release Settings installs (`install.ts`): its version, the oldest `cua` the computer tools start,
 * and its archives' sizes and checksums, which change together. It imports nothing, so that the CLI versions
 * workflow's check of Cua's newest release (`scripts/cli-check/cua.ts`) reads it without the server's modules.
 * Moving to a newer Cua is a change here, made by hand: the workflow opens an issue when one is out, quoting
 * the new release's sizes and checksums.
 */

/** The version Settings installs, the one the computer tools were checked with. */
export const CUA_VERSION = '0.36.39';
/** The oldest `cua` the computer tools start: its `mcp` server's computer tools and `sb` commands as they use them. */
export const CUA_MIN_VERSION = '0.31.0';

/** The systems Cua publishes its command-line tool for: `cua-cli-<version>-<target>.tar.gz` (`.zip` on Windows). */
export const CUA_TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'windows-arm64', 'windows-x64'] as const;
export type CuaTarget = (typeof CUA_TARGETS)[number];

// https://github.com/trycua/cua/releases/download/cua-sdk-v0.36.39/checksums.txt, and each archive's size (the
// release's own release-artifacts.json lists both).
export const CUA_SIZES: Record<CuaTarget, number> = {
  'darwin-arm64': 93_446_086,
  'darwin-x64': 100_716_452,
  'linux-arm64': 92_349_767,
  'linux-x64': 100_442_524,
  'windows-arm64': 93_549_790,
  'windows-x64': 101_430_155,
};
export const CUA_SUMS: Record<CuaTarget, string> = {
  'darwin-arm64': '990dfb24510c4799b214389985e381badc81e34d45e25b41dcd7a4b26d309da3',
  'darwin-x64': '91bb61c61ff110a5ea367c9744f294afcb0f0735cb61535cf78a9ae83a372fde',
  'linux-arm64': '8ee39daa7dec3f861e8f911a07e6bdc5e3a863351b7456eb7ae1b607c246d6b5',
  'linux-x64': 'f5db42c39ac447aa92583d4f7abfc9cb874fb95b865a1c005f0e6a1e47d086df',
  'windows-arm64': 'b6798647224961aa26cd0a26f2c218f31f2151be70330d7d1bc78d5df07ad466',
  'windows-x64': 'c49580707b610726cd93ef8fc2d644964ff2a4c6420d6d2e2cf8bf35738b0d35',
};
