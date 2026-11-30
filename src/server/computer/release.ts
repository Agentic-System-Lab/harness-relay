/*
 * The Cua release Settings installs (`install.ts`): its version, the oldest `cua` the computer tools start,
 * and its archives' sizes and checksums, which change together. It imports nothing, so that the CLI versions
 * workflow's check of Cua's newest release (`scripts/cli-check/cua.ts`) reads it without the server's modules.
 * Moving to a newer Cua is a change here, made by hand: the workflow opens an issue when one is out, quoting
 * the new release's sizes and checksums.
 */

/** The version Settings installs, the one the computer tools were checked with. */
export const CUA_VERSION = '0.31.7';
/** The oldest `cua` the computer tools start: its `mcp` server's computer tools and `sb` commands as they use them. */
export const CUA_MIN_VERSION = '0.31.0';

/** The systems Cua publishes its command-line tool for: `cua-cli-<version>-<target>.tar.gz` (`.zip` on Windows). */
export const CUA_TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'windows-arm64', 'windows-x64'] as const;
export type CuaTarget = (typeof CUA_TARGETS)[number];

// https://github.com/trycua/cua/releases/download/cua-sdk-v0.31.7/checksums.txt, and each archive's size (the
// release's own release-artifacts.json lists both).
export const CUA_SIZES: Record<CuaTarget, number> = {
  'darwin-arm64': 84_550_047,
  'darwin-x64': 91_622_334,
  'linux-arm64': 87_715_592,
  'linux-x64': 95_419_318,
  'windows-arm64': 88_604_488,
  'windows-x64': 95_936_259,
};
export const CUA_SUMS: Record<CuaTarget, string> = {
  'darwin-arm64': 'e6c0c369a770941b83463b9f7588491f5ec326e659592eca538d7d24233789f8',
  'darwin-x64': 'b52ec2f5df7908c501a6cffd4efa6d0de516d498837cedb115b2419c00d265d1',
  'linux-arm64': 'a31cbed8f203c7abb142d7914878327895ad85be45719f32945e3922c50de1da',
  'linux-x64': 'cf4c626cd4cbfe5cafee23d37dc368aa932aecbab85618fd75e202b83dc4d8cc',
  'windows-arm64': '6a2ba3d97e2e299fc44d2c3f5eef37af3d2e7eda51bb974c19dde806f7f660c5',
  'windows-x64': '83cf6d4debc34d556284b0f608072c6994fc8dee9b6055f923ff33c522fd60dd',
};
