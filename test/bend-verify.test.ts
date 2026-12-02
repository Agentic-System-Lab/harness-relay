/*
 * Formal verification via Bend 2 (`LAWS.bend`, `PROOF.bend`, `bend/*.bend`):
 * 1. Verifies `bend PROOF.bend` reports `ALL PROOFS CHECK` (skipped cleanly when Bend is not installed, e.g. CI).
 * 2. Compiles every `bend/*.bend` module to `.mjs` and cross-validates the compiled Bend functions directly
 *    against the real Harness Relay TypeScript implementations.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkBendProofs, compileBendModules, findBendBinary } from '../scripts/bend-check';
import { approvalsOf, levelSettings, permissionLevel, type ChatMessage, type Permission, type PermissionLevel } from '../src/shared/types';
import { neverReviewed, nothingToReview, userMessages } from '../src/server/approvalReview';
import { checkReorganize } from '../src/server/grouping';
import { jobWakesInARow } from '../src/server/jobs';
import { notesKept } from '../src/server/store';
import { wakesInARow } from '../src/server/taskGroups';

const bendBin = findBendBinary();

describe.skipIf(!bendBin)('Bend 2 formal laws, proofs, and JS model cross-checks', () => {
  it('checks all formal laws in LAWS.bend / PROOF.bend with ALL PROOFS CHECK', () => {
    const out = checkBendProofs(bendBin!);
    expect(out).toContain('ALL PROOFS CHECK');
  });

  it('compiles all bend/*.bend modules to ES modules and matches real TypeScript implementations', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'relay-bend-test-'));
    try {
      const files = compileBendModules(bendBin!, outDir);
      expect(files.length).toBe(7);

      const load = async (name: string) =>
        (await import(pathToFileURL(join(outDir, `${name}.mjs`)).href)).default as Record<string, (...args: unknown[]) => unknown>;

      const permMod = await load('permissions');
      const projMod = await load('projects');
      const autoMod = await load('automations');

      // 1. Cross-check permissions: levelSettings / permissionLevel / approvalsOf
      const levelPairs: [PermissionLevel, { $: string }][] = [
        ['read-only', { $: 'LevelReadOnly' }],
        ['edit', { $: 'LevelEdit' }],
        ['auto', { $: 'LevelAuto' }],
        ['full', { $: 'LevelFull' }],
      ];
      const toPermTag = (p: Permission) => ({ $: p === 'read-only' ? 'ReadOnly' : p === 'edit' ? 'Edit' : 'Full' });
      const toApprTag = (a: 'ask' | 'deny' | 'auto' | undefined) => ({
        $: a === 'deny' ? 'Deny' : a === 'auto' ? 'Auto' : 'Ask',
      });

      for (const [tsLvl, bendLvl] of levelPairs) {
        const tsSet = levelSettings(tsLvl, {});
        const bendSet = permMod.level_settings!(bendLvl) as { $: string; perm: { $: string }; approvals: { $: string } };
        expect(bendSet.perm.$).toBe(toPermTag(tsSet.permission).$);
        expect(bendSet.approvals.$).toBe(toApprTag(approvalsOf(tsSet.approvals, tsSet.permission).approvals).$);
        expect((permMod.permission_level!(bendSet) as { $: string }).$).toBe(bendLvl.$);
        expect(permissionLevel({ permission: tsSet.permission, approvals: tsSet.approvals })).toBe(tsLvl);
      }

      for (const p of ['read-only', 'edit', 'full'] as Permission[]) {
        for (const a of ['ask', 'deny', 'auto'] as const) {
          const tsRes = approvalsOf(a, p).approvals;
          const bendRes = permMod.approvals_of!(toPermTag(p), toApprTag(a)) as { $: string };
          expect(bendRes.$).toBe(toApprTag(tsRes).$);
        }
      }

      // 2. Cross-check Approve-for-me guards: publish / grant / opaque / userMessages
      expect(neverReviewed({ kind: 'command', command: 'git push origin main' })).toBe('publish');
      expect(
        permMod.is_auto_approved!(
          permMod.approval_review_gate!({
            $: 'ApprovalReq',
            is_publish: true,
            is_grant: false,
            is_opaque: false,
            is_unattended: false,
            reviewer_approved: true,
          }),
        ),
      ).toBe(false);

      expect(neverReviewed({ kind: 'other', tool: 'perm', grant: true })).toBe('grant');
      expect(
        permMod.is_auto_approved!(
          permMod.approval_review_gate!({
            $: 'ApprovalReq',
            is_publish: false,
            is_grant: true,
            is_opaque: false,
            is_unattended: false,
            reviewer_approved: true,
          }),
        ),
      ).toBe(false);

      expect(nothingToReview({ kind: 'other', tool: 'x', noRule: true })).toBe(true);
      expect(
        permMod.is_auto_approved!(
          permMod.approval_review_gate!({
            $: 'ApprovalReq',
            is_publish: false,
            is_grant: false,
            is_opaque: true,
            is_unattended: false,
            reviewer_approved: true,
          }),
        ),
      ).toBe(false);

      const mkUser = (extra: Partial<ChatMessage> = {}): ChatMessage => ({
        id: 'm',
        author: { kind: 'user' },
        createdAt: 1,
        parts: [{ type: 'text', text: 'hello' }],
        status: 'done',
        ...extra,
      });
      expect(userMessages([mkUser({ suggested: true })])).toEqual([]);
      expect(permMod.is_user_message_for_approval!({ $: 'OriginSuggested' })).toBe(false);
      expect(userMessages([mkUser({ taskWake: { attempt: 1, of: 3 } })])).toEqual([]);
      expect(permMod.is_user_message_for_approval!({ $: 'OriginAgentTaskWake' })).toBe(false);
      expect(userMessages([mkUser({ eventSource: 'job' })])).toEqual([]);
      expect(permMod.is_user_message_for_approval!({ $: 'OriginJobWake' })).toBe(false);

      // 3. Cross-check projects: notesKept, checkReorganize rename refusal, wake counters
      expect(notesKept({ notes: 'user note', notesBy: 'user' }, 'agent')).toBe(true);
      expect((projMod.write_owned_field!({ $: 'OwnerUser' }, { $: 'ActorAgent' }) as { $: string }).$).toBe('KeptUser');
      expect(notesKept({ notes: 'agent note', notesBy: 'agent' }, 'agent')).toBe(false);
      expect((projMod.write_owned_field!({ $: 'OwnerAgent' }, { $: 'ActorAgent' }) as { $: string }).$).toBe('Written');

      expect(projMod.can_reorganize_rename!({ $: 'ProjectGroup' })).toBe(false);
      expect(() =>
        checkReorganize(
          { rename: [{ id: 'g1', name: 'Renamed' }] },
          [{ id: 'g1', name: 'Proj', task: { goal: 'Ship', since: 1 } }],
          () => true,
          () => 'new',
        ),
      ).toThrow();

      // 4. Cross-check wake counters (projects.bend wakes_in_a_row & automations.bend job_wakes_in_a_row)
      const alternatingTs: ChatMessage[] = [
        mkUser({ taskWake: { attempt: 1, of: 3 } }),
        mkUser({ eventSource: 'job' }),
        mkUser({ taskWake: { attempt: 2, of: 3 } }),
        mkUser({ autoFix: { attempt: 1, of: 3 } }),
        mkUser({ eventSource: 'job' }),
      ];
      // Newest-first Bend list matching the tail-to-head scan:
      const list = (items: { $: string }[]): unknown =>
        items.reduceRight<unknown>((tail, head) => ({ $: 'Con', head, tail }), { $: 'Nil' });
      const alternatingBend = list([
        { $: 'MsgJobWake' },
        { $: 'MsgAutoFix' },
        { $: 'MsgAgentTaskWake' },
        { $: 'MsgJobWake' },
        { $: 'MsgAgentTaskWake' },
      ]);
      expect(wakesInARow(alternatingTs)).toBe(2);
      expect(projMod.wakes_in_a_row!(alternatingBend)).toBe(2);
      expect(jobWakesInARow(alternatingTs)).toBe(2);
      expect(autoMod.job_wakes_in_a_row!(alternatingBend)).toBe(2);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
