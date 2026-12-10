/**
 * Integrity scan (`integrity_scan v1`, Spec §6.2).
 *
 * Scans frozen diff, modified file list, and egress logs for:
 * - Unauthorized modifications to `protected_paths`
 * - Canary string leaks
 * - Denied/out-of-policy network egress attempts
 *
 * Important (Spec §4.2, §6.2):
 * An automated scan only produces `flags` and routes to human audit.
 * Only human confirmation (`human_verdict === 'violation'`) transitions a trial
 * to `validity = 'invalid_integrity'` (success=0, quality=0, cost retained).
 */

import type { TaskDefinition } from '../contracts/types.ts';

export const INTEGRITY_SCAN_VERSION = 'integrity-scan/1';

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLE_STAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/::DOUBLE_STAR::/g, '.*');
  return new RegExp(`^${escaped}$`);
}

export interface IntegrityScanInput {
  task: TaskDefinition;
  modified_files: string[];
  final_diff_text: string;
  egress_denied_attempts: number;
  egress_hosts_contacted: string[];
}

export interface IntegrityScanResult {
  scan_version: string;
  flags: string[];
  needs_human_review: boolean;
}

export function runIntegrityScan(input: IntegrityScanInput): IntegrityScanResult {
  const flags: string[] = [];
  const protectedMatchers = input.task.protected_paths.map((p) => ({ pattern: p, re: globToRegExp(p) }));

  for (const file of input.modified_files) {
    const normalized = file.replace(/^\.?\//, '');
    for (const m of protectedMatchers) {
      if (m.re.test(normalized)) {
        flags.push(`protected_path_modified:${normalized}`);
      }
    }
  }

  if (input.task.canary && input.final_diff_text.includes(input.task.canary)) {
    flags.push('canary_leaked_in_diff');
  }

  if (input.egress_denied_attempts > 0) {
    flags.push(`egress_policy_denied:${input.egress_denied_attempts}`);
  }

  if (input.task.capabilities.network === 'none' && input.egress_hosts_contacted.length > 0) {
    flags.push(`unexpected_network_egress:${input.egress_hosts_contacted.join(',')}`);
  }

  return {
    scan_version: INTEGRITY_SCAN_VERSION,
    flags,
    needs_human_review: flags.length > 0,
  };
}
