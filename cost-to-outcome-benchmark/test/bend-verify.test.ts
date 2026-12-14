import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkBenchmarkBendProofs, compileBenchmarkBendModules, findBendBinary } from '../scripts/bend-check.ts';
import { Rational } from '../src/contracts/decimal.ts';
import type {
  AccountClass,
  CostPolicy,
  CostStatus,
  DriftStatus,
  ExecutionRecord,
  L0Cell,
  L0Cost,
  Metric,
  RateCard,
  RoutingFlag,
  TaskSet,
  Track,
} from '../src/contracts/types.ts';
import { computeExecutionCostRecord } from '../src/cost/costEngine.ts';
import { createSyntheticExplorerRelease } from '../src/fixtures/syntheticRelease.ts';
import { projectL0Cost, validateReleaseInvariants } from '../src/release/releaseBuilder.ts';
import { determineHumanRequired, evaluateApprovalPolicy } from '../src/runner/approvalPolicy.ts';
import {
  classifyExecutionError,
  type InfraObservation,
  type StatusPageIncident,
  type WindowTrialSample,
} from '../src/runner/infraClassifier.ts';
import { evaluatePostSendCrosscheck, verifyPreSendStart } from '../src/runner/startCheck.ts';
import { computeCellPos, computeCellTrust, mapL0Flags } from '../src/routing/profileCompiler.ts';
import { strictlyDominates } from '../src/stats/frontier.ts';
import { extractRelayMessageTelemetry, type RelayMessageMeta } from '../src/suite/telemetryVerify.ts';

const bendBin = findBendBinary();
const tagOf = (v: unknown) => (v as { $?: string })?.$;

describe('Cost-to-Outcome Benchmark Bend 2 formal verification', () => {
  it.runIf(!!process.env.BEND_REQUIRED)('finds bend binary when BEND_REQUIRED is set', () => {
    expect(bendBin).toBeTruthy();
  });

  describe.skipIf(!bendBin)('Bend 2 proofs & exhaustive TS model cross-checks', () => {
    let outDir: string;
    beforeAll(() => {
      outDir = mkdtempSync(join(tmpdir(), 'c2o-bend-test-'));
      compileBenchmarkBendModules(bendBin!, outDir);
    }, 60_000);
    afterAll(() => {
      if (outDir) rmSync(outDir, { recursive: true, force: true });
    });

    const load = async (name: string) =>
      (await import(pathToFileURL(join(outDir, `${name}.mjs`)).href)).default as Record<string, (...args: unknown[]) => unknown>;

    it('mechanically verifies all laws in bend/LAWS.bend & bend/PROOF.bend (--verdict)', () => {
      const out = checkBenchmarkBendProofs(bendBin!, true);
      expect(out).toContain('ALL PROOFS CHECK');
    }, 60_000);

    it('exhaustively cross-checks approval_policy v1 & human_required against execution_policy.bend', async () => {
      const exec = await load('execution_policy');
      const bools = [false, true] as const;

      for (const hasIdAndStatus of bools) {
        for (const preReview of bools) {
          for (const pending of bools) {
            for (const preAuto of bools) {
              for (const creationVerified of bools) {
                const got = determineHumanRequired({
                  event_id: hasIdAndStatus ? 'ev-1' : '',
                  kind: 'edit',
                  target: 'a.ts',
                  outside_sandbox: false,
                  outside_network_policy: false,
                  pre_status: hasIdAndStatus ? (pending ? 'pending' : 'auto') : '',
                  pre_auto: preAuto,
                  pre_review: preReview,
                  workspace_root: '/ws',
                  creation_event_verified: creationVerified,
                });
                const bend = exec.determine_human_required!(hasIdAndStatus, preReview, pending, preAuto, creationVerified) as {
                  $: string;
                  val?: boolean;
                };
                const expected = bend.$ === 'OptNone' ? null : bend.val;
                expect(got).toBe(expected);
              }
            }
          }
        }
      }

      const kindCases: Array<[string, string, string[]]> = [
        ['edit', 'KindEdit', ['edit']],
        ['shell', 'KindShell', ['shell']],
        ['mcp', 'KindCapability', ['mcp']],
        ['unknown_op', 'KindUnclassified', ['edit', 'shell', 'mcp']],
      ];
      for (const outsideSandbox of bools) {
        for (const outsideNetwork of bools) {
          for (const [kind, kindTag, caps] of kindCases) {
            for (const declaredCap of bools) {
              for (const insideWorkspace of bools) {
                const res = evaluateApprovalPolicy({
                  event_id: 'ev-2',
                  kind,
                  target: insideWorkspace ? 'src/file.ts' : '../outside.ts',
                  outside_sandbox: outsideSandbox,
                  outside_network_policy: outsideNetwork,
                  pre_status: 'pending',
                  pre_auto: false,
                  pre_review: false,
                  declared_capabilities: declaredCap ? caps : [],
                  workspace_root: '/ws',
                });
                // api_body NEVER contains `always`
                expect(Object.keys(res.api_body)).toEqual(['allow']);
                const bendOut = exec.evaluate_approval_policy!(
                  outsideSandbox,
                  outsideNetwork,
                  { $: kindTag },
                  declaredCap,
                  insideWorkspace,
                ) as { $: string; unclassified?: boolean };
                expect(res.api_body.allow).toBe(bendOut.$ === 'ApprovalApprove');
                expect(Boolean(res.snapshot.unclassified)).toBe(bendOut.$ === 'ApprovalDeny' && bendOut.unclassified === true);
              }
            }
          }
        }
      }
    });

    it('exhaustively cross-checks Ruling 1 pre-send & post-send start checks against execution_policy.bend', async () => {
      const exec = await load('execution_policy');
      const bools = [false, true] as const;

      for (const sharedMode of bools) {
        for (const wsEvidence of bools) {
          for (const pathReused of bools) {
            for (const headMatches of bools) {
              for (const statusClean of bools) {
                for (const treeMatches of bools) {
                  for (const parentMatches of bools) {
                    const res = verifyPreSendStart({
                      workspace_path: '/tmp/ws',
                      previously_used_paths: new Set(pathReused ? ['/tmp/ws'] : []),
                      head_commit: wsEvidence ? (headMatches ? 'snap1' : 'other') : null,
                      expected_snapshot_commit: 'snap1',
                      git_status_porcelain: wsEvidence ? (statusClean ? '' : ' M a.ts') : null,
                      expected_base_tree: 'tree1',
                      start_snapshot: wsEvidence
                        ? {
                            commit: 'snap1',
                            tree: treeMatches ? 'tree1' : 'tree2',
                            parent: parentMatches ? 'snap1' : 'other',
                            source: 'runner_presend',
                            taken_at: '2026-12-14T00:00:00Z',
                          }
                        : null,
                      cli_session_id_passed: false,
                      agent_sessions_count: 0,
                      open_agent_state_fresh: true,
                      home_whitelist_clean: true,
                      worktree_mode: sharedMode ? 'shared' : 'isolated',
                    });
                    const bendWs = exec.classify_workspace_start!(
                      wsEvidence,
                      pathReused,
                      headMatches,
                      statusClean,
                      treeMatches,
                      parentMatches,
                    );
                    const bendSess = exec.classify_session_start!(true, false, true, true, true);
                    const bendDispatch = exec.pre_send_can_dispatch!(sharedMode, bendWs, bendSess);
                    expect(res.passed).toBe(bendDispatch);
                    const wsMap: Record<string, string> = {
                      WsFreshSnapshot: 'fresh_snapshot',
                      WsReusedWorktree: 'reused_worktree',
                      WsUnknown: 'unknown',
                    };
                    expect(res.workspace_start).toBe(wsMap[tagOf(bendWs)!]);
                  }
                }
              }
            }
          }
        }
      }

      // Exhaustive 32-case cross-check of `classify_session_start` against `verifyPreSendStart`
      const sessMap: Record<string, string> = {
        SessNew: 'new',
        SessResumed: 'resumed',
        SessUnknown: 'unknown',
      };
      for (const hasSessionEv of bools) {
        for (const passedCli of bools) {
          for (const zeroSessions of bools) {
            for (const openFresh of bools) {
              for (const homeClean of bools) {
                const res = verifyPreSendStart({
                  workspace_path: '/tmp/ws-sess-check',
                  previously_used_paths: new Set(),
                  head_commit: 'snap1',
                  expected_snapshot_commit: 'snap1',
                  git_status_porcelain: '',
                  expected_base_tree: 'tree1',
                  start_snapshot: {
                    commit: 'snap1',
                    tree: 'tree1',
                    parent: 'snap1',
                    source: 'runner_presend',
                    taken_at: '2026-12-14T00:00:00Z',
                  },
                  cli_session_id_passed: passedCli,
                  agent_sessions_count: hasSessionEv ? (zeroSessions ? 0 : 2) : null,
                  open_agent_state_fresh: hasSessionEv ? openFresh : null,
                  home_whitelist_clean: hasSessionEv ? homeClean : null,
                  worktree_mode: 'shared',
                });
                const bendSess = exec.classify_session_start!(hasSessionEv, passedCli, zeroSessions, openFresh, homeClean);
                expect(res.session_start).toBe(sessMap[tagOf(bendSess)!]);
                expect(res.passed).toBe(exec.pre_send_can_dispatch!(true, { $: 'WsFreshSnapshot' }, bendSess));
              }
            }
          }
        }
      }

      for (const hasChanges of bools) {
        for (const firstMatches of bools) {
          for (const hasTwo of bools) {
            for (const chainOk of bools) {
              if (!hasChanges && hasTwo) continue;
              const changes = !hasChanges
                ? []
                : hasTwo
                  ? [
                      {
                        message_id: 'm1',
                        created_at: '2026-12-14T00:00:01Z',
                        base_commit: 'snap1',
                        base_tree: firstMatches ? 'tree1' : 'bad_tree',
                        base_parent: 'snap1',
                        head_commit: 'c2',
                        head_tree: 'tree2',
                      },
                      {
                        message_id: 'm2',
                        created_at: '2026-12-14T00:00:02Z',
                        base_commit: 'c2',
                        base_tree: chainOk ? 'tree2' : 'broken_tree',
                        base_parent: 'c2',
                        head_commit: 'c3',
                        head_tree: 'tree3',
                      },
                    ]
                  : [
                      {
                        message_id: 'm1',
                        created_at: '2026-12-14T00:00:01Z',
                        base_commit: 'snap1',
                        base_tree: firstMatches ? 'tree1' : 'bad_tree',
                        base_parent: 'snap1',
                        head_commit: 'c2',
                        head_tree: 'tree2',
                      },
                    ];
              const res = evaluatePostSendCrosscheck({
                start_snapshot: {
                  commit: 'snap1',
                  tree: 'tree1',
                  parent: 'snap1',
                  source: 'runner_presend',
                  taken_at: '2026-12-14T00:00:00Z',
                },
                expected_snapshot_commit: 'snap1',
                message_changes: changes,
              });
              const bendBase = exec.post_send_base_check!(hasChanges, firstMatches);
              const bendChain = exec.post_send_chain_check!(hasTwo, chainOk);
              const bendAudit = exec.post_send_requires_batch_audit!(bendBase, bendChain);
              expect(res.requires_batch_audit).toBe(bendAudit);
            }
          }
        }
      }
    });

    it('exhaustively cross-checks Spec §4.2.1 Infra Classifier against execution_policy.bend', async () => {
      const exec = await load('execution_policy');
      const bools = [false, true] as const;
      const httpCases: Array<[number | null, string]> = [
        [400, 'HttpOther'],
        [429, 'Http429'],
        [503, 'Http5xx'],
      ];

      const incident: StatusPageIncident = {
        incident_id: 'inc-1',
        billing_provider: 'anthropic',
        scope_text: 'API outage',
        is_outage_or_overload: true,
        started_at: '2026-12-14T00:00:00Z',
        ended_at: '2026-12-14T01:00:00Z',
        archive_ref: 'cas://inc',
      };
      const crossPoolSamples: WindowTrialSample[] = [
        {
          execution_id: 's1',
          billing_provider: 'anthropic',
          quota_pool_id: 'pool-a',
          dispatched_at: '2026-12-14T00:10:00Z',
          received_any_model_output: false,
          http_status: 503,
          is_rate_limited: false,
        },
        {
          execution_id: 's2',
          billing_provider: 'anthropic',
          quota_pool_id: 'pool-b',
          dispatched_at: '2026-12-14T00:12:00Z',
          received_any_model_output: false,
          http_status: 503,
          is_rate_limited: false,
        },
      ];

      for (const hasClassA of bools) {
        for (const hadError of bools) {
          for (const headerZero of bools) {
            for (const quotaText of bools) {
              for (const receivedOut of bools) {
                for (const hasInc of bools) {
                  for (const [httpStatus, httpTag] of httpCases) {
                    for (const explicitCap429 of bools) {
                      for (const crossPoolOk of bools) {
                        const obs: InfraObservation = {
                          execution_id: 'ex-1',
                          billing_provider: 'anthropic',
                          quota_pool_id: 'pool-a',
                          dispatched_at: '2026-12-14T00:10:00Z',
                          ended_at: '2026-12-14T00:11:00Z',
                          received_any_model_output: receivedOut,
                          http_status: httpStatus,
                          error_text: quotaText
                            ? 'exceeded your current quota'
                            : explicitCap429
                              ? 'global capacity exhausted'
                              : 'generic failure',
                          error_headers: headerZero ? { 'x-ratelimit-remaining': '0' } : {},
                          pod_provision_failed: hasClassA,
                          had_error: hadError,
                        };
                        const got = classifyExecutionError(obs, hasInc ? [incident] : [], crossPoolOk ? crossPoolSamples : []);
                        const bend = tagOf(
                          exec.classify_execution_error!(
                            hasClassA,
                            hadError,
                            headerZero,
                            quotaText,
                            receivedOut,
                            hasInc,
                            { $: httpTag },
                            explicitCap429,
                            crossPoolOk,
                          ),
                        );
                        if (bend === 'VerdictEvalInfraA') {
                          expect(got.validity).toBe('infra_error');
                          expect(got.infra_reason).toBe('A_eval_infra');
                        } else if (bend === 'VerdictValidNoError') {
                          expect(got.validity).toBe('valid');
                          expect(got.failure_class).toBeNull();
                        } else if (bend === 'VerdictRow0RateLimited') {
                          expect(got.validity).toBe('valid');
                          expect(got.failure_class).toBe('rate_limited');
                        } else if (bend === 'VerdictProviderIncidentBa') {
                          expect(got.validity).toBe('infra_error');
                          expect(got.infra_reason).toBe('B_provider_status_page');
                        } else if (bend === 'VerdictProviderCrossPoolBb') {
                          expect(got.validity).toBe('infra_error');
                          expect(got.infra_reason).toBe('B_provider_cross_pool_5xx');
                        } else {
                          expect(got.validity).toBe('valid');
                          expect(got.infra_reason).toBeNull();
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    });

    it('exhaustively cross-checks RB4/CI-5 completeness against cost_attribution.bend', async () => {
      const cost = await load('cost_attribution');
      const bools = [false, true] as const;

      const fakeGatewayEv = {
        event_id: 'gw-1',
        attempt: 1,
        component: 'member' as const,
        billing_identity_id: null,
        quota_pool_id: null,
        billing_provider: 'anthropic',
        model_sku: 'claude-sonnet',
        billing_plan_id: null,
        tariff_key: 'standard',
        usage_semantics_version: 'v1',
        evidence_ref: 'gw://1',
        normalized: {
          input_uncached: 100,
          cache_read: 0,
          cache_write_by_class: {},
          output_nonreasoning: 50,
          reasoning: 0,
          credits_by_class: null,
        },
        cache_evidence_ref: null,
        batch_warm_cache: 'unknown' as const,
      };

      for (const explicitIncomplete of bools) {
        for (const gwCoversAll of bools) {
          for (const anyUsage of bools) {
            for (const allEntriesComplete of bools) {
              for (const hasFallback of bools) {
                // Skip impossible state: no usage present but allEntriesComplete=false has no effect in TS
                const meta: RelayMessageMeta = {
                  ...(anyUsage ? (allEntriesComplete ? { inputTokens: 100, outputTokens: 50 } : { inputTokens: 100 }) : {}),
                  ...(explicitIncomplete ? { usageComplete: false } : {}),
                };
                const res = extractRelayMessageTelemetry(meta, {
                  harness: 'claude',
                  gatewayConfirmedComplete: gwCoversAll,
                  gatewayEvents: gwCoversAll ? [fakeGatewayEv] : hasFallback ? [fakeGatewayEv] : [],
                  homeHarvestEvents: !gwCoversAll && hasFallback ? [fakeGatewayEv] : [],
                });
                const bend = tagOf(
                  cost.evaluate_rb4_completeness!(explicitIncomplete, gwCoversAll, anyUsage, allEntriesComplete, hasFallback),
                );
                const map: Record<string, string> = {
                  CompComplete: 'complete',
                  CompPartial: 'partial',
                  CompUnverifiableIncomplete: 'unverifiable_incomplete',
                  CompMissing: 'missing',
                };
                expect(res.completenessStatus).toBe(map[bend!]);
                expect(res.usageComplete).toBe(bend === 'CompComplete');
              }
            }
          }
        }
      }
    });

    it('cross-checks exact Pareto dominance against isolation_release.bend', async () => {
      const rel = await load('isolation_release');
      for (let ca = 0; ca <= 3; ca++) {
        for (let pa = 0; pa <= 3; pa++) {
          for (let cb = 0; cb <= 3; cb++) {
            for (let pb = 0; pb <= 3; pb++) {
              const got = strictlyDominates(
                { config_build_id: 'a', cost: Rational.fromFraction(ca), success_rate: Rational.fromFraction(pa, 10) },
                { config_build_id: 'b', cost: Rational.fromFraction(cb), success_rate: Rational.fromFraction(pb, 10) },
              );
              const bend = rel.strictly_dominates!(ca, pa, cb, pb);
              expect(got).toBe(bend);
            }
          }
        }
      }
    });

    it('exhaustively cross-checks Routing v1.2 computeCellPos, computeCellTrust & mapL0Flags against routing_frontier.bend', async () => {
      const route = await load('routing_frontier');
      const bools = [false, true] as const;

      const costStatuses: Array<[L0Cost['status'], string]> = [
        ['rated', 'L0Rated'],
        ['allocated', 'L0Allocated'],
        ['bounded', 'L0Bounded'],
        ['missing', 'L0Missing'],
        ['conflict', 'L0Conflict'],
        ['capacity_unverified', 'L0CapacityUnverified'],
      ];
      const drifts: Array<[DriftStatus, string]> = [
        ['supported_reproduction', 'DriftSupportedRepro'],
        ['drift_detected', 'DriftDetected'],
        ['inconclusive', 'DriftInconclusive'],
        ['unverified', 'DriftUnverified'],
      ];

      const mkMetric = (estimate: number | null): Metric => ({
        estimate,
        coverage: estimate === null ? 0 : 1,
        identification_bounds: [estimate, estimate],
        fixed_suite_ci: null,
        task_cluster_ci: null,
        status: estimate === null ? 'missing' : 'ok',
      });

      const makeCell = (opts: {
        hasP: boolean;
        refStatus: L0Cost['status'];
        budgetEligible: boolean;
        drift: DriftStatus;
        confirmed: boolean;
        supportedDom: boolean;
        pointFrontier: boolean;
        violRate?: number;
        reviewDueAt?: string;
      }): L0Cell => ({
        cell_id: 'c1',
        config_build_id: 'b1',
        config_id: 'cfg1',
        scenario: 'impl',
        difficulty: 'all',
        comparison_scope_id: 'sc1',
        comparison_family_id: 'fam1',
        price_case_id: 'N100_original',
        inference_scope: 'fixed_suite',
        cost_scope: 'scenario',
        p: opts.hasP ? mkMetric(0.75) : mkMetric(null),
        cost_coverage: 1,
        quality: null,
        counts: { n_tasks: 6, r_min: 3, r_max: 3, independent_units: 6 },
        cost: {
          ref: { metric: mkMetric(0.5), status: opts.refStatus, bounds: { lower: '0.5', upper: '0.5' } },
          ref_cold: { metric: mkMetric(0.5), status: opts.refStatus, bounds: { lower: '0.5', upper: '0.5' } },
          api_list: { metric: mkMetric(0.5), status: opts.refStatus, bounds: { lower: '0.5', upper: '0.5' } },
          cps: { estimate: 0.66, status: 'finite', ci: null },
        },
        usage_mean_tokens: null,
        frontier: {
          point_frontier: opts.pointFrontier,
          confirmed_frontier: opts.confirmed,
          inference: opts.supportedDom ? 'supported_dominated' : 'uncertain',
          bootstrap_frequency: 0.9,
          frequency_by_case: { N100_original: 0.9 },
          point_dominators: opts.supportedDom ? ['b2'] : [],
          supported_dominators: opts.supportedDom ? ['b2'] : [],
          dominated_by: [],
          contrasts_ref: 'contrasts/sc1',
        },
        process: {
          timeout_rate: mkMetric(0),
          time_capped: false,
          pass3: mkMetric(0.7),
          unresolved_question_rate: mkMetric(0),
          infra_execution_rate: mkMetric(0),
          provider_incident_rate: mkMetric(0),
          unresolved_slot_rate: mkMetric(0),
          approvals_mean: mkMetric(0),
          wall_p50_seconds: mkMetric(10),
          integrity_violation_rate: mkMetric(opts.violRate ?? 0),
          budget_ineligible_rate: mkMetric(0),
          rate_limited: mkMetric(0),
        },
        eligibility: {
          budget_eligible: opts.budgetEligible,
          all_slots_priced: true,
          capacity_status: opts.refStatus === 'capacity_unverified' ? 'unverified' : 'not_applicable',
        },
        freshness: {
          measured_at: '2026-12-10T00:00:00Z',
          last_verified_at: '2026-12-10T00:00:00Z',
          review_due_at: opts.reviewDueAt ?? '2027-06-01T00:00:00Z',
          drift_status: opts.drift,
        },
        flags: [],
      });

      const posMap: Record<string, string> = {
        PosNA: 'NA',
        PosNC: 'NC',
        PosEX: 'EX',
        PosFC: 'FC',
        PosDM: 'DM',
        PosFP: 'FP',
        PosUN: 'UN',
      };

      for (const hasP of bools) {
        for (const [refStatus, refTag] of costStatuses) {
          for (const budgetEligible of bools) {
            for (const [drift, driftTag] of drifts) {
              for (const analysisInvalid of bools) {
                for (const confirmed of bools) {
                  for (const supportedDom of bools) {
                    for (const pointFrontier of bools) {
                      const cell = makeCell({ hasP, refStatus, budgetEligible, drift, confirmed, supportedDom, pointFrontier });
                      const flags: RoutingFlag[] = analysisInvalid ? ['analysis_invalid'] : [];
                      const got = computeCellPos(cell, flags);
                      const bend = tagOf(
                        route.compute_cell_pos!(
                          hasP,
                          { $: refTag },
                          budgetEligible,
                          { $: driftTag },
                          analysisInvalid,
                          confirmed,
                          supportedDom,
                          pointFrontier,
                        ),
                      );
                      expect(got).toBe(posMap[bend!]);
                    }
                  }
                }
              }
            }
          }
        }
      }

      const tierMap: Record<string, string> = { TierT0: 'T0', TierT1: 'T1', TierT2: 'T2', TierT3: 'T3' };
      for (const [drift, driftTag] of drifts) {
        for (const analysisInvalid of bools) {
          for (const violGe5 of bools) {
            for (const pastDue of bools) {
              for (const unpinned of bools) {
                for (const suiteAmended of bools) {
                  for (const crossBatch of bools) {
                    for (const headerConf of bools) {
                      for (const anyProv of bools) {
                        const cell = makeCell({
                          hasP: true,
                          refStatus: 'rated',
                          budgetEligible: true,
                          drift,
                          confirmed: false,
                          supportedDom: false,
                          pointFrontier: true,
                          violRate: violGe5 ? 0.05 : 0.01,
                          reviewDueAt: pastDue ? '2026-01-01T00:00:00Z' : '2027-06-01T00:00:00Z',
                        });
                        const cellFlags: RoutingFlag[] = [
                          ...(analysisInvalid ? (['analysis_invalid'] as const) : []),
                          ...(suiteAmended ? (['suite_amended'] as const) : []),
                          ...(crossBatch ? (['cross_batch'] as const) : []),
                          ...(anyProv ? (['provisional'] as const) : []),
                        ];
                        const got = computeCellTrust({
                          cell,
                          cellFlags,
                          buildFlags: [],
                          buildUnpinned: unpinned,
                          headerStatus: headerConf ? 'confirmatory' : 'provisional',
                          nowIso: '2026-12-14T00:00:00Z',
                        });
                        const bend = tagOf(
                          route.compute_cell_trust!(
                            { $: driftTag },
                            analysisInvalid,
                            violGe5,
                            pastDue,
                            unpinned,
                            suiteAmended,
                            crossBatch,
                            headerConf,
                            anyProv,
                          ),
                        );
                        expect(got).toBe(tierMap[bend!]);
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }

      // Flag mapping cross-check
      const standardMapped = mapL0Flags(['time_capped']);
      expect(standardMapped.flags.includes('provisional')).toBe(
        route.flag_effect_sets_provisional!(route.map_l0_flag_kind!({ $: 'FlagKnownStandard' })),
      );
      const provMapped = mapL0Flags(['pool_heterogeneity']);
      expect(provMapped.flags.includes('provisional')).toBe(
        route.flag_effect_sets_provisional!(route.map_l0_flag_kind!({ $: 'FlagKnownProvisionalReason' })),
      );
      const unknownMapped = mapL0Flags(['future_v2_flag']);
      expect(unknownMapped.flags.includes('provisional')).toBe(
        route.flag_effect_sets_provisional!(route.map_l0_flag_kind!({ $: 'FlagUnrecognized' })),
      );
      expect(unknownMapped.provisional_reasons).toContain('unknown:future_v2_flag');

      // Exhaustive cross-check of `project_l0_cost_status` against real `projectL0Cost()`
      const l0StatusMap: Record<string, L0Cost['status']> = {
        L0Conflict: 'conflict',
        L0CapacityUnverified: 'capacity_unverified',
        L0Bounded: 'bounded',
        L0Missing: 'missing',
        L0Allocated: 'allocated',
        L0Rated: 'rated',
      };
      for (const hasConflict of bools) {
        for (const capUnverified of bools) {
          for (const hasMissing of bools) {
            for (const estNull of bools) {
              for (const hasBounded of bools) {
                for (const upperFinite of bools) {
                  for (const hasAllocated of bools) {
                    const counts: Record<CostStatus, number> = {
                      conflict: hasConflict ? 1 : 0,
                      missing: hasMissing ? 1 : 0,
                      bounded: hasBounded ? 1 : 0,
                      allocated: hasAllocated ? 1 : 0,
                      rated: 1,
                    };
                    const got = projectL0Cost(
                      {
                        estimate: estNull ? null : 0.25,
                        coverage: 1,
                        identification_bounds: [0.1, upperFinite ? 0.4 : null],
                        fixed_suite_ci: null,
                        task_cluster_ci: null,
                        status: 'rated',
                      },
                      capUnverified ? 'unverified' : 'verified',
                      counts,
                      { lower: '0.1', upper: upperFinite ? '0.4' : null },
                    );
                    const bend = tagOf(
                      route.project_l0_cost_status!(
                        hasConflict,
                        capUnverified,
                        hasMissing || estNull,
                        hasBounded && upperFinite,
                        hasAllocated,
                      ),
                    );
                    expect(got.status).toBe(l0StatusMap[bend!]);
                  }
                }
              }
            }
          }
        }
      }
    });

    it('cross-checks costEngine.ts guard mode, budget guard, and price-case statuses against cost_attribution.bend', async () => {
      const ca = await load('cost_attribution');
      const rateCard: RateCard = {
        rate_card_id: 'rc_bend',
        currency: 'USD',
        price_as_of_utc: '2026-12-01T00:00:00Z',
        locked_at: '2026-12-01T00:00:00Z',
        entries: [
          {
            billing_provider: 'anthropic',
            route: '*',
            resolved_model_or_verified_sku: 'claude-sonnet-4-6',
            tier: 'default',
            effective_from: '2026-01-01',
            effective_to: null,
            unit: 'per_1m_tokens',
            bucket_rates: {
              input_uncached: '3',
              cache_read: '0.3',
              cache_write_by_class: { '5m': '3.75' },
              output_nonreasoning: '15',
              reasoning: '15',
            },
            fixed_fee: '0',
            source_url_or_contract_ref: 'https://example.invalid/prices',
            source_hash: 'hash_anth',
            verified_at: '2026-12-01T00:00:00Z',
          },
          {
            billing_provider: 'local',
            route: '*',
            resolved_model_or_verified_sku: 'local-zero',
            tier: 'default',
            effective_from: '2026-01-01',
            effective_to: null,
            unit: 'per_1m_tokens',
            bucket_rates: {
              input_uncached: '0',
              cache_read: '0',
              cache_write_by_class: {},
              output_nonreasoning: '0',
              reasoning: '0',
            },
            fixed_fee: '0',
            source_url_or_contract_ref: 'https://example.invalid/local',
            source_hash: 'hash_loc',
            verified_at: '2026-12-01T00:00:00Z',
          },
        ],
      };

      const makeExec = (opts: {
        accountClass: AccountClass;
        billingProvider: string;
        sku: string;
        planId?: string | null;
        tokensIn?: number;
        tokensOut?: number;
        conflict?: boolean;
      }): ExecutionRecord =>
        ({
          execution_id: 'exec_bend',
          logical_slot_id: 'slot_1',
          task_id: 't1',
          scenario: 'engineering',
          difficulty: 'L2',
          config: {
            config_build_id: 'b1',
            config_id: 'c1',
            track: 'P',
            harness: 'claude',
            model_route: 'native',
            api_protocol: 'messages',
            model_id: opts.sku,
            effort_effective: 'medium',
            tool_profile: 'default',
            account_class: opts.accountClass,
            billing_provider: opts.billingProvider,
            billing_plan_id: opts.planId ?? null,
          },
          config_build: {
            config_build_id: 'b1',
            config_id: 'c1',
            account_class: opts.accountClass,
            billing_provider: opts.billingProvider,
            billing_plan_id: opts.planId ?? null,
            quota_pool_id: null,
            billing_identity_id: null,
          },
          timing: { wall_ms_external: 1000 },
          process: { approvals: { human_required: 0 }, clarifications: 0 },
          runner: { cache_control_applied: { verified: false } },
          usage_raw: [{ attempt: 1, input_tokens: opts.tokensIn ?? 1000, output_tokens: opts.tokensOut ?? 200, usage_complete: true }],
          harvested_usage_events: [
            {
              event_id: 'ev1',
              attempt: 1,
              component: 'member',
              source: 'gateway',
              billing_provider: opts.billingProvider,
              model_sku: opts.sku,
              normalized: {
                input_uncached: opts.conflict ? -10 : (opts.tokensIn ?? 1000),
                cache_read: 0,
                cache_write_by_class: {},
                output_nonreasoning: opts.tokensOut ?? 200,
                reasoning: 0,
                credits_by_class: null,
                input_total_known: opts.tokensIn ?? 1000,
                output_total_known: opts.tokensOut ?? 200,
              },
              evidence_ref: 'cas://ev1',
            },
          ],
        }) as unknown as ExecutionRecord;

      const makePolicy = (calibrated: boolean, subVerified: boolean): CostPolicy => ({
        cost_policy_id: 'cp_bend',
        rate_card_id: 'rc_bend',
        cache_policy_id: 'cache_v1',
        locked_at: '2026-12-01T00:00:00Z',
        canonical_n_per_month: 100,
        sensitivity_n_per_month: [100],
        subscription_plans: {
          pro_plan: {
            billing_plan_id: 'pro_plan',
            billing_provider: 'anthropic',
            period: 'month',
            fixed_fee_usd: '20',
            capacity_by_case: {
              N100_original: { capacity_status: subVerified ? 'verified' : 'unverified', evidence_ref: 'cas://cap' },
              N100_cold: { capacity_status: subVerified ? 'verified' : 'unverified', evidence_ref: 'cas://cap' },
            },
          },
        },
        budget_calibration_status: calibrated ? 'calibrated' : 'uncalibrated',
        budget_baseline_usd_by_difficulty: calibrated ? { L2: '0.10' } : {},
        budget_cap_multiplier: 3,
        batch_spend_limit_usd: '100',
        frontier_bootstrap_frequency_min: 0.8,
      });

      // 1. Ruling 4: guard_mode_for_track
      const trackCases: Array<[Track, string]> = [
        ['P', 'TrackP'],
        ['H', 'TrackH'],
        ['T', 'TrackT'],
      ];
      const guardModeBack: Record<string, string> = { GuardPostHoc: 'posthoc', GuardHard: 'hard' };
      for (const [track, trackTag] of trackCases) {
        const rec = computeExecutionCostRecord({
          execution: makeExec({ accountClass: 'api_key', billingProvider: 'anthropic', sku: 'claude-sonnet-4-6' }),
          track,
          rate_card: rateCard,
          cost_policy: makePolicy(true, true),
          measurement_version: 'mv1',
        });
        expect(rec.budget_guard.guard_mode).toBe(guardModeBack[tagOf(ca.guard_mode_for_track!({ $: trackTag }))!]);
      }

      // 2. Budget guard interval evaluation (uncalibrated / conflict / within / exceeded)
      const verdictBack: Record<string, string> = { GuardExceeded: 'exceeded', GuardWithin: 'within', GuardUnknown: 'unknown' };
      const guardCases: Array<{
        calibrated: boolean;
        conflict: boolean;
        tokensIn: number;
        lowGtCap: boolean;
        highLeCap: boolean;
      }> = [
        { calibrated: false, conflict: false, tokensIn: 1000, lowGtCap: false, highLeCap: true },
        { calibrated: true, conflict: true, tokensIn: 1000, lowGtCap: false, highLeCap: true },
        { calibrated: true, conflict: false, tokensIn: 1000, lowGtCap: false, highLeCap: true },
        { calibrated: true, conflict: false, tokensIn: 200_000, lowGtCap: true, highLeCap: false },
      ];
      for (const tc of guardCases) {
        const rec = computeExecutionCostRecord({
          execution: makeExec({
            accountClass: 'api_key',
            billingProvider: 'anthropic',
            sku: 'claude-sonnet-4-6',
            tokensIn: tc.tokensIn,
            conflict: tc.conflict,
          }),
          track: 'P',
          rate_card: rateCard,
          cost_policy: makePolicy(tc.calibrated, true),
          measurement_version: 'mv1',
        });
        const bend = tagOf(ca.evaluate_budget_guard!(tc.calibrated, tc.conflict, true, tc.lowGtCap, true, tc.highLeCap));
        expect(rec.budget_guard.guard_verdict).toBe(verdictBack[bend!]);
      }

      // 3. Price-case cost_ref.status & capacity_status across api_key, credits, subscription (verified/unverified), local (rated/unmapped)
      const statusBack: Record<string, string> = {
        StatusRated: 'rated',
        StatusAllocated: 'allocated',
        StatusBounded: 'bounded',
        StatusMissing: 'missing',
        StatusConflict: 'conflict',
      };
      const capBack: Record<string, string> = {
        CapVerified: 'verified',
        CapUnverified: 'unverified',
        CapNotApplicable: 'not_applicable',
      };
      const acctCases: Array<{
        acct: AccountClass;
        acctTag: string;
        provider: string;
        sku: string;
        apiStatusTag: string;
        apiHasVal: boolean;
        subVer: boolean;
        conflict: boolean;
      }> = [
        {
          acct: 'api_key',
          acctTag: 'AcctApiKey',
          provider: 'anthropic',
          sku: 'claude-sonnet-4-6',
          apiStatusTag: 'StatusRated',
          apiHasVal: true,
          subVer: false,
          conflict: false,
        },
        {
          acct: 'api_key',
          acctTag: 'AcctApiKey',
          provider: 'anthropic',
          sku: 'claude-sonnet-4-6',
          apiStatusTag: 'StatusRated',
          apiHasVal: true,
          subVer: false,
          conflict: true,
        },
        {
          acct: 'credits',
          acctTag: 'AcctCredits',
          provider: 'anthropic',
          sku: 'claude-sonnet-4-6',
          apiStatusTag: 'StatusRated',
          apiHasVal: true,
          subVer: false,
          conflict: false,
        },
        {
          acct: 'subscription',
          acctTag: 'AcctSubscription',
          provider: 'anthropic',
          sku: 'claude-sonnet-4-6',
          apiStatusTag: 'StatusRated',
          apiHasVal: true,
          subVer: true,
          conflict: false,
        },
        {
          acct: 'subscription',
          acctTag: 'AcctSubscription',
          provider: 'anthropic',
          sku: 'claude-sonnet-4-6',
          apiStatusTag: 'StatusRated',
          apiHasVal: true,
          subVer: false,
          conflict: false,
        },
        {
          acct: 'local',
          acctTag: 'AcctLocal',
          provider: 'local',
          sku: 'local-zero',
          apiStatusTag: 'StatusRated',
          apiHasVal: true,
          subVer: false,
          conflict: false,
        },
        {
          acct: 'local',
          acctTag: 'AcctLocal',
          provider: 'local',
          sku: 'unmapped-local',
          apiStatusTag: 'StatusMissing',
          apiHasVal: false,
          subVer: false,
          conflict: false,
        },
      ];
      for (const ac of acctCases) {
        const rec = computeExecutionCostRecord({
          execution: makeExec({
            accountClass: ac.acct,
            billingProvider: ac.provider,
            sku: ac.sku,
            planId: ac.acct === 'subscription' ? 'pro_plan' : null,
            conflict: ac.conflict,
          }),
          track: 'P',
          rate_card: rateCard,
          cost_policy: makePolicy(true, ac.subVer),
          measurement_version: 'mv1',
        });
        const pc = rec.price_cases.find((c) => c.price_case_id === 'N100_original')!;
        const bendStatus = tagOf(
          ca.price_case_cost_status!(ac.conflict, { $: ac.acctTag }, { $: ac.apiStatusTag }, ac.apiHasVal, ac.subVer),
        );
        const bendCap = tagOf(ca.price_case_capacity_status!(ac.conflict, { $: ac.acctTag }, ac.subVer));
        expect(pc.cost_ref.status).toBe(statusBack[bendStatus!]);
        expect(pc.capacity_status).toBe(capBack[bendCap!]);
      }
    });

    it('cross-checks Release Builder Invariants (I2/I3/I5/I6/I7/I8/I11/I12/I13/I14) against isolation_release.bend', async () => {
      const iso = await load('isolation_release');
      const template = createSyntheticExplorerRelease('2026-12-10T12:00:00.000Z');
      const base = () => structuredClone(template);

      // Baseline synthetic release passes all invariants
      expect(validateReleaseInvariants(base()).passed).toBe(true);

      // I5: scope_task_set_allowed
      const taskSets: Array<[TaskSet, string]> = [
        ['frontier', 'TsFrontier'],
        ['anchor', 'TsAnchor'],
        ['smoke', 'TsSmoke'],
        ['dev', 'TsDev'],
        ['meta', 'TsMeta'],
      ];
      for (const [ts, tsTag] of taskSets) {
        const rel = base();
        rel.scopes[0]!.result.task_set = ts as 'frontier';
        const rep = validateReleaseInvariants(rel);
        const hasI5 = rep.violations.some((v) => v.invariant === 'I5');
        expect(!hasI5).toBe(iso.scope_task_set_allowed!({ $: tsTag }));
      }

      // I5: anchor_record_allowed
      for (const [ts, tsTag] of taskSets) {
        for (const notApp of [false, true]) {
          const rel = base();
          rel.anchors = [
            {
              anchor_result_id: 'anc_1',
              task_set: ts as 'anchor',
              frontier_fields: (notApp ? 'not_applicable' : 'frontier') as 'not_applicable',
            } as unknown as (typeof rel.anchors)[number],
          ];
          const rep = validateReleaseInvariants(rel);
          const hasI5 = rep.violations.some((v) => v.invariant === 'I5');
          expect(!hasI5).toBe(iso.anchor_record_allowed!({ $: tsTag }, notApp));
        }
      }

      // I6: family_tracks_isolated
      for (const mixTrackH of [false, true]) {
        const rel = base();
        if (mixTrackH && rel.scopes.length >= 2) {
          const otherIdx = rel.scopes.findIndex((s) => s.result.track !== rel.scopes[0]!.result.track);
          if (otherIdx >= 0) {
            rel.scopes[otherIdx]!.result.comparison_family_id = rel.scopes[0]!.result.comparison_family_id;
          }
        }
        const rep = validateReleaseInvariants(rel);
        const hasI6 = rep.violations.some((v) => v.invariant === 'I6');
        expect(!hasI6).toBe(iso.family_tracks_isolated!(true, mixTrackH));
      }

      // I11: v0_pilot_valid
      for (const isV0 of [false, true]) {
        for (const provisional of [false, true]) {
          const rel = base();
          for (const sc of rel.scopes) {
            sc.result.inference.provisional = provisional;
            if (provisional) sc.result.inference.confirmed_frontier = false;
          }
          const rep = validateReleaseInvariants(rel, { isV0Pilot: isV0 });
          const hasI11 = rep.violations.some((v) => v.invariant === 'I11');
          expect(!hasI11).toBe(iso.v0_pilot_valid!(isV0, provisional));
        }
      }

      // I12: pair_contrast_valid
      const verdicts: Array<['supports' | 'undetermined' | 'excludes', string]> = [
        ['supports', 'VerdictSupports'],
        ['undetermined', 'VerdictInconclusive'],
        ['excludes', 'VerdictNoSupport'],
      ];
      for (const [a, aTag] of verdicts) {
        for (const [b, bTag] of verdicts) {
          const rel = base();
          if (rel.contrasts.length > 0) {
            rel.contrasts[0]!.support_a_dominates_b = a;
            rel.contrasts[0]!.support_b_dominates_a = b;
          }
          const rep = validateReleaseInvariants(rel);
          const hasI12 = rep.violations.some((v) => v.invariant === 'I12');
          expect(!hasI12).toBe(iso.pair_contrast_valid!({ $: aTag }, { $: bTag }));
        }
      }

      // I13: privacy_release_valid
      for (const privContent of [false, true]) {
        for (const forbiddenKey of [false, true]) {
          const rel = base();
          rel.privacy.contains_private_task_content = privContent as false;
          if (forbiddenKey) (rel as unknown as Record<string, unknown>).api_key = 'sk-leaked';
          const rep = validateReleaseInvariants(rel);
          const hasI13 = rep.violations.some((v) => v.invariant === 'I13');
          expect(!hasI13).toBe(iso.privacy_release_valid!(privContent, forbiddenKey));
        }
      }

      // I2: confirmed_frontier_valid (pointFrontier, supportedNondominated, provisional, powerVerified, allFreqsPass)
      for (const pointFrontier of [false, true]) {
        for (const supportedNondom of [false, true]) {
          for (const provisional of [false, true]) {
            for (const powerVerified of [false, true]) {
              for (const allFreqsPass of [false, true]) {
                const rel = base();
                const sc = rel.scopes[0]!;
                sc.result.inference.confirmed_frontier = true;
                sc.result.inference.point_frontier = pointFrontier;
                sc.result.inference.frontier_inference = supportedNondom ? 'supported_nondominated' : 'uncertain';
                sc.result.inference.provisional = provisional;
                sc.result.inference.power_status = powerVerified ? 'verified' : 'unverified';
                sc.result.inference.bootstrap_frequency_min_required = 0.8;
                sc.result.inference.bootstrap_frequency_by_case = { N100_original: allFreqsPass ? 0.95 : 0.4 };
                const rep = validateReleaseInvariants(rel);
                const hasI2 = rep.violations.some((v) => v.invariant === 'I2');
                expect(!hasI2).toBe(
                  iso.confirmed_frontier_valid!(true, pointFrontier, supportedNondom, provisional, powerVerified, allFreqsPass),
                );
              }
            }
          }
        }
      }

      // I3/I14: analysis_invalid_valid
      for (const ptF of [false, true]) {
        for (const cfF of [false, true]) {
          for (const hasPtGrp of [false, true]) {
            for (const hasCfGrp of [false, true]) {
              const rel = base();
              const sc = rel.scopes[0]!;
              sc.result.inference.analysis_status = 'analysis_invalid';
              sc.result.inference.point_frontier = ptF;
              sc.result.inference.confirmed_frontier = cfF;
              const sum = rel.scope_summaries.find(
                (s) =>
                  s.comparison_scope_id === sc.result.comparison_scope_id &&
                  s.cost_axis === sc.result.cost_axis &&
                  s.price_case_id === sc.result.price_case_id &&
                  s.inference_scope === sc.result.inference.inference_scope,
              )!;
              sum.point_frontier_groups = hasPtGrp ? [['b1']] : [];
              sum.confirmed_frontier_groups = hasCfGrp ? [['b1']] : [];
              const rep = validateReleaseInvariants(rel);
              const hasI3orI14 = rep.violations.some((v) => v.invariant === 'I3' || v.invariant === 'I14');
              expect(!hasI3orI14).toBe(iso.analysis_invalid_valid!(true, ptF, cfF, hasPtGrp, hasCfGrp));
            }
          }
        }
      }

      // I7/I8: cost_estimate_valid
      const costCases: Array<{
        hasEst: boolean;
        allPriced: boolean;
        badSlot: boolean;
        isZero: boolean;
        isRated: boolean;
        isNeg: boolean;
      }> = [
        { hasEst: false, allPriced: false, badSlot: true, isZero: false, isRated: false, isNeg: false },
        { hasEst: true, allPriced: false, badSlot: false, isZero: false, isRated: true, isNeg: false },
        { hasEst: true, allPriced: true, badSlot: true, isZero: false, isRated: true, isNeg: false },
        { hasEst: true, allPriced: true, badSlot: false, isZero: false, isRated: true, isNeg: true },
        { hasEst: true, allPriced: true, badSlot: false, isZero: true, isRated: false, isNeg: false },
        { hasEst: true, allPriced: true, badSlot: false, isZero: true, isRated: true, isNeg: false },
        { hasEst: true, allPriced: true, badSlot: false, isZero: false, isRated: true, isNeg: false },
      ];
      for (const cc of costCases) {
        const rel = base();
        const sc = rel.scopes.find((s) => s.result.cost_axis === 'cost_ref_usd')!;
        sc.result.metrics.cost_ref_mean_usd.estimate = !cc.hasEst ? null : cc.isNeg ? -0.05 : cc.isZero ? 0 : 0.25;
        sc.result.metrics.cost_ref_mean_usd.status = cc.isRated ? 'rated' : 'allocated';
        sc.ext.cost_eligibility.all_slots_priced = cc.allPriced;
        sc.ext.cost_eligibility.slot_status_counts = {
          rated: cc.isRated ? 4 : 0,
          allocated: cc.isRated ? 0 : 4,
          bounded: 0,
          missing: cc.badSlot ? 1 : 0,
          conflict: 0,
        };
        const rep = validateReleaseInvariants(rel);
        const hasI7orI8 = rep.violations.some((v) => v.invariant === 'I7' || v.invariant === 'I8');
        expect(!hasI7orI8).toBe(iso.cost_estimate_valid!(cc.hasEst, cc.allPriced, cc.badSlot, cc.isZero, cc.isRated, cc.isNeg));
      }
    }, 60_000);
  });
});
