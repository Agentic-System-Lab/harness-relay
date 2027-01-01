import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/server/db';
import { DREAM_OUTPUT_SCHEMA, parseDreamReply } from '../src/server/experience';
import { applyLeadPromptOverlay, LEAD_PROMPT_OVERLAYS, resolveLeadPromptOverlays } from '../src/server/leadProfile';
import { parseTidyReply, TIDY_SCHEMA } from '../src/server/memory';
import { decideRevision, type PlannerContext, type TeamDraft } from '../src/server/planner';
import { SettingsStore } from '../src/server/settings';

function assertStrictJsonSchema(node: unknown, path = '$'): void {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return;
  const obj = node as Record<string, unknown>;
  if (obj.type === 'object' && obj.properties && typeof obj.properties === 'object') {
    expect(obj.additionalProperties, `${path}.additionalProperties must be false`).toBe(false);
    const keys = Object.keys(obj.properties as Record<string, unknown>).sort();
    const req = Array.isArray(obj.required) ? [...obj.required].map(String).sort() : [];
    expect(req, `${path}.required must list every property`).toEqual(keys);
    for (const [k, v] of Object.entries(obj.properties as Record<string, unknown>)) {
      assertStrictJsonSchema(v, `${path}.${k}`);
    }
  }
  if (obj.items) assertStrictJsonSchema(obj.items, `${path}[]`);
  if (Array.isArray(obj.anyOf)) {
    obj.anyOf.forEach((branch, i) => assertStrictJsonSchema(branch, `${path}.anyOf[${i}]`));
  }
}

describe('leadProfile provider/model prompt overlays & delegation parity', () => {
  it('returns canonical base prompt unchanged when no overlay rule matches', () => {
    const base = 'Base canonical briefing.';
    expect(applyLeadPromptOverlay(base, 'approve', { provider: 'antigravity', model: 'gemini-4-neon' })).toBe(base);
    expect(applyLeadPromptOverlay(base, 'name', { provider: 'claude', model: 'opus' })).toBe(base);
    expect(applyLeadPromptOverlay(undefined, 'approve', { provider: 'claude' })).toBeUndefined();
  });

  it('applies targeted provider and model-family overlays without duplicating base text', () => {
    const base = 'Base briefing.';
    const claudeApprove = applyLeadPromptOverlay(base, 'approve', { provider: 'claude', model: 'opus' });
    expect(claudeApprove.startsWith(`${base}\n\n`)).toBe(true);
    expect(claudeApprove).toContain('XML-like closing tags');

    // Model-pattern rule: claude sonnet gets design overlay, claude opus does not.
    const sonnetRules = resolveLeadPromptOverlays('design', { provider: 'claude', model: 'sonnet' });
    const opusRules = resolveLeadPromptOverlays('design', { provider: 'claude', model: 'opus' });
    expect(sonnetRules.map((r) => r.id)).toContain('claude-sonnet-design-precision');
    expect(opusRules.map((r) => r.id)).not.toContain('claude-sonnet-design-precision');

    // Grok review receives both JSON-on-injection and preview_verify overlays.
    const grokReviewIds = resolveLeadPromptOverlays('review', { provider: 'grok', model: 'grok-4.7' }).map((r) => r.id);
    expect(grokReviewIds).toEqual(['grok-json-on-injection', 'grok-review-preview-verify']);

    // Codex and Antigravity tidy receive no-op restraint overlay.
    expect(resolveLeadPromptOverlays('tidy', { provider: 'codex', model: 'gpt-6.3-astra' }).map((r) => r.id)).toEqual([
      'tidy-noop-restraint',
    ]);
    expect(resolveLeadPromptOverlays('tidy', { provider: 'antigravity', model: 'gemini-4-carbon' }).map((r) => r.id)).toEqual([
      'tidy-noop-restraint',
    ]);

    // Every overlay rule stays concise (< 320 chars) and has a unique ID.
    const ids = new Set<string>();
    for (const rule of LEAD_PROMPT_OVERLAYS) {
      expect(ids.has(rule.id)).toBe(false);
      ids.add(rule.id);
      expect(rule.note.length).toBeLessThan(320);
    }
  });

  it('automatically follows per-kind leadByKind delegation via settings.leadFor(kind)', () => {
    const db = openDatabase(':memory:');
    try {
      const settings = new SettingsStore(db);
      settings.setLead({ provider: 'antigravity', model: 'gemini-4-neon' });
      settings.setLeadByKind({
        approve: { provider: 'claude', model: 'opus' },
        tidy: { provider: 'codex', model: 'gpt-6.3-astra' },
        review: { provider: 'grok', model: 'grok-4.7' },
        design: { provider: 'claude', model: 'sonnet' },
      });

      // Delegated kinds receive their delegated provider/model overlays automatically.
      expect(resolveLeadPromptOverlays('approve', settings.leadFor('approve')).map((r) => r.id)).toEqual(['claude-approve-xml-literal']);
      expect(resolveLeadPromptOverlays('tidy', settings.leadFor('tidy')).map((r) => r.id)).toEqual(['tidy-noop-restraint']);
      expect(resolveLeadPromptOverlays('review', settings.leadFor('review')).map((r) => r.id)).toEqual([
        'grok-json-on-injection',
        'grok-review-preview-verify',
      ]);
      expect(resolveLeadPromptOverlays('design', settings.leadFor('design')).map((r) => r.id)).toEqual(['claude-sonnet-design-precision']);

      // Unset kind inherits global antigravity lead (no Claude/Grok overlay leaked).
      expect(resolveLeadPromptOverlays('data-draft', settings.leadFor('data-draft'))).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('enforces OpenAI/Codex strict JSON Schema on TIDY_SCHEMA and DREAM_OUTPUT_SCHEMA and accepts structured replies', () => {
    assertStrictJsonSchema(TIDY_SCHEMA, 'TIDY_SCHEMA');
    assertStrictJsonSchema(DREAM_OUTPUT_SCHEMA, 'DREAM_OUTPUT_SCHEMA');

    expect(parseTidyReply('', { changes: [], summary: 'No changes needed.' })).toEqual({
      changes: [],
      summary: 'No changes needed.',
    });
    expect(parseDreamReply('', { actions: [], summary: 'No recurring habits yet.' })).toEqual({
      actions: [],
      summary: 'No recurring habits yet.',
    });

    // Strict JSON Schema payloads include explicit `null` for unused optional fields — verify both text and structured paths.
    const strictTidy = {
      summary: null,
      changes: [
        { op: 'update', id: 'm_1', ids: null, text: 'Use port 8787', basis: 'checked', reason: null },
        { op: 'remove', id: 'm_2', ids: null, text: null, basis: null, reason: 'Superseded' },
      ],
    };
    expect(parseTidyReply(JSON.stringify(strictTidy))).toEqual({
      changes: [
        { op: 'update', id: 'm_1', text: 'Use port 8787', basis: 'checked' },
        { op: 'remove', id: 'm_2', reason: 'Superseded' },
      ],
    });
    expect(parseTidyReply('', strictTidy)).toEqual(parseTidyReply(JSON.stringify(strictTidy)));

    const strictDream = {
      summary: null,
      actions: [
        {
          op: 'observe',
          id: null,
          patternId: null,
          slug: null,
          name: null,
          title: 'Run typecheck before commit',
          description: null,
          whenToUse: null,
          doNotUseWhen: null,
          body: null,
          scope: 'global',
          cwd: null,
          summary: 'Recurring pre-commit habit',
          reason: null,
          sourceKeys: ['chat:c1'],
          memoryIds: null,
        },
      ],
    };
    expect(parseDreamReply(JSON.stringify(strictDream))).toEqual({
      actions: [
        {
          op: 'observe',
          title: 'Run typecheck before commit',
          scope: 'global',
          summary: 'Recurring pre-commit habit',
          sourceKeys: ['chat:c1'],
        },
      ],
    });
    expect(parseDreamReply('', strictDream)).toEqual(parseDreamReply(JSON.stringify(strictDream)));
  });

  it('switches overlays cleanly when falling back from primary candidate to fallback candidate', () => {
    const base = 'Base tidy briefing.';
    const candidates = [
      { provider: 'claude' as const, model: 'opus' },
      { provider: 'codex' as const, model: 'gpt-6.3-astra' },
    ];
    const primaryPrompt = applyLeadPromptOverlay(base, 'tidy', candidates[0]!);
    const fallbackPrompt = applyLeadPromptOverlay(base, 'tidy', candidates[1]!);
    expect(primaryPrompt).toBe(base); // Claude has no tidy overlay
    expect(fallbackPrompt).toContain('no-op'); // Codex fallback receives tidy-noop-restraint
    expect(fallbackPrompt).not.toBe(primaryPrompt);
  });

  it('preserves staying member provider in decideRevision() when omitted by a non-schema model, without weakening validation', () => {
    const ctx: PlannerContext = {
      available: ['claude', 'codex'],
      catalog: [
        { provider: 'claude', models: [{ id: 'opus', label: 'Opus' }], efforts: ['low', 'medium', 'high'], source: 'cli' },
        { provider: 'codex', models: [{ id: 'gpt-6.3-astra', label: 'Astra' }], efforts: ['low', 'medium', 'high'], source: 'cli' },
      ],
      presets: [],
    };
    const current: TeamDraft = {
      settings: { mode: 'relay', rounds: 2, maxHops: 8 },
      agents: [{ id: 'a1', name: 'AuthDev', provider: 'claude', role: 'Implements OAuth fixes', model: 'opus', effort: 'high' }],
    };
    const revised = decideRevision(
      {
        mode: 'relay',
        rounds: 2,
        maxHops: 8,
        agents: [
          { name: 'AuthDev', provider: '   ' }, // omitted / whitespace-only provider on unchanged staying member
          { name: 'SecAuditor', provider: 'codex', role: 'Read-only security audit', permission: 'read-only' },
        ],
      },
      current,
      ctx,
      { provider: 'claude' },
      'edit',
    );
    const authDev = revised.agents.find((a) => a.name === 'AuthDev');
    expect(authDev?.provider).toBe('claude');
    expect(authDev?.model).toBe('opus');
    expect(authDev?.effort).toBe('high');
    expect(revised.agents.find((a) => a.name === 'SecAuditor')?.permission).toBe('read-only');

    // A brand-new member omitting `provider` must still fail validation.
    expect(() =>
      decideRevision(
        {
          mode: 'relay',
          rounds: 2,
          maxHops: 8,
          agents: [{ name: 'AuthDev' }, { name: 'MysteryMember', role: 'Does things' }],
        },
        current,
        ctx,
        { provider: 'claude' },
        'edit',
      ),
    ).toThrow();

    // A new member targeting a paused provider is still remapped away from the paused provider by fitAgents.
    const pausedCtx: PlannerContext = { ...ctx, available: ['claude'], paused: ['codex'] };
    const remapped = decideRevision(
      {
        mode: 'relay',
        rounds: 2,
        maxHops: 8,
        agents: [{ name: 'AuthDev' }, { name: 'SecAuditor', provider: 'codex', role: 'Read-only security audit', permission: 'read-only' }],
      },
      current,
      pausedCtx,
      { provider: 'claude' },
      'edit',
    );
    expect(remapped.agents.every((a) => a.provider !== 'codex')).toBe(true);
  });
});
