/*
 * The Cua release Settings installs (`install.ts`): its version, the oldest `cua` the computer tools start,
 * and its archives' sizes and checksums, which change together. It imports nothing, so that the CLI versions
 * workflow's check of Cua's newest release (`scripts/cli-check/cua.ts`) reads it without the server's modules.
 * Moving to a newer Cua is a change here, made by hand: the workflow opens an issue when one is out, quoting
 * the new release's sizes and checksums.
 */

/** The version Settings installs, the one the computer tools were checked with. */
export const CUA_VERSION = '0.34.10';
/** The oldest `cua` the computer tools start: its `mcp` server's computer tools and `sb` commands as they use them. */
export const CUA_MIN_VERSION = '0.31.0';

/** The systems Cua publishes its command-line tool for: `cua-cli-<version>-<target>.tar.gz` (`.zip` on Windows). */
export const CUA_TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'windows-arm64', 'windows-x64'] as const;
export type CuaTarget = (typeof CUA_TARGETS)[number];

// https://github.com/trycua/cua/releases/download/cua-sdk-v0.34.10/checksums.txt, and each archive's size (the
// release's own release-artifacts.json lists both).
export const CUA_SIZES: Record<CuaTarget, number> = {
  'darwin-arm64': 93_634_472,
  'darwin-x64': 100_730_136,
  'linux-arm64': 92_369_867,
  'linux-x64': 100_703_523,
  'windows-arm64': 93_347_268,
  'windows-x64': 101_335_769,
};
export const CUA_SUMS: Record<CuaTarget, string> = {
  'darwin-arm64': '22ac97763389658003cd8c7adb5a3a958e8aafd97df8207411c3a762d7fbc542',
  'darwin-x64': '5213a8a6fab4c0a5c9436e4d1a72ce056a1dbc6b6fbd92c10c038ac1a5bf61df',
  'linux-arm64': '206c1a0fbfe80cbc1c5750d658e0cead2700535f40267772b077cd84d6f861a2',
  'linux-x64': '1adbd156b5473d4994c48226bc8ab3f6d78b624054d44130d3e373afb3024bbd',
  'windows-arm64': 'fabbb13595f9a8ac199cbdef004044d056fd4669ff6015ff9d22fd9e2c2708ef',
  'windows-x64': '0cd7a8bd70df1ca10e4f70784174c816fbd58b9be810657d8f1689e24a251e52',
};
