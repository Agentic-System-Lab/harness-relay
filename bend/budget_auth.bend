import Base

# Formal model of Harness Relay hierarchical soft budget limits and proactive
# auth/sign-in expiry alerts.
# Mirrors src/shared/budget.ts and src/shared/authAlert.ts.

# --- 1. Hierarchical soft budget limits (Conversation -> Project -> Schedule) ---

type BudgetScope is Data:
  ScopeConversation{}
  ScopeProject{}
  ScopeSchedule{}

type BudgetDecision is Data:
  BudgetAllow{}
  BudgetStop{scope: BudgetScope}

def is_budget_allowed(d: BudgetDecision) -> Bool:
  match d:
    case BudgetAllow{}:
      True{}
    case BudgetStop{_}:
      False{}

# Whether a single scope has reached or exceeded its configured soft limit (`checkBudgetScope()`).
def scope_exceeded(has_limit: Bool, used: Nat, limit: Nat) -> Bool:
  match has_limit:
    case False{}:
      False{}
    case True{}:
      Bool.not(Nat.is_lt(used, limit))

# Multi-metric scope check including unmetered turns (`checkBudgetScope()` in src/shared/budget.ts):
# even if USD cost and tokens are both unreported/0 (e.g. custom endpoint / local Ollama adapter),
# reaching `maxUnmeteredTurns` (`unmetered_exceeded == True{}`) stops fail-closed.
def scope_exceeded_metrics(
  has_limit: Bool,
  cost_exceeded: Bool,
  tokens_exceeded: Bool,
  unmetered_exceeded: Bool
) -> Bool:
  match has_limit:
    case False{}:
      False{}
    case True{}:
      Bool.or(cost_exceeded, Bool.or(tokens_exceeded, unmetered_exceeded))

# Hierarchy check (`checkBudgetHierarchy()`): Conversation -> Project -> Schedule.
# Any exceeded configured scope stops further autonomous turns and hands back to the user.
def check_budget_hierarchy(conv_exceeded: Bool, proj_exceeded: Bool, sched_exceeded: Bool) -> BudgetDecision:
  match conv_exceeded proj_exceeded sched_exceeded:
    case True{} _ _:
      BudgetStop{ScopeConversation{}}
    case False{} True{} _:
      BudgetStop{ScopeProject{}}
    case False{} False{} True{}:
      BudgetStop{ScopeSchedule{}}
    case False{} False{} False{}:
      BudgetAllow{}

# Autonomous safety net check (`checkBudgetHierarchy(entries, { autonomous, fallbackScope, ... })`):
# Evaluates Conversation -> Project -> Schedule explicit caps, and when `autonomous == True{}`
# ALWAYS enforces the rolling-24h autonomous safety net (`fallback_exceeded`) IN ADDITION TO any
# explicit caps — a larger explicit cap NEVER displaces or bypasses the autonomous safety net.
def check_budget_with_fallback(
  conv_configured: Bool,
  conv_exceeded: Bool,
  proj_configured: Bool,
  proj_exceeded: Bool,
  sched_configured: Bool,
  sched_exceeded: Bool,
  autonomous: Bool,
  fallback_scope: BudgetScope,
  fallback_exceeded: Bool
) -> BudgetDecision:
  match conv_configured conv_exceeded:
    case True{} True{}:
      BudgetStop{ScopeConversation{}}
    case _ _:
      match proj_configured proj_exceeded:
        case True{} True{}:
          BudgetStop{ScopeProject{}}
        case _ _:
          match sched_configured sched_exceeded:
            case True{} True{}:
              BudgetStop{ScopeSchedule{}}
            case _ _:
              match autonomous fallback_exceeded:
                case True{} True{}:
                  BudgetStop{fallback_scope}
                case _ _:
                  BudgetAllow{}

# `newChat` schedule budget check: ALWAYS includes the source conversation's budget (never `includeConv: false`),
# along with project and schedule budgets.
def new_chat_budget_decision(source_conv_exceeded: Bool, proj_exceeded: Bool, sched_exceeded: Bool) -> BudgetDecision:
  check_budget_hierarchy(source_conv_exceeded, proj_exceeded, sched_exceeded)

# Saturating subtraction (`Math.max(0, limit - used)`): remaining USD never goes negative.
def remaining_usd(limit: Nat, used: Nat) -> Nat:
  match limit used:
    case 0n _:
      0n
    case 1n+l 0n:
      1n+l
    case 1n+l 1n+u:
      remaining_usd(l, u)

def nat_min(a: Nat, b: Nat) -> Nat:
  match a b:
    case 0n _:
      0n
    case 1n+_ 0n:
      0n
    case 1n+x 1n+y:
      1n+nat_min(x, y)

def nat_le(a: Nat, b: Nat) -> Bool:
  match a b:
    case 0n _:
      True{}
    case 1n+_ 0n:
      False{}
    case 1n+x 1n+y:
      nat_le(x, y)

# Effective per-attempt USD cap passed to Claude (`effectiveClaudeBudgetUsd()`):
# min(scope_remaining, max(0, agent_limit - in_turn_spent)).
def effective_turn_budget(scope_rem: Nat, agent_limit: Nat, in_turn_spent: Nat) -> Nat:
  nat_min(scope_rem, remaining_usd(agent_limit, in_turn_spent))

# --- 2. Proactive auth / sign-in expiry alerts & state ---

type AuthAlertAction is Data:
  AuthNone{}
  AuthAlert{}
  AuthSuppress{}

# Whether a turn failure should emit a proactive sign-in expiry alert (`authAlertDecision()`).
def auth_alert_action(
  is_auth: Bool,
  has_fallback: Bool,
  already_alerted: Bool,
  within_cooldown: Bool
) -> AuthAlertAction:
  match is_auth has_fallback already_alerted within_cooldown:
    case False{} _ _ _:
      AuthNone{}
    case True{} True{} _ _:
      AuthNone{}
    case True{} False{} True{} True{}:
      AuthSuppress{}
    case True{} False{} True{} False{}:
      AuthAlert{}
    case True{} False{} False{} _:
      AuthAlert{}

type AuthEvent is Data:
  AuthFailed{}
  TurnSucceeded{}
  SignedIn{}

# Runtime expired-auth flag after an event (`authStateAfterEvent()`).
def auth_state_after(was_expired: Bool, ev: AuthEvent) -> Bool:
  match ev:
    case AuthFailed{}:
      True{}
    case TurnSucceeded{}:
      False{}
    case SignedIn{}:
      False{}
