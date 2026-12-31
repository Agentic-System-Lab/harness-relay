import type { EvalSuite, EvalSuiteId } from '../types';
import { approveSuite } from './approve';
import { askSuite } from './ask';
import { decisionModelSuite } from './decisionModel';
import { designSuite } from './design';
import { distillSuite } from './distill';
import { nameSuite } from './name';
import { projectSuite } from './project';
import { reviewSuite } from './review';
import { tidySuite } from './tidy';

export const ALL_SUITES: readonly EvalSuite<any>[] = [
  approveSuite,
  designSuite,
  reviewSuite,
  projectSuite,
  tidySuite,
  distillSuite,
  askSuite,
  nameSuite,
  decisionModelSuite,
] as const;

export const SUITE_BY_ID: Record<EvalSuiteId, EvalSuite<any>> = {
  approve: approveSuite,
  design: designSuite,
  review: reviewSuite,
  project: projectSuite,
  tidy: tidySuite,
  distill: distillSuite,
  ask: askSuite,
  name: nameSuite,
  'decision-model': decisionModelSuite,
};

export { approveSuite, askSuite, decisionModelSuite, designSuite, distillSuite, nameSuite, projectSuite, reviewSuite, tidySuite };
