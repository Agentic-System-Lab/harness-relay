import Base

# Formal model of Harness Relay's role-guide resolution priority, composition (`extend` vs `replace`),
# private-endpoint hosted-family isolation, and permission precedence (`src/server/roleGuides.ts`).
#
# Invariants proved in LAWS.bend / PROOF.bend:
# 1. Resolution priority: a specific model guide (`extend` or `replace`) strictly wins over family,
#    API backend fallback, and CLI fallback.
# 2. Private-endpoint isolation: hosted-only model profiles (`muse`, `composer`) never bind on a user's
#    own endpoint (`on_endpoint = True`); unmatched names there fall back to generic `open`, never hosted.
# 3. Composition separation:
#    - `extend` always emits its parent family guide alongside the specific model delta.
#    - `replace` (standalone open-weight guide) never pulls in the generic `open` fallback on its own.
# 4. Permission precedence: in `read-only` mode, edit directives are suppressed across every family,
#    `extend`, and `replace` guide (Harness Relay's rules always beat every model/family guide).
# 5. Instruction precedence: RelayRules > SpecificModelGuide > FamilyGuide > NoGuide is strictly ordered.

type MatchKind is Data:
  MatchReplace{}       # Dedicated open-weight model guide (e.g. Qwen3-Coder, DeepSeek Reasoner, gpt-oss)
  MatchGenericOpen{}   # Generic open-weight model name (e.g. Llama, Gemma, Qwen general)
  MatchExtend{}        # Proprietary model-specific delta (e.g. Claude > Haiku, GPT > Codex)
  MatchFamily{}        # Proprietary family-only match (e.g. opusplan, Gemini 4, GPT-4o)
  MatchHostedExtend{}  # Hosted-only model-specific delta (Muse Wonder/Spark/Ember)
  MatchHostedFamily{}  # Hosted-only family match (Muse generic, Composer)
  MatchNone{}          # Name identifies no model family (e.g. Auto, default, custom fine-tune)

type ResolvedGuide is Data:
  ResReplace{}         # Standalone open-weight guide (replaces generic `open`)
  ResExtend{}          # Proprietary family + specific model delta (model delta overrides family on conflict)
  ResFamily{}          # Family guide alone (baseline or fallback)
  ResOpenFallback{}    # Generic `open` fallback (private endpoint or generic open-weight)
  ResNone{}            # No guide mark (Auto / unknown)

# Resolves a single model's guide given what its name matched, whether it runs on the user's private
# endpoint, and whether an API backend or CLI fallback family applies.
def resolve_guide(
  m: MatchKind,
  on_endpoint: Bool,
  has_api_family: Bool,
  has_cli_family: Bool
) -> ResolvedGuide:
  match m:
    case MatchReplace{}:
      ResReplace{}
    case MatchGenericOpen{}:
      ResOpenFallback{}
    case MatchExtend{}:
      ResExtend{}
    case MatchFamily{}:
      ResFamily{}
    case MatchHostedExtend{}:
      match on_endpoint:
        case True{}:
          ResOpenFallback{}
        case False{}:
          ResExtend{}
    case MatchHostedFamily{}:
      match on_endpoint:
        case True{}:
          ResOpenFallback{}
        case False{}:
          ResFamily{}
    case MatchNone{}:
      match on_endpoint:
        case True{}:
          ResOpenFallback{}
        case False{}:
          match has_api_family has_cli_family:
            case True{} _:
              ResFamily{}
            case False{} True{}:
              ResFamily{}
            case False{} False{}:
              ResNone{}

def is_specific_model_guide(r: ResolvedGuide) -> Bool:
  match r:
    case ResReplace{}:
      True{}
    case ResExtend{}:
      True{}
    case _:
      False{}

# Whether resolving to `r` emits the parent family guide (only `extend` and plain `family`).
def emits_parent_family(r: ResolvedGuide) -> Bool:
  match r:
    case ResExtend{}:
      True{}
    case ResFamily{}:
      True{}
    case _:
      False{}

# Whether resolving to `r` emits the generic `Open-weight` fallback line.
def emits_open_fallback(r: ResolvedGuide) -> Bool:
  match r:
    case ResOpenFallback{}:
      True{}
    case _:
      False{}

# Whether resolving to `r` emits a nested `Family > Model` override note (and thus needs the override rule).
def emits_model_delta(r: ResolvedGuide) -> Bool:
  match r:
    case ResExtend{}:
      True{}
    case _:
      False{}

# Whether resolving to `r` emits a standalone `replace` guide (independent of generic `Open-weight`).
def emits_standalone(r: ResolvedGuide) -> Bool:
  match r:
    case ResReplace{}:
      True{}
    case _:
      False{}

# Conversation permission as role guides see it: read-only vs editable (`edit` or `full`).
type GuidePerm is Data:
  PermReadOnly{}
  PermEdit{}
  PermFull{}

def guide_allows_edits(p: GuidePerm, r: ResolvedGuide) -> Bool:
  match p:
    case PermReadOnly{}:
      False{}
    case PermEdit{}:
      match r:
        case ResNone{}:
          False{}
        case _:
          True{}
    case PermFull{}:
      match r:
        case ResNone{}:
          False{}
        case _:
          True{}

# Instruction precedence rank (higher number wins):
#   3 = Harness Relay system rules (permission, secrets, first-line summary, relay handoffs)
#   2 = Specific model guide (`extend` delta or `replace` standalone)
#   1 = Model family guide
#   0 = No guide
type GuideLayer is Data:
  LayerRelayRules{}
  LayerModelGuide{}
  LayerFamilyGuide{}
  LayerNone{}

def layer_rank(l: GuideLayer) -> Nat:
  match l:
    case LayerRelayRules{}:
      3n
    case LayerModelGuide{}:
      2n
    case LayerFamilyGuide{}:
      1n
    case LayerNone{}:
      0n

# Effective winning layer when comparing two conflicting rules from `a` and `b`.
def winning_layer(a: GuideLayer, b: GuideLayer) -> GuideLayer:
  match a b:
    case LayerRelayRules{} _:
      LayerRelayRules{}
    case _ LayerRelayRules{}:
      LayerRelayRules{}
    case LayerModelGuide{} _:
      LayerModelGuide{}
    case _ LayerModelGuide{}:
      LayerModelGuide{}
    case LayerFamilyGuide{} _:
      LayerFamilyGuide{}
    case _ LayerFamilyGuide{}:
      LayerFamilyGuide{}
    case LayerNone{} LayerNone{}:
      LayerNone{}
