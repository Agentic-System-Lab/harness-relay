import Base

# Formal model of Harness Relay's local Ollama one-click install/uninstall and quick-connect pipeline.
# Mirrors `src/shared/ollama.ts` and `src/server/ollama.ts`.
#
# Invariants proved in LAWS.bend / PROOF.bend:
# 1. Single-flight preparation lock: only ONE model preparation (or install/uninstall op) may run at a time.
# 2. Memory sufficiency enforcement: insufficient memory refuses pre-flight, blocks warm-up, and blocks commit.
# 3. Warm-up confirmation: a model is never committed as connected without warm-up succeeding.
# 4. Cancellation safety: a cancelled preparation never runs warm-up and never commits.
# 5. Install integrity: one-click install requires explicit user click, idle state, supported platform, and
#    pinned SHA-256 verification + binary probe before publish.
# 6. Managed-only uninstall containment: uninstall refuses while busy, refuses system-installed Ollama,
#    and refuses any path outside Harness Relay's data folder.
# 7. Disconnect safety: disconnecting a model is refused while uninstalling or preparing that same model.

type OllamaOp is Data:
  OpIdle{}
  OpInstalling{}
  OpPreparing{}
  OpUninstalling{}

type PrepareGateOutcome is Data:
  PrepAllowed{}
  PrepRefusedBusy{}
  PrepRefusedNoRuntime{}
  PrepRefusedInvalidModel{}
  PrepRefusedModelLimit{}
  PrepRefusedInsufficientMemory{}

def ollama_prepare_gate(
  op: OllamaOp,
  runtime_ready: Bool,
  model_name_valid: Bool,
  at_model_limit: Bool,
  memory_sufficient: Bool
) -> PrepareGateOutcome:
  match op:
    case OpInstalling{}:
      PrepRefusedBusy{}
    case OpPreparing{}:
      PrepRefusedBusy{}
    case OpUninstalling{}:
      PrepRefusedBusy{}
    case OpIdle{}:
      match runtime_ready model_name_valid at_model_limit memory_sufficient:
        case False{} _ _ _:
          PrepRefusedNoRuntime{}
        case True{} False{} _ _:
          PrepRefusedInvalidModel{}
        case True{} True{} True{} _:
          PrepRefusedModelLimit{}
        case True{} True{} False{} False{}:
          PrepRefusedInsufficientMemory{}
        case True{} True{} False{} True{}:
          PrepAllowed{}

def is_prepare_allowed(o: PrepareGateOutcome) -> Bool:
  match o:
    case PrepAllowed{}:
      True{}
    case _:
      False{}

# Warm-up inference runs only when the model is locally present, post-pull exact memory check passed,
# and the preparation was not cancelled.
def ollama_may_warmup(
  present_locally: Bool,
  post_pull_memory_ok: Bool,
  not_cancelled: Bool
) -> Bool:
  match present_locally post_pull_memory_ok not_cancelled:
    case True{} True{} True{}:
      True{}
    case _ _ _:
      False{}

# Committing a model to ModelBackendStore requires local presence, post-pull memory sufficiency,
# successful warm-up inference, and no cancellation.
def ollama_may_commit_connect(
  present_locally: Bool,
  post_pull_memory_ok: Bool,
  warmup_succeeded: Bool,
  not_cancelled: Bool
) -> Bool:
  match present_locally post_pull_memory_ok warmup_succeeded not_cancelled:
    case True{} True{} True{} True{}:
      True{}
    case _ _ _ _:
      False{}

type InstallGateOutcome is Data:
  InstallAllowed{}
  InstallRefusedBusy{}
  InstallRefusedNotUser{}
  InstallRefusedUnsupported{}

def ollama_install_gate(
  op: OllamaOp,
  user_initiated: Bool,
  can_install: Bool
) -> InstallGateOutcome:
  match op user_initiated can_install:
    case _ False{} _:
      InstallRefusedNotUser{}
    case OpInstalling{} True{} _:
      InstallRefusedBusy{}
    case OpPreparing{} True{} _:
      InstallRefusedBusy{}
    case OpUninstalling{} True{} _:
      InstallRefusedBusy{}
    case OpIdle{} True{} False{}:
      InstallRefusedUnsupported{}
    case OpIdle{} True{} True{}:
      InstallAllowed{}

def is_install_allowed(o: InstallGateOutcome) -> Bool:
  match o:
    case InstallAllowed{}:
      True{}
    case _:
      False{}

# Publishing a downloaded Ollama archive requires pinned SHA-256 verification, a passing binary probe,
# and no cancellation.
def ollama_may_publish_install(
  sha256_verified: Bool,
  probe_succeeded: Bool,
  not_cancelled: Bool
) -> Bool:
  match sha256_verified probe_succeeded not_cancelled:
    case True{} True{} True{}:
      True{}
    case _ _ _:
      False{}

type UninstallGateOutcome is Data:
  UninstallAllowed{}
  UninstallRefusedBusy{}
  UninstallRefusedSystem{}
  UninstallRefusedOutsideData{}

def ollama_uninstall_gate(
  op: OllamaOp,
  managed_installed: Bool,
  inside_relay_data: Bool
) -> UninstallGateOutcome:
  match op:
    case OpInstalling{}:
      UninstallRefusedBusy{}
    case OpPreparing{}:
      UninstallRefusedBusy{}
    case OpUninstalling{}:
      UninstallRefusedBusy{}
    case OpIdle{}:
      match managed_installed inside_relay_data:
        case False{} _:
          UninstallRefusedSystem{}
        case True{} False{}:
          UninstallRefusedOutsideData{}
        case True{} True{}:
          UninstallAllowed{}

def is_uninstall_allowed(o: UninstallGateOutcome) -> Bool:
  match o:
    case UninstallAllowed{}:
      True{}
    case _:
      False{}

# Disconnecting a single connected Ollama model is refused while uninstalling or while preparing that
# exact model.
def ollama_disconnect_allowed(op: OllamaOp, is_same_model: Bool) -> Bool:
  match op is_same_model:
    case OpUninstalling{} _:
      False{}
    case OpPreparing{} True{}:
      False{}
    case _ _:
      True{}
