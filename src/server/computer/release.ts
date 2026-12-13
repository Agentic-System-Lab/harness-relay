/*
 * The Cua release Settings installs (`install.ts`): its version, the oldest `cua` the computer tools start,
 * and its archives' sizes and checksums, which change together. It imports nothing, so that the CLI versions
 * workflow's check of Cua's newest release (`scripts/cli-check/cua.ts`) reads it without the server's modules.
 * Moving to a newer Cua is a change here, made by hand: the workflow opens an issue when one is out, quoting
 * the new release's sizes and checksums.
 */

/** The version Settings installs, the one the computer tools were checked with. */
export const CUA_VERSION = '0.31.22';
/** The oldest `cua` the computer tools start: its `mcp` server's computer tools and `sb` commands as they use them. */
export const CUA_MIN_VERSION = '0.31.0';

/** The systems Cua publishes its command-line tool for: `cua-cli-<version>-<target>.tar.gz` (`.zip` on Windows). */
export const CUA_TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'windows-arm64', 'windows-x64'] as const;
export type CuaTarget = (typeof CUA_TARGETS)[number];

// https://github.com/trycua/cua/releases/download/cua-sdk-v0.31.22/checksums.txt, and each archive's size (the
// release's own release-artifacts.json lists both).
export const CUA_SIZES: Record<CuaTarget, number> = {
  'darwin-arm64': 84_647_620,
  'darwin-x64': 91_759_694,
  'linux-arm64': 87_822_553,
  'linux-x64': 95_742_669,
  'windows-arm64': 88_886_029,
  'windows-x64': 96_313_456,
};
export const CUA_SUMS: Record<CuaTarget, string> = {
  'darwin-arm64': '0f71f7d332d08ef6de254037c602bead3148b68dbacf013f4c08e3ad5a2e5cff',
  'darwin-x64': 'c53568f19799817f7d1efd946e9c7f1ea2b4f09748f5534a6d2c2cd921760070',
  'linux-arm64': '597fcf526d2df59893b984ecb55ae47d1c45ea079104cb8c7b8e0e9e7cddb03f',
  'linux-x64': '82aff27e2591058bd085b2ca83db7c0194aef9954b8a3e77f60eb10514aed94a',
  'windows-arm64': 'b217fc5617c5f7ecad6608996e66997553f184ad9c8c65c0c395ec8ad517ad5e',
  'windows-x64': '4e40f8ba0c8339347c32e748c7e38e1f21d6544e3ccf4666ade5a7c3a98f73ef',
};
