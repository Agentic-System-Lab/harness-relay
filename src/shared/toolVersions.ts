/**
 * Pinned release versions of non-agent external binaries that Harness Relay downloads on demand.
 * Kept with zero imports so `scripts/cli-check.ts` and `.github/workflows/cli-versions.yml` can
 * read them without loading server modules that inspect `DATA_DIR` / `process.env` at import time.
 *
 * Cua (`src/server/computer/release.ts`) and Ollama (`src/server/ollamaRelease.ts`) keep their own
 * checksum tables beside their versions; these five are referenced by both their server installers
 * and `scripts/cli-check/tools.ts`.
 */

/** Pinned official `ollama/ollama` version (`src/server/ollamaRelease.ts` / `src/server/ollama.ts`). */
export const OLLAMA_PINNED_VERSION = '0.40.25';

/** Pinned `ggml-org/whisper.cpp` release tag for `whisper-server` (`src/server/voice.ts`). */
export const WHISPER_ENGINE_TAG = 'b5907';

/** Pinned `k2-fsa/sherpa-onnx` release tag for offline speaker diarization (`src/server/diarization.ts`) and local neural TTS (`src/server/tts.ts`). */
export const SHERPA_RELEASE_TAG = 'v2.0.3';

/** Pinned `ollaya-dev/ollaya` release tag for System 1 decision models (`src/server/decisionSetup.ts`). */
export const OLLAYA_PINNED_TAG = 'v0.18.0';

/** Pinned `cli/cli` (GitHub CLI) version (`src/server/githubInstall.ts`). */
export const GITHUB_CLI_VERSION = '2.108.0';

/** Pinned `PowerShell/PowerShell` version for Teams connector (`src/server/connectors/teamsRuntime.ts`). */
export const POWERSHELL_VERSION = '7.7.1';
