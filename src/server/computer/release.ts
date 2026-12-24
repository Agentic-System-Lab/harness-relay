/*
 * The Cua release Settings installs (`install.ts`): its version, the oldest `cua` the computer tools start,
 * and its archives' sizes and checksums, which change together. It imports nothing, so that the CLI versions
 * workflow's check of Cua's newest release (`scripts/cli-check/cua.ts`) reads it without the server's modules.
 * Moving to a newer Cua is a change here, made by hand: the workflow opens an issue when one is out, quoting
 * the new release's sizes and checksums.
 */

/** The version Settings installs, the one the computer tools were checked with. */
export const CUA_VERSION = '0.33.7';
/** The oldest `cua` the computer tools start: its `mcp` server's computer tools and `sb` commands as they use them. */
export const CUA_MIN_VERSION = '0.31.0';

/** The systems Cua publishes its command-line tool for: `cua-cli-<version>-<target>.tar.gz` (`.zip` on Windows). */
export const CUA_TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'windows-arm64', 'windows-x64'] as const;
export type CuaTarget = (typeof CUA_TARGETS)[number];

// https://github.com/trycua/cua/releases/download/cua-sdk-v0.33.7/checksums.txt, and each archive's size (the
// release's own release-artifacts.json lists both).
export const CUA_SIZES: Record<CuaTarget, number> = {
  'darwin-arm64': 84_892_453,
  'darwin-x64': 91_779_243,
  'linux-arm64': 88_027_793,
  'linux-x64': 95_738_348,
  'windows-arm64': 89_039_299,
  'windows-x64': 96_523_933,
};
export const CUA_SUMS: Record<CuaTarget, string> = {
  'darwin-arm64': 'daaa4b7d9d249363a185b86980c91bd1208a1b422a59871a044a34850c877a99',
  'darwin-x64': 'dc5d4c4bac8b3cd5b4a1a361d5100e6282c0e3a86b6e09eb89913d9bf49cd960',
  'linux-arm64': 'f16fc6976e74a6c7b9199d7a4d3ec4059f30d183d1da8037340ac49407978160',
  'linux-x64': 'ad6554ba0ab9c08fb2ace2804ce40429b1a9fd84e187c6856f8b22d8121acd2b',
  'windows-arm64': 'd07a81efa3ef2ab92113b199ff35e73a544a848e7b1479f714bda1f94f4f2f03',
  'windows-x64': '935332f85402367cad454c608076fc347a1e59accf428d84da74c3012bdf2914',
};
