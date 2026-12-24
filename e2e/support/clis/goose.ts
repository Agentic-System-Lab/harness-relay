/**
 * Goose: an open agent, ACP (`goose acp`), in Harness Relay's own sandbox below full access
 * (docs/open-agents.md); on Windows it runs with full access only.
 */
import type { CliFacts } from './types';

export const goose: CliFacts = {
  provider: 'goose',
  bin: 'goose',
  name: 'Goose',
  label: 'Goose',
  implemented: true,
  version: 'v1.58.999',
  sandbox: 'relay',
  belowFullOn: ['darwin', 'linux'],
  // On macOS in Harness Relay's own sandbox as Seatbelt makes it (with trustd for HTTPS); on Windows
  // it keeps its own shell, not the POSIX wrapper.
  testedOn: ['linux', 'darwin', 'win32'],
  listTool: 'tree',
  // In read-only Harness Relay lets plain reading commands run without asking (`echo` among them), so the
  // fake asks to run `env echo e2e-approval`, which prints the same.
  approve: { permission: 'read-only', directive: 'e2e:approve', command: 'env echo e2e-approval' },
  // The reason (the user's note) reaches the model as a steer of the running turn.
  decline: 'passed',
  readOnlyWriteAsks: true,
  // In edit mode Harness Relay allows the write (it asks in approve mode), and the sandbox refuses it.
  outsideWrite: { asks: false, writtenOnceAllowed: false },
  otherCwdWriteAsks: false,
  mcpHttp: true,
  images: true,
  // An endpoint's provider offers only `off` in Goose, so Team settings offers no effort levels for
  // it (`OPEN_ENDPOINT_EFFORTS.goose`): the effort stays the default and the turn runs with `off`.
  // Goose names the model alone (GOOSE_MODEL), its provider apart (`relay-e2e`).
  pickModel: { model: 'e2e/e2e-model-mini', effort: '', logged: { model: 'e2e-model-mini', effort: 'off' } },
  defaultHome: { in: 'data', path: ['agent-homes', 'goose'] },
  accounts: 'none',
  // Its stdio MCP servers get the user's HOME back, and below full access caches in the run's temp folder (gooseMcpServers).
  mcpEnvAdded: ['HOME', 'npm_config_cache', 'XDG_CACHE_HOME', 'UV_CACHE_DIR', 'PIP_CACHE_DIR'],
};
