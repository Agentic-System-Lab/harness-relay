/*
 * The Cua release Settings installs (`install.ts`): its version, the oldest `cua` the computer tools start,
 * and its archives' sizes and checksums, which change together. It imports nothing, so that the CLI versions
 * workflow's check of Cua's newest release (`scripts/cli-check/cua.ts`) reads it without the server's modules.
 * Moving to a newer Cua is a change here, made by hand: the workflow opens an issue when one is out, quoting
 * the new release's sizes and checksums.
 */

/** The version Settings installs, the one the computer tools were checked with. */
export const CUA_VERSION = '0.31.2';
/** The oldest `cua` the computer tools start: its `mcp` server's computer tools and `sb` commands as they use them. */
export const CUA_MIN_VERSION = '0.31.0';

/** The systems Cua publishes its command-line tool for: `cua-cli-<version>-<target>.tar.gz` (`.zip` on Windows). */
export const CUA_TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'windows-arm64', 'windows-x64'] as const;
export type CuaTarget = (typeof CUA_TARGETS)[number];

// https://github.com/trycua/cua/releases/download/cua-sdk-v0.31.2/checksums.txt, and each archive's size (the
// release's own release-artifacts.json lists both).
export const CUA_SIZES: Record<CuaTarget, number> = {
  'darwin-arm64': 84_536_919,
  'darwin-x64': 91_509_187,
  'linux-arm64': 87_722_768,
  'linux-x64': 95_432_014,
  'windows-arm64': 88_650_666,
  'windows-x64': 95_948_086,
};
export const CUA_SUMS: Record<CuaTarget, string> = {
  'darwin-arm64': '6f27a92d7e8734391520bc5ff48962b9954c6aa9b8877136a5c6b92846656c46',
  'darwin-x64': '9262dbf8f0b91549c2333dfebf130ef48a89e1cc0b57c6e87a4ec8b2c2ad776b',
  'linux-arm64': 'cb3e6d19febbb3cc1c2ac6a9560db489bece0b9f33a06651fb3704c1de0a8710',
  'linux-x64': '64c3a3299028afe2232420060c08d849f1480f506db1dcf5fa944efc8d4e60ae',
  'windows-arm64': 'b80cb74d290a4902b51e97a1aa96375bf2d38eb20894d52a3cf75f5c0f78f6a7',
  'windows-x64': '4ecf32607d6fa96c3ba00434615aa9d0a547d7a53b00bfe977b172bb9aa4cc10',
};
