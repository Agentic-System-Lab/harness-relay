import Base

# Formal model of Harness Relay's voice output (TTS), spoken layering, secret scrubbing,
# local neural TTS install lifecycle, audio mutual exclusion, and oral round briefings.
# Mirrors:
#   - `src/shared/speechScript.ts` (`ttsCloudMaySend`, `ttsSegmentSpoken`, `ttsMayAutoPlay`, `ttsPlaybackOnCapture`, `ttsInstallMayPublish`, `ttsBriefingRoute`, `ttsWarmupShouldRun`, `ttsLocalExecRoute`, `ttsLocalFailureKind`, `ttsSelectLocalBackend`, `ttsCudaPlatformSupported`, `ttsResolveCudaWheelTag`, `ttsCudaMemorySource`)
#   - `src/server/tts.ts` (`TtsService`) & `src/server/ttsWorker.ts` (`LocalTtsWorker`, `MlxTtsWorker`, `CudaTtsWorker`)
#   - `src/web/ttsPlayer.ts` (`TtsPlayer`)

# --- 1. Engine modes & speech depth -----------------------------------------

type TtsMode is Data:
  TtsBrowser{}
  TtsCloud{}
  TtsLocal{}

type SpeechDepth is Data:
  DepthFocus{}
  DepthFull{}

type SpokenLayer is Data:
  LayerAct{}
  LayerSecretAct{}
  LayerThinking{}
  LayerKnow{}
  LayerDetail{}

# --- 2. Spoken segment layering ---------------------------------------------

# Mirrors Focus Reading (`act` / `know` / `detail`) for spoken output, with two strict rules:
# a secret-input card (`LayerSecretAct`) NEVER has its secret values spoken in any depth,
# and raw reasoning traces (`LayerThinking`) are NEVER spoken in any depth.
# Non-secret `act` cards and `know` segments are spoken in both `focus` and `full` depths.
# `detail` segments (intermediate progress text and short tool step summaries) are spoken only in `full` depth.
def tts_segment_spoken(layer: SpokenLayer, depth: SpeechDepth) -> Bool:
  match layer depth:
    case LayerSecretAct{} _:
      False{}
    case LayerThinking{} _:
      False{}
    case LayerAct{} _:
      True{}
    case LayerKnow{} _:
      True{}
    case LayerDetail{} DepthFocus{}:
      False{}
    case LayerDetail{} DepthFull{}:
      True{}

# --- 3. Cloud TTS secret & configuration gate -------------------------------

# Cloud TTS (`/audio/speech`) may send text ONLY when:
#   - engine mode is `TtsCloud`
#   - selected backend & model are configured and ready (`backend_ready`)
#   - text is non-empty (`has_text`) and within `TTS_MAX_CHARS` (`within_limit`)
#   - text does NOT contain unmasked secrets (`has_secret == False`)
#   - text does NOT originate from a secret card (`from_secret_card == False`)
def tts_cloud_may_send(
  mode: TtsMode,
  backend_ready: Bool,
  has_text: Bool,
  within_limit: Bool,
  has_secret: Bool,
  from_secret_card: Bool
) -> Bool:
  match mode backend_ready has_text within_limit has_secret from_secret_card:
    case TtsCloud{} True{} True{} True{} False{} False{}:
      True{}
    case _ _ _ _ _ _:
      False{}

# --- 4. Local neural TTS install & publish lifecycle ------------------------

type TtsInstallOutcome is Data:
  TtsInstallAllow{}
  TtsInstallRefuseProvided{}
  TtsInstallRefuseBusy{}
  TtsInstallRefuseUnsupported{}

# Local sherpa-onnx Kokoro TTS install refuses bundled offline installations (`provided`),
# concurrent running jobs (`busy`), and unsupported platforms (`not supported`).
def tts_install_gate(provided: Bool, busy: Bool, supported: Bool) -> TtsInstallOutcome:
  match provided busy supported:
    case True{} _ _:
      TtsInstallRefuseProvided{}
    case False{} True{} _:
      TtsInstallRefuseBusy{}
    case False{} False{} False{}:
      TtsInstallRefuseUnsupported{}
    case False{} False{} True{}:
      TtsInstallAllow{}

# Atomic publish for local TTS binary/model archive: requires download, exact byte count &
# pinned SHA-256 verification, clean extraction, binary probe, and non-cancellation.
def tts_install_may_publish(
  download_ok: Bool,
  sha256_ok: Bool,
  extract_ok: Bool,
  probe_ok: Bool,
  not_cancelled: Bool
) -> Bool:
  match download_ok sha256_ok extract_ok probe_ok not_cancelled:
    case True{} True{} True{} True{} True{}:
      True{}
    case _ _ _ _ _:
      False{}

# --- 5. Auto-read gate & audio capture mutual exclusion ---------------------

# Hands-free auto-read only enqueues a message when:
#   - auto-read is enabled (`auto_read`)
#   - the message is authored by an agent (`from_agent`)
#   - the turn is finished (`finished`), not `[PASS]`-only (`not_pass_only`), and has spoken text (`has_text`)
#   - neither voice input nor meeting recording is actively capturing audio (`capture_active == False`)
def tts_may_autoplay(
  auto_read: Bool,
  from_agent: Bool,
  finished: Bool,
  not_pass_only: Bool,
  has_text: Bool,
  capture_active: Bool
) -> Bool:
  match auto_read from_agent finished not_pass_only has_text capture_active:
    case True{} True{} True{} True{} True{} False{}:
      True{}
    case _ _ _ _ _ _:
      False{}

type PlaybackOnCapture is Data:
  PlaybackPause{}
  PlaybackNoop{}

# Starting voice input or meeting recording ALWAYS pauses active TTS playback to prevent acoustic echo.
def tts_playback_on_capture(tts_active: Bool, capture_starting: Bool) -> PlaybackOnCapture:
  match tts_active capture_starting:
    case True{} True{}:
      PlaybackPause{}
    case _ _:
      PlaybackNoop{}

# --- 6. Spoken oral briefing gate (Phase 3) ---------------------------------

type BriefingOutcome is Data:
  BriefingLlm{}
  BriefingDigestFallback{}
  BriefingEmpty{}

# Oral round briefing:
#   - returns `BriefingEmpty` when the round has no speakable content
#   - falls back to rule-based `BriefingDigestFallback` when no LLM model is configured OR secrets were not scrubbed
#   - calls an LLM model ONLY when content is non-empty, model is ready, and secret blocks are scrubbed
def tts_briefing_route(
  has_content: Bool,
  model_ready: Bool,
  secrets_scrubbed: Bool
) -> BriefingOutcome:
  match has_content model_ready secrets_scrubbed:
    case False{} _ _:
      BriefingEmpty{}
    case True{} True{} True{}:
      BriefingLlm{}
    case True{} _ _:
      BriefingDigestFallback{}

# --- 7. Local neural TTS warmup gate ----------------------------------------

# Background warmup of the local sherpa-onnx Kokoro model runs ONLY when:
#   - engine mode is `TtsLocal`
#   - local engine & chosen model are installed (`local_ready`)
#   - no install/uninstall is running (`installing == False`)
#   - either forced (`force == True`, e.g. right after install/model switch) OR not already warming and not recently warmed (`already_warming == False` and `warm_fresh == False`)
def tts_warmup_should_run(
  mode: TtsMode,
  local_ready: Bool,
  installing: Bool,
  already_warming: Bool,
  warm_fresh: Bool,
  force: Bool
) -> Bool:
  match mode local_ready installing already_warming warm_fresh force:
    case TtsLocal{} True{} False{} _ _ True{}:
      True{}
    case TtsLocal{} True{} False{} False{} False{} False{}:
      True{}
    case _ _ _ _ _ _:
      False{}

# --- 8. Local C API resident worker route gate ------------------------------

type LocalExecRoute is Data:
  LocalWorker{}
  LocalCli{}

# Uses the resident C API worker ONLY when running Harness Relay's pinned sherpa-onnx shared build
# (`relay_engine == True`, guaranteeing ABI compatibility), the C API shared library and Python
# runtime exist, and the worker has not been marked unhealthy; otherwise falls back to the CLI binary.
def tts_local_exec_route(
  relay_engine: Bool,
  has_lib: Bool,
  has_python: Bool,
  worker_healthy: Bool
) -> LocalExecRoute:
  match relay_engine has_lib has_python worker_healthy:
    case True{} True{} True{} True{}:
      LocalWorker{}
    case _ _ _ _:
      LocalCli{}

def is_local_cli(r: LocalExecRoute) -> Bool:
  match r:
    case LocalCli{}:
      True{}
    case LocalWorker{}:
      False{}

# --- 9. Local synthesis outcome classification ------------------------------

type LocalFailureKind is Data:
  LocalOk{}
  LocalCancelled{}
  LocalTimeout{}
  LocalFailed{}

# Classifies local TTS subprocess/worker exit outcomes: cancellation takes precedence, timeouts
# ALWAYS map to `LocalTimeout` (never misreported as generic stderr output like OOV warnings),
# and `LocalOk` requires clean exit AND a produced output file.
def tts_local_failure_kind(
  aborted: Bool,
  timed_out: Bool,
  exit_ok: Bool,
  has_output: Bool
) -> LocalFailureKind:
  match aborted timed_out exit_ok has_output:
    case True{} _ _ _:
      LocalCancelled{}
    case False{} True{} _ _:
      LocalTimeout{}
    case False{} False{} True{} True{}:
      LocalOk{}
    case False{} False{} _ _:
      LocalFailed{}

def is_local_failed(k: LocalFailureKind) -> Bool:
  match k:
    case LocalFailed{}:
      True{}
    case _:
      False{}

# --- 10. Platform & GPU differentiated local backend selection --------------

type LocalBackendPref is Data:
  BackendAuto{}
  BackendCpuPref{}
  BackendCudaPref{}
  BackendMlxPref{}

type LocalBackendId is Data:
  BackendCpu{}
  BackendCuda{}
  BackendMlx{}

def is_backend_cpu(b: LocalBackendId) -> Bool:
  match b:
    case BackendCpu{}:
      True{}
    case _:
      False{}

def is_backend_mlx(b: LocalBackendId) -> Bool:
  match b:
    case BackendMlx{}:
      True{}
    case _:
      False{}

def is_backend_cuda(b: LocalBackendId) -> Bool:
  match b:
    case BackendCuda{}:
      True{}
    case _:
      False{}

def tts_select_local_backend(
  pref: LocalBackendPref,
  is_apple_silicon: Bool,
  has_linux_cuda: Bool,
  mlx_installed: Bool,
  cuda_installed: Bool,
  cpu_installed: Bool,
  has_mlx_python: Bool
) -> LocalBackendId:
  match pref is_apple_silicon has_linux_cuda mlx_installed cuda_installed cpu_installed has_mlx_python:
    case BackendCpuPref{} _ _ _ _ _ _:
      BackendCpu{}
    case BackendMlxPref{} True{} _ True{} _ _ _:
      BackendMlx{}
    case BackendMlxPref{} True{} _ False{} _ _ True{}:
      BackendMlx{}
    case BackendMlxPref{} _ _ _ _ _ _:
      BackendCpu{}
    case BackendCudaPref{} _ True{} _ _ _ _:
      BackendCuda{}
    case BackendCudaPref{} _ False{} _ _ _ _:
      BackendCpu{}
    case BackendAuto{} True{} _ True{} _ _ _:
      BackendMlx{}
    case BackendAuto{} _ True{} _ True{} _ _:
      BackendCuda{}
    case BackendAuto{} _ _ _ _ True{} _:
      BackendCpu{}
    case BackendAuto{} _ True{} _ _ False{} _:
      BackendCuda{}
    case BackendAuto{} True{} False{} False{} _ False{} True{}:
      BackendMlx{}
    case BackendAuto{} _ _ _ _ _ _:
      BackendCpu{}

# --- 11. CUDA platform, wheel selection & unified-memory source --------------

type TtsPlatform is Data:
  PlatDarwinArm64{}
  PlatDarwinX64{}
  PlatLinuxX64{}
  PlatLinuxArm64{}
  PlatWinX64{}
  PlatWinArm64{}

type CudaVerBand is Data:
  CudaBelow12_1{}
  Cuda12_1{}
  Cuda12_4{}
  Cuda12_6{}
  Cuda12_8{}
  Cuda13Plus{}

type CudaWheelTag is Data:
  WheelNone{}
  WheelCu121{}
  WheelCu124{}
  WheelCu126{}
  WheelCu128{}
  WheelCu130{}

type CudaMemSource is Data:
  MemDiscreteVram{}
  MemUnifiedRam{}
  MemUnknown{}

# Mirrors `ttsCudaPlatformSupported`: Linux x64, Linux arm64 (DGX Spark / GB10 / Grace / Jetson),
# and Windows x64 support official PyTorch CUDA wheels; macOS and Windows arm64 never do.
def tts_cuda_platform_supported(plat: TtsPlatform) -> Bool:
  match plat:
    case PlatLinuxX64{}:
      True{}
    case PlatLinuxArm64{}:
      True{}
    case PlatWinX64{}:
      True{}
    case PlatDarwinArm64{}:
      False{}
    case PlatDarwinX64{}:
      False{}
    case PlatWinArm64{}:
      False{}

# Mirrors `ttsResolveCudaWheelTag`: selects the newest PyTorch CUDA wheel tag compatible with
# both driver CUDA version and target platform/arch. Linux arm64 has official CUDA wheels only
# from cu126 onward (cu121/cu124 have zero aarch64 CUDA wheels), and CUDA 13.0+ uses cu130.
def tts_cuda_wheel_tag(plat: TtsPlatform, ver: CudaVerBand) -> CudaWheelTag:
  match plat ver:
    case PlatLinuxX64{} Cuda13Plus{}:
      WheelCu130{}
    case PlatLinuxX64{} Cuda12_8{}:
      WheelCu128{}
    case PlatLinuxX64{} Cuda12_6{}:
      WheelCu126{}
    case PlatLinuxX64{} Cuda12_4{}:
      WheelCu124{}
    case PlatLinuxX64{} Cuda12_1{}:
      WheelCu121{}
    case PlatLinuxArm64{} Cuda13Plus{}:
      WheelCu130{}
    case PlatLinuxArm64{} Cuda12_8{}:
      WheelCu128{}
    case PlatLinuxArm64{} Cuda12_6{}:
      WheelCu126{}
    case PlatWinX64{} Cuda13Plus{}:
      WheelCu130{}
    case PlatWinX64{} Cuda12_8{}:
      WheelCu128{}
    case PlatWinX64{} Cuda12_6{}:
      WheelCu126{}
    case PlatWinX64{} Cuda12_4{}:
      WheelCu124{}
    case PlatWinX64{} Cuda12_1{}:
      WheelCu121{}
    case _ _:
      WheelNone{}

# Mirrors `ttsCudaMemorySource`: discrete VRAM reported by `nvidia-smi` always takes precedence;
# unified-memory Linux arm64 SoCs (e.g. GB10 / DGX Spark, Jetson) reporting `[N/A]` fall back to
# unified host memory; x64 discrete platforms never treat host RAM as GPU VRAM.
def tts_cuda_memory_source(plat: TtsPlatform, has_discrete_vram: Bool, unified_na: Bool) -> CudaMemSource:
  match plat has_discrete_vram unified_na:
    case _ True{} _:
      MemDiscreteVram{}
    case PlatLinuxArm64{} False{} True{}:
      MemUnifiedRam{}
    case _ False{} _:
      MemUnknown{}

def is_mem_unified_ram(s: CudaMemSource) -> Bool:
  match s:
    case MemUnifiedRam{}:
      True{}
    case _:
      False{}

def is_wheel_none(w: CudaWheelTag) -> Bool:
  match w:
    case WheelNone{}:
      True{}
    case _:
      False{}

def is_wheel_cu130(w: CudaWheelTag) -> Bool:
  match w:
    case WheelCu130{}:
      True{}
    case _:
      False{}

