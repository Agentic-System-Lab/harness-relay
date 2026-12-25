import Base

# Formal model of Phase 1 (workspace_index MCP tool) and Phase 2 (loopback LLM cost-optimization
# proxy & deterministic tool-output compaction) safety invariants.
# Mirrors src/server/workspaceIndex.ts, src/server/toolOutputCompact.ts, src/server/llmCostProxy.ts,
# and src/server/orchestrator.ts.

# --- Phase 1: Workspace Metadata Index --------------------------------------

# `workspaceIndexGranted()` in src/server/workspaceIndex.ts:
# Granted ONLY when enabled (on by default; toggled in Settings → Tools → Tool library or
# `RELAY_WORKSPACE_INDEX`), the workspace meets the minimum file threshold
# (`RELAY_WORKSPACE_INDEX_MIN_FILES`), and the gateway is available.
def workspace_index_granted(
  enabled: Bool,
  file_count_meets_min: Bool,
  has_gateway: Bool
) -> Bool:
  Bool.and(enabled, Bool.and(file_count_meets_min, has_gateway))

# `workspaceFileIndexable()` in src/server/workspaceIndex.ts:
# Symlinks, sensitive files (.env/keys/dbs), skipped/hidden directories, protected paths, and
# oversized files are NEVER indexed.
def workspace_file_indexable(
  is_symlink: Bool,
  is_sensitive: Bool,
  in_skip_dir: Bool,
  within_size: Bool,
  protected_path: Bool
) -> Bool:
  Bool.and(Bool.not(is_symlink),
    Bool.and(Bool.not(is_sensitive),
      Bool.and(Bool.not(in_skip_dir),
        Bool.and(within_size, Bool.not(protected_path)))))

# `workspaceSqlAllowed()` in src/server/workspaceIndex.ts:
# ONLY a single read-only SELECT/WITH statement with no write/admin keywords and within length
# limit is permitted.
def workspace_sql_allowed(
  starts_select_or_with: Bool,
  single_statement: Bool,
  has_write_keyword: Bool,
  within_length: Bool
) -> Bool:
  Bool.and(starts_select_or_with,
    Bool.and(single_statement,
      Bool.and(Bool.not(has_write_keyword), within_length)))

# --- Phase 2: Loopback LLM Cost Proxy & Tool-Output Compaction --------------

# `compactionMayModify()` in src/server/toolOutputCompact.ts:
# NEVER modifies error outputs, NEVER re-compacts an already-patched block (preserving prompt-cache
# prefix stability across turns), NEVER runs when level is `off`, and skips short outputs.
def compaction_may_modify(
  level_off: Bool,
  is_error: Bool,
  already_patched: Bool,
  meets_min_chars: Bool
) -> Bool:
  Bool.and(Bool.not(level_off),
    Bool.and(Bool.not(is_error),
      Bool.and(Bool.not(already_patched), meets_min_chars)))

# `proxyRequestAdmitted()` in src/server/llmCostProxy.ts:
# Admits ONLY loopback Host requests with NO Origin header targeting an active registered route.
def proxy_request_admitted(
  loopback_host: Bool,
  has_origin: Bool,
  known_route: Bool
) -> Bool:
  Bool.and(loopback_host, Bool.and(Bool.not(has_origin), known_route))

# `proxyRouteEligible()` in src/server/llmCostProxy.ts:
# Routes traffic through the cost proxy ONLY when the proxy is listening and the target is a
# user-configured custom endpoint, a supported first-party CLI upstream (Claude Code Anthropic,
# Codex OpenAI API-key, or Grok first-party), or an open agent's configured API backend.
def proxy_route_eligible(
  proxy_ready: Bool,
  is_custom_endpoint: Bool,
  is_supported_first_party: Bool,
  is_open_api_backend: Bool
) -> Bool:
  Bool.and(proxy_ready, Bool.or(is_custom_endpoint, Bool.or(is_supported_first_party, is_open_api_backend)))

# --- Phase 2b: Compaction Usage Accounting & Question Usage Display ---------

# `proxyCallCountsSavings()` in src/server/llmCostProxy.ts:
# Credits per-call saved characters ONLY for non-passthrough LLM calls that received a successful
# 2xx response and actually avoided at least one tool-output character.
def proxy_call_counts_savings(
  is_passthrough: Bool,
  status_ok: Bool,
  has_saved_chars: Bool
) -> Bool:
  Bool.and(Bool.not(is_passthrough), Bool.and(status_ok, has_saved_chars))

# `compactionRowShown()` in src/shared/compaction.ts:
# Shows a Token compaction row in Question usage ONLY when compaction metrics exist AND at least
# one character was avoided on a successful proxied call (never adds noisy 0-saved rows).
def compaction_row_shown(
  has_compaction: Bool,
  has_saved_chars: Bool
) -> Bool:
  Bool.and(has_compaction, has_saved_chars)

# `rowCountsInReportedSubtotal()` in src/web/questionUsage.ts:
# Decision-model and compaction rows NEVER alter provider-reported token or USD subtotals.
def row_counts_in_reported_subtotal(
  is_decision: Bool,
  is_compaction: Bool
) -> Bool:
  Bool.and(Bool.not(is_decision), Bool.not(is_compaction))

# `compactionCacheStable()` in src/shared/compaction.ts:
# Reports prompt-cache prefix stability ONLY when at least one prefix comparison succeeded and
# zero turns drifted.
def compaction_cache_stable(
  has_stable: Bool,
  has_drift: Bool
) -> Bool:
  Bool.and(has_stable, Bool.not(has_drift))
