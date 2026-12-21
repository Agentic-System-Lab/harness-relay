/*
 * The Cua release Settings installs (`install.ts`): its version, the oldest `cua` the computer tools start,
 * and its archives' sizes and checksums, which change together. It imports nothing, so that the CLI versions
 * workflow's check of Cua's newest release (`scripts/cli-check/cua.ts`) reads it without the server's modules.
 * Moving to a newer Cua is a change here, made by hand: the workflow opens an issue when one is out, quoting
 * the new release's sizes and checksums.
 */

/** The version Settings installs, the one the computer tools were checked with. */
export const CUA_VERSION = '0.33.0';
/** The oldest `cua` the computer tools start: its `mcp` server's computer tools and `sb` commands as they use them. */
export const CUA_MIN_VERSION = '0.31.0';

/** The systems Cua publishes its command-line tool for: `cua-cli-<version>-<target>.tar.gz` (`.zip` on Windows). */
export const CUA_TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'windows-arm64', 'windows-x64'] as const;
export type CuaTarget = (typeof CUA_TARGETS)[number];

// https://github.com/trycua/cua/releases/download/cua-sdk-v0.33.0/checksums.txt, and each archive's size (the
// release's own release-artifacts.json lists both).
export const CUA_SIZES: Record<CuaTarget, number> = {
  'darwin-arm64': 84_894_519,
  'darwin-x64': 91_795_183,
  'linux-arm64': 88_022_511,
  'linux-x64': 95_746_270,
  'windows-arm64': 89_092_106,
  'windows-x64': 96_464_337,
};
export const CUA_SUMS: Record<CuaTarget, string> = {
  'darwin-arm64': '2e670e47476fae2f2c6c0206bc590c380f4754b44a01a9ec9601e57df9293942',
  'darwin-x64': 'f1b50eabe9d9e71581cbb7758313f4a580fa719939d50bb50de1d867ea472abc',
  'linux-arm64': 'd4f95b5d3afd5609875501b68832b36d5f963e4ceff97393ac850e85b79e46e7',
  'linux-x64': '006fd80d489ec65d48a5c0db0e5d0f60c2d67e75d0d539d93475259cfbb02e9f',
  'windows-arm64': '578d69f5ff928cf7bf763e7dbd949e7fea2a46474441fe8dc524f8962fc5de27',
  'windows-x64': '2034155d2689b9f970c9d39c6d468bf9b444fc0a4a70436abe41e4346d2f46f2',
};
