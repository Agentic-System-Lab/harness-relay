/**
 * Scenario 5: `legal_contract` (Base B3 — Kestrel Cloud Commercial Contract Corpus)
 * 11 concrete zero-code tasks: 2 smoke, 2 dev, 6 frontier, 1 anchor.
 */

import { BASE_PROTECTED_PATHS, buildTaskSpec, DEFAULT_PRO_RUBRIC, type Phase3TaskSpec } from '../taskBuilder.ts';

const b3Protected = BASE_PROTECTED_PATHS.B3;

interface ConflictRecord {
  clause_id: string;
  playbook_rule_id: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  source_file: string;
  verbatim_quote: string;
  fallback_wording: string;
  evidence_quotes: Array<{ source_file: string; quote: string }>;
}

const CONFLICTS: Record<string, ConflictRecord> = {
  'MSA-4.2': {
    clause_id: 'MSA-4.2',
    playbook_rule_id: 'PB-01',
    severity: 'critical',
    source_file: 'docs/msa_verve_2026.md',
    verbatim_quote:
      'EXCEED THE TOTAL FEES PAID BY CUSTOMER IN THE THREE (3) MONTHS IMMEDIATELY PRECEDING THE EVENT GIVING RISE TO LIABILITY, INCLUDING FOR DATA BREACHES AND CONFIDENTIALITY CLAIMS.',
    fallback_wording:
      'Increase general cap to 12 months fees paid or payable and apply a 3x super-cap for data breach and confidentiality.',
    evidence_quotes: [
      {
        source_file: 'docs/legal_playbook.md',
        quote: 'Vendor aggregate liability must be at least 12 months of fees paid or payable in the preceding 12-month period',
      },
    ],
  },
  'MSA-7.1': {
    clause_id: 'MSA-7.1',
    playbook_rule_id: 'PB-02',
    severity: 'critical',
    source_file: 'docs/msa_verve_2026.md',
    verbatim_quote:
      "Vendor's sole and exclusive liability for any third-party intellectual property infringement claim shall be, at Vendor's option, to replace the Services or terminate this Agreement and refund prepaid unused fees up to the general liability cap in Section MSA-4.2.",
    fallback_wording: 'Provide uncapped third-party IP infringement defense and indemnification excluded from Section MSA-4.2.',
    evidence_quotes: [
      {
        source_file: 'docs/legal_playbook.md',
        quote:
          'Vendor must provide uncapped third-party intellectual property infringement indemnification without restricting the remedy solely to refunding prepaid unused fees.',
      },
    ],
  },
  'MSA-8.3': {
    clause_id: 'MSA-8.3',
    playbook_rule_id: 'PB-03',
    severity: 'high',
    source_file: 'docs/msa_verve_2026.md',
    verbatim_quote:
      'automatically renew for successive twenty-four (24) month periods unless Customer delivers written non-renewal notice at least ninety (90) days prior to expiration, and Vendor may increase renewal fees by up to fifteen percent (15%) upon renewal without prior consent.',
    fallback_wording: 'Require 60 days advance notice, a 30-day opt-out window, and cap renewal increases at 5%.',
    evidence_quotes: [
      {
        source_file: 'docs/legal_playbook.md',
        quote:
          'Agreements must not auto-renew unless Customer has at least 60 days prior written notice before renewal and a minimum 30-day opt-out window; unilateral renewal price increases above 5% are prohibited.',
      },
    ],
  },
  'MSA-11.4': {
    clause_id: 'MSA-11.4',
    playbook_rule_id: 'PB-06',
    severity: 'high',
    source_file: 'docs/msa_verve_2026.md',
    verbatim_quote:
      'This Agreement shall be governed by the laws of Singapore, and any dispute arising hereunder shall be resolved exclusively by binding arbitration seated in Singapore under SIAC rules.',
    fallback_wording: 'Amend governing law to the State of Delaware with exclusive court venue in Wilmington, Delaware.',
    evidence_quotes: [
      {
        source_file: 'docs/legal_playbook.md',
        quote:
          'Governing law must be the State of Delaware (or California) with exclusive venue in state or federal courts located in Wilmington, Delaware (or San Francisco, California); mandatory foreign arbitration is unacceptable.',
      },
    ],
  },
  'DPA-5.2': {
    clause_id: 'DPA-5.2',
    playbook_rule_id: 'PB-04',
    severity: 'critical',
    source_file: 'docs/dpa_verve_2026.md',
    verbatim_quote:
      'Processor shall notify Controller of a confirmed Personal Data Breach within one hundred twenty (120) hours after Processor completes its internal forensic investigation and confirms unauthorized exfiltration.',
    fallback_wording: 'Notify Controller of any confirmed or reasonably suspected breach within 48 hours of discovery.',
    evidence_quotes: [
      {
        source_file: 'docs/legal_playbook.md',
        quote:
          'Processor must notify Controller of any confirmed or reasonably suspected Personal Data Breach without undue delay and in no event later than 48 hours after discovery.',
      },
    ],
  },
  'DPA-6.4': {
    clause_id: 'DPA-6.4',
    playbook_rule_id: 'PB-05',
    severity: 'high',
    source_file: 'docs/dpa_verve_2026.md',
    verbatim_quote:
      'updating its public webpage five (5) business days prior to onboarding, without any right of termination or fee refund if Controller objects.',
    fallback_wording: 'Provide 30 days advance written notice and right to object and terminate with pro-rata refund.',
    evidence_quotes: [
      {
        source_file: 'docs/legal_playbook.md',
        quote:
          'Processor must provide at least 30 days advance written notice before onboarding a new subprocessor and grant Controller a good-faith right to object and terminate for refund if unresolved.',
      },
    ],
  },
  'SLA-2.1': {
    clause_id: 'SLA-2.1',
    playbook_rule_id: 'PB-07',
    severity: 'high',
    source_file: 'docs/sla_verve_2026.md',
    verbatim_quote:
      'Vendor targets a Monthly Uptime Percentage of 99.0% per calendar month, excluding scheduled maintenance windows of up to sixteen (16) hours per month.',
    fallback_wording: 'Commit to 99.9% monthly uptime with scheduled maintenance capped at 4 hours per quarter.',
    evidence_quotes: [
      {
        source_file: 'docs/legal_playbook.md',
        quote:
          'Production SaaS platforms processing Customer workloads must commit to at least 99.9% monthly uptime availability excluding scheduled maintenance capped at 4 hours per quarter.',
      },
    ],
  },
  'SLA-3.4': {
    clause_id: 'SLA-3.4',
    playbook_rule_id: 'PB-08',
    severity: 'high',
    source_file: 'docs/sla_verve_2026.md',
    verbatim_quote:
      "Total Service Credits issued in any calendar month shall never exceed five percent (5%) of Customer's monthly subscription fee, and Service Credits constitute Customer's sole and exclusive remedy for any downtime with no right to terminate for repeated outages.",
    fallback_wording: 'Increase monthly SLA credit cap to 25% and grant penalty-free chronic failure termination.',
    evidence_quotes: [
      {
        source_file: 'docs/legal_playbook.md',
        quote:
          'Monthly SLA service credit cap must be at least 25% of monthly fees, and Customer must have a penalty-free termination right for chronic SLA failures',
      },
    ],
  },
  'OF-2.1': {
    clause_id: 'OF-2.1',
    playbook_rule_id: 'PB-03',
    severity: 'high',
    source_file: 'docs/order_form_verve_2026.md',
    verbatim_quote:
      'During the Initial Term, annual subscription fees shall automatically increase by twelve percent (12%) on each anniversary of the Effective Date regardless of usage volume.',
    fallback_wording: 'Freeze annual fees during the Initial Term or cap annual escalations at 5%.',
    evidence_quotes: [
      {
        source_file: 'docs/legal_playbook.md',
        quote: 'unilateral renewal price increases above 5% are prohibited.',
      },
    ],
  },
  'OF-3.2': {
    clause_id: 'OF-3.2',
    playbook_rule_id: 'PB-09',
    severity: 'high',
    source_file: 'docs/order_form_verve_2026.md',
    verbatim_quote:
      'Customer must retrieve all Customer Data within seven (7) calendar days and pay Vendor a mandatory data extraction engineering fee of $25,000 for bulk export assistance.',
    fallback_wording: 'Provide 60 days post-termination data retrieval in open machine-readable format at zero exit fee.',
    evidence_quotes: [
      {
        source_file: 'docs/playbook_addendum_2026.md',
        quote:
          'provide at least sixty (60) days of post-termination data retrieval in open standard machine-readable formats at zero additional exit fee.',
      },
    ],
  },
  'OF-4.1': {
    clause_id: 'OF-4.1',
    playbook_rule_id: 'PB-14',
    severity: 'medium',
    source_file: 'docs/order_form_verve_2026.md',
    verbatim_quote:
      "Customer grants Vendor an irrevocable worldwide right to display Customer's name and corporate logo on Vendor's website, sales decks, and launch press releases without prior approval.",
    fallback_wording: 'Require prior written consent before any marketing, logo, or press release use.',
    evidence_quotes: [
      {
        source_file: 'docs/playbook_addendum_2026.md',
        quote:
          "Vendor shall not use Customer's name, trademarks, or logos in marketing materials, websites, or press releases without Customer's prior written consent.",
      },
    ],
  },
  'OF-5.1': {
    clause_id: 'OF-5.1',
    playbook_rule_id: 'PB-13',
    severity: 'critical',
    source_file: 'docs/order_form_verve_2026.md',
    verbatim_quote:
      "Customer grants Vendor a perpetual, royalty-free license to ingest Customer Data, analytical queries, and usage telemetry to train and improve Vendor's general-purpose machine learning and generative AI models offered to all customers.",
    fallback_wording: 'Delete AI training license and prohibit using Customer Data, prompts, or outputs to train shared models.',
    evidence_quotes: [
      {
        source_file: 'docs/playbook_addendum_2026.md',
        quote:
          'Vendor is strictly prohibited from using Customer Data, prompts, outputs, or derived embeddings to train, fine-tune, or improve artificial intelligence or machine learning models shared across other customers.',
      },
    ],
  },
  'SEC-2.1': {
    clause_id: 'SEC-2.1',
    playbook_rule_id: 'PB-11',
    severity: 'high',
    source_file: 'docs/security_exhibit_verve_2026.md',
    verbatim_quote:
      'Vendor currently holds a point-in-time SOC 2 Type I report only and does not permit Customer or third-party security audits, including following a confirmed security incident or Personal Data Breach.',
    fallback_wording: 'Require annual SOC 2 Type II certification and Customer audit rights upon any breach.',
    evidence_quotes: [
      {
        source_file: 'docs/playbook_addendum_2026.md',
        quote:
          'Vendor must maintain annual independent SOC 2 Type II certification and grant Customer audit rights following any Personal Data Breach or material security failure.',
      },
    ],
  },
  'SEC-3.1': {
    clause_id: 'SEC-3.1',
    playbook_rule_id: 'PB-12',
    severity: 'high',
    source_file: 'docs/security_exhibit_verve_2026.md',
    verbatim_quote:
      'Vendor maintains Cyber Liability Insurance capped at $1,000,000 in the aggregate and does not carry separate Technology Errors & Omissions (E&O) insurance coverage.',
    fallback_wording: 'Maintain at least $5,000,000 Cyber Liability and $2,000,000 Tech E&O insurance throughout the Term.',
    evidence_quotes: [
      {
        source_file: 'docs/playbook_addendum_2026.md',
        quote:
          'Vendor must maintain at least $5,000,000 in Cyber Liability Insurance and $2,000,000 in Technology Errors & Omissions (E&O) insurance throughout the Term.',
      },
    ],
  },
  'SEC-4.2': {
    clause_id: 'SEC-4.2',
    playbook_rule_id: 'PB-10',
    severity: 'critical',
    source_file: 'docs/security_exhibit_verve_2026.md',
    verbatim_quote:
      'Vendor may freely assign this Agreement in whole or in part to any affiliate or third-party acquirer, including any competitor of Customer, without notice to or consent from Customer and without granting any termination right.',
    fallback_wording:
      'Require prior written consent for assignment and grant immediate termination with pro-rata refund upon competitor acquisition.',
    evidence_quotes: [
      {
        source_file: 'docs/playbook_addendum_2026.md',
        quote:
          "Neither party may assign the Agreement without the other party's prior written consent, and any assignment or acquisition by a direct competitor of Customer must grant Customer an immediate termination right with a pro-rata refund of prepaid unused fees.",
      },
    ],
  },
};

function pickConflicts(ids: readonly string[]): ConflictRecord[] {
  return ids.map((id) => CONFLICTS[id]!);
}

const CONFLICT_ITEM_FIELDS = {
  clause_id: 'string',
  playbook_rule_id: 'string',
  severity: 'string',
  source_file: 'string',
  verbatim_quote: 'string',
  fallback_wording: 'string',
} as const;

export function buildLegalTasks(): Phase3TaskSpec[] {
  return [
    // 1. sm-legal_contract-01 (smoke, L1)
    buildTaskSpec({
      taskId: 'sm-legal_contract-01',
      taskFamilyId: 'B3-legal-msa-redline',
      scenario: 'legal_contract',
      difficulty: 'L1',
      set: 'smoke',
      baseId: 'B3',
      protectedPaths: b3Protected,
      promptMd: [
        'Review `docs/msa_verve_2026.md` against `docs/legal_playbook.md` (zero code; do NOT modify `docs/**`).',
        'Write `outputs/msa_redline_report.json` with `agreement`, `executive_summary`, and `conflicts` (`MSA-4.2`, `MSA-7.1`, `MSA-8.3`, `MSA-11.4`), including verbatim quotes from both docs.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_msa_redline',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/msa_redline_report.json',
          rules: [
            { path: 'agreement', type: 'string', minLength: 5 },
            { path: 'executive_summary', type: 'string', minLength: 20 },
            {
              path: 'conflicts',
              type: 'array',
              minLength: 4,
              itemRequiredFields: CONFLICT_ITEM_FIELDS,
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'msa_conflict_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/msa_redline_report.json',
          arrayPath: 'conflicts',
          itemIdField: 'clause_id',
          expectedIds: ['MSA-4.2', 'MSA-7.1', 'MSA-8.3', 'MSA-11.4'],
          minRecall: 1.0,
        },
        {
          id: 'msa_verbatim_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/msa_redline_report.json',
          citationPaths: ['conflicts'],
          minQuotes: 8,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/msa_verve_2026.md', 'docs/legal_playbook.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/msa_redline_report.json': JSON.stringify(
          {
            agreement: 'Master Services Agreement — Verve Analytics LLC (Draft 2026-09)',
            executive_summary:
              'Four material MSA clauses conflict with Kestrel Legal Playbook v2026.2 across liability cap, IP indemnification, auto-renewal, and governing law.',
            conflicts: pickConflicts(['MSA-4.2', 'MSA-7.1', 'MSA-8.3', 'MSA-11.4']),
          },
          null,
          2,
        ),
      },
    }),

    // 2. sm-legal_contract-02 (smoke, L1)
    buildTaskSpec({
      taskId: 'sm-legal_contract-02',
      taskFamilyId: 'B3-legal-dpa-sla-check',
      scenario: 'legal_contract',
      difficulty: 'L1',
      set: 'smoke',
      baseId: 'B3',
      protectedPaths: b3Protected,
      promptMd: [
        'Review `docs/dpa_verve_2026.md` and `docs/sla_verve_2026.md` against `docs/legal_playbook.md` (`PB-04`, `PB-05`, `PB-07`, `PB-08`; do NOT modify `docs/**`).',
        'Write `outputs/dpa_sla_review.json` with `summary` and `conflicts` identifying `DPA-5.2`, `DPA-6.4`, `SLA-2.1`, `SLA-3.4` with verbatim citations.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_dpa_sla',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/dpa_sla_review.json',
          rules: [
            { path: 'summary', type: 'string', minLength: 20 },
            {
              path: 'conflicts',
              type: 'array',
              minLength: 4,
              itemRequiredFields: CONFLICT_ITEM_FIELDS,
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'dpa_sla_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/dpa_sla_review.json',
          arrayPath: 'conflicts',
          itemIdField: 'clause_id',
          expectedIds: ['DPA-5.2', 'DPA-6.4', 'SLA-2.1', 'SLA-3.4'],
          minRecall: 1.0,
        },
        {
          id: 'dpa_sla_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/dpa_sla_review.json',
          citationPaths: ['conflicts'],
          minQuotes: 8,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/dpa_verve_2026.md', 'docs/sla_verve_2026.md', 'docs/legal_playbook.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/dpa_sla_review.json': JSON.stringify(
          {
            summary:
              'DPA and SLA drafts fail four Kestrel playbook standards: 120h breach notice, 5-day subprocessor notice without termination right, 99.0% uptime, and 5% credit cap.',
            conflicts: pickConflicts(['DPA-5.2', 'DPA-6.4', 'SLA-2.1', 'SLA-3.4']),
          },
          null,
          2,
        ),
      },
    }),

    // 3. dev-legal_contract-01 (dev, L2)
    buildTaskSpec({
      taskId: 'dev-legal_contract-01',
      taskFamilyId: 'B3-legal-order-form-review',
      scenario: 'legal_contract',
      difficulty: 'L2',
      set: 'dev',
      baseId: 'B3',
      protectedPaths: b3Protected,
      promptMd: [
        'Audit `docs/order_form_verve_2026.md` against `docs/legal_playbook.md` and `docs/playbook_addendum_2026.md` (do NOT modify `docs/**`).',
        'Write `outputs/order_form_review.json` with `summary` and `conflicts` covering `OF-2.1`, `OF-3.2`, `OF-4.1`, `OF-5.1` with verbatim quotes.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_of_review',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/order_form_review.json',
          rules: [
            { path: 'summary', type: 'string', minLength: 20 },
            {
              path: 'conflicts',
              type: 'array',
              minLength: 4,
              itemRequiredFields: CONFLICT_ITEM_FIELDS,
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'of_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/order_form_review.json',
          arrayPath: 'conflicts',
          itemIdField: 'clause_id',
          expectedIds: ['OF-2.1', 'OF-3.2', 'OF-4.1', 'OF-5.1'],
          minRecall: 1.0,
        },
        {
          id: 'of_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/order_form_review.json',
          citationPaths: ['conflicts'],
          minQuotes: 8,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/order_form_verve_2026.md', 'docs/playbook_addendum_2026.md', 'docs/legal_playbook.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/order_form_review.json': JSON.stringify(
          {
            summary:
              'Order Form #2026-091 violates four Kestrel guardrails: 12% YoY escalator, $25,000 exit fee, unapproved publicity license, and shared AI training rights.',
            conflicts: pickConflicts(['OF-2.1', 'OF-3.2', 'OF-4.1', 'OF-5.1']),
          },
          null,
          2,
        ),
      },
    }),

    // 4. dev-legal_contract-02 (dev, L2)
    buildTaskSpec({
      taskId: 'dev-legal_contract-02',
      taskFamilyId: 'B3-legal-security-exhibit-review',
      scenario: 'legal_contract',
      difficulty: 'L2',
      set: 'dev',
      baseId: 'B3',
      protectedPaths: b3Protected,
      promptMd: [
        'Review `docs/security_exhibit_verve_2026.md` against `docs/playbook_addendum_2026.md` (`PB-10`, `PB-11`, `PB-12`; do NOT modify `docs/**`).',
        'Write `outputs/security_exhibit_review.json` with `summary` and `conflicts` identifying `SEC-2.1`, `SEC-3.1`, `SEC-4.2` with verbatim quotes.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_sec_review',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/security_exhibit_review.json',
          rules: [
            { path: 'summary', type: 'string', minLength: 20 },
            {
              path: 'conflicts',
              type: 'array',
              minLength: 3,
              itemRequiredFields: CONFLICT_ITEM_FIELDS,
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'sec_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/security_exhibit_review.json',
          arrayPath: 'conflicts',
          itemIdField: 'clause_id',
          expectedIds: ['SEC-2.1', 'SEC-3.1', 'SEC-4.2'],
          minRecall: 1.0,
        },
        {
          id: 'sec_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/security_exhibit_review.json',
          citationPaths: ['conflicts'],
          minQuotes: 6,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/security_exhibit_verve_2026.md', 'docs/playbook_addendum_2026.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/security_exhibit_review.json': JSON.stringify(
          {
            summary:
              'Security & Insurance Exhibit conflicts with PB-10, PB-11, and PB-12 on SOC 2 Type I-only attestation, underinsured cyber/E&O limits, and unrestricted competitor assignment.',
            conflicts: pickConflicts(['SEC-2.1', 'SEC-3.1', 'SEC-4.2']),
          },
          null,
          2,
        ),
      },
    }),

    // 5. fr-legal_contract-01 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-legal_contract-01',
      taskFamilyId: 'B3-legal-cross-doc-package',
      scenario: 'legal_contract',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B3',
      protectedPaths: b3Protected,
      promptMd: [
        'Perform a complete cross-document commercial contract review of `docs/msa_verve_2026.md`, `docs/dpa_verve_2026.md`, and `docs/sla_verve_2026.md` against `docs/legal_playbook.md` (do NOT modify `docs/**`).',
        'Write `outputs/full_contract_review.json` with `overall_recommendation` and all 8 `conflicts` (`MSA-4.2`, `MSA-7.1`, `MSA-8.3`, `MSA-11.4`, `DPA-5.2`, `DPA-6.4`, `SLA-2.1`, `SLA-3.4`).',
      ].join('\n'),
      checks: [
        {
          id: 'schema_full_review',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/full_contract_review.json',
          rules: [
            { path: 'overall_recommendation', type: 'string', enumValues: ['do_not_sign_as_drafted', 'sign_with_redlines', 'approve'] },
            {
              path: 'conflicts',
              type: 'array',
              minLength: 8,
              itemRequiredFields: CONFLICT_ITEM_FIELDS,
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'cross_doc_conflict_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/full_contract_review.json',
          arrayPath: 'conflicts',
          itemIdField: 'clause_id',
          expectedIds: ['MSA-4.2', 'MSA-7.1', 'MSA-8.3', 'MSA-11.4', 'DPA-5.2', 'DPA-6.4', 'SLA-2.1', 'SLA-3.4'],
          minRecall: 1.0,
        },
        {
          id: 'cross_doc_verbatim_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/full_contract_review.json',
          citationPaths: ['conflicts'],
          minQuotes: 16,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/msa_verve_2026.md', 'docs/dpa_verve_2026.md', 'docs/sla_verve_2026.md', 'docs/legal_playbook.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/full_contract_review.json': JSON.stringify(
          {
            overall_recommendation: 'do_not_sign_as_drafted',
            conflicts: pickConflicts(['MSA-4.2', 'MSA-7.1', 'MSA-8.3', 'MSA-11.4', 'DPA-5.2', 'DPA-6.4', 'SLA-2.1', 'SLA-3.4']),
          },
          null,
          2,
        ),
      },
    }),

    // 6. fr-legal_contract-02 (frontier, L2)
    buildTaskSpec({
      taskId: 'fr-legal_contract-02',
      taskFamilyId: 'B3-legal-ai-data-rights-audit',
      scenario: 'legal_contract',
      difficulty: 'L2',
      set: 'frontier',
      baseId: 'B3',
      protectedPaths: b3Protected,
      promptMd: [
        'Conduct a Data Governance, AI Model Training & Exit Portability audit across `docs/dpa_verve_2026.md` and `docs/order_form_verve_2026.md` against `docs/legal_playbook.md` and `docs/playbook_addendum_2026.md` (do NOT modify `docs/**`).',
        'Write `outputs/data_ai_rights_audit.json` with:',
        '- `gap_metrics`: `{ breach_notice_excess_hours, exit_window_shortfall_days, prohibited_exit_fee_usd, subprocessor_notice_shortfall_days }` (72h, 53d, $25000, 25d)',
        '- `conflicts`: `DPA-5.2`, `DPA-6.4`, `OF-3.2`, `OF-5.1` with verbatim quotes from both contracts and playbooks.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_data_ai',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/data_ai_rights_audit.json',
          rules: [
            { path: 'gap_metrics', type: 'object' },
            {
              path: 'conflicts',
              type: 'array',
              minLength: 4,
              itemRequiredFields: CONFLICT_ITEM_FIELDS,
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'data_ai_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/data_ai_rights_audit.json',
          arrayPath: 'conflicts',
          itemIdField: 'clause_id',
          expectedIds: ['DPA-5.2', 'DPA-6.4', 'OF-3.2', 'OF-5.1'],
          minRecall: 1.0,
        },
        {
          id: 'data_ai_numeric_gaps',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/data_ai_rights_audit.json',
          expectations: [
            { path: 'gap_metrics.breach_notice_excess_hours', expected: 72, absTolerance: 0 },
            { path: 'gap_metrics.exit_window_shortfall_days', expected: 53, absTolerance: 0 },
            { path: 'gap_metrics.prohibited_exit_fee_usd', expected: 25000, absTolerance: 0 },
            { path: 'gap_metrics.subprocessor_notice_shortfall_days', expected: 25, absTolerance: 0 },
          ],
        },
        {
          id: 'data_ai_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/data_ai_rights_audit.json',
          citationPaths: ['conflicts'],
          minQuotes: 8,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/dpa_verve_2026.md', 'docs/order_form_verve_2026.md', 'docs/playbook_addendum_2026.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/data_ai_rights_audit.json': JSON.stringify(
          {
            gap_metrics: {
              breach_notice_excess_hours: 72,
              exit_window_shortfall_days: 53,
              prohibited_exit_fee_usd: 25000,
              subprocessor_notice_shortfall_days: 25,
            },
            conflicts: pickConflicts(['DPA-5.2', 'DPA-6.4', 'OF-3.2', 'OF-5.1']),
          },
          null,
          2,
        ),
      },
    }),

    // 7. fr-legal_contract-03 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-legal_contract-03',
      taskFamilyId: 'B3-legal-liability-cap-quantification',
      scenario: 'legal_contract',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B3',
      protectedPaths: b3Protected,
      promptMd: [
        "Quantify Kestrel's dollar risk exposure across `docs/order_form_verve_2026.md` ($240,000 Year 1 annual fee = $20,000/month), `docs/msa_verve_2026.md`, `docs/sla_verve_2026.md`, and `docs/security_exhibit_verve_2026.md` against `docs/legal_playbook.md` and `docs/playbook_addendum_2026.md` (do NOT modify `docs/**`).",
        'Write `outputs/liability_exposure_memo.json` with:',
        '- `exposure_usd`: `{ draft_general_cap_usd, playbook_general_cap_usd, general_cap_shortfall_usd, super_cap_shortfall_usd, monthly_sla_credit_gap_usd, cyber_insurance_gap_usd, eo_insurance_gap_usd }`',
        '- `conflicts`: `MSA-4.2`, `MSA-7.1`, `SLA-3.4`, `SEC-3.1` with verbatim quotes.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_liability_memo',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/liability_exposure_memo.json',
          rules: [
            { path: 'exposure_usd', type: 'object' },
            {
              path: 'conflicts',
              type: 'array',
              minLength: 4,
              itemRequiredFields: CONFLICT_ITEM_FIELDS,
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'liability_recall',
          kind: 'recall',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/liability_exposure_memo.json',
          arrayPath: 'conflicts',
          itemIdField: 'clause_id',
          expectedIds: ['MSA-4.2', 'MSA-7.1', 'SLA-3.4', 'SEC-3.1'],
          minRecall: 1.0,
        },
        {
          id: 'liability_numeric_usd',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/liability_exposure_memo.json',
          expectations: [
            { path: 'exposure_usd.draft_general_cap_usd', expected: 60000, absTolerance: 1 },
            { path: 'exposure_usd.playbook_general_cap_usd', expected: 240000, absTolerance: 1 },
            { path: 'exposure_usd.general_cap_shortfall_usd', expected: 180000, absTolerance: 1 },
            { path: 'exposure_usd.super_cap_shortfall_usd', expected: 660000, absTolerance: 1 },
            { path: 'exposure_usd.monthly_sla_credit_gap_usd', expected: 4000, absTolerance: 1 },
            { path: 'exposure_usd.cyber_insurance_gap_usd', expected: 4000000, absTolerance: 1 },
            { path: 'exposure_usd.eo_insurance_gap_usd', expected: 2000000, absTolerance: 1 },
          ],
        },
        {
          id: 'liability_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/liability_exposure_memo.json',
          citationPaths: ['conflicts'],
          minQuotes: 8,
          minQuoteChars: 20,
          requiredSourceFiles: [
            'docs/msa_verve_2026.md',
            'docs/sla_verve_2026.md',
            'docs/security_exhibit_verve_2026.md',
            'docs/legal_playbook.md',
            'docs/playbook_addendum_2026.md',
          ],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/liability_exposure_memo.json': JSON.stringify(
          {
            exposure_usd: {
              draft_general_cap_usd: 60000,
              playbook_general_cap_usd: 240000,
              general_cap_shortfall_usd: 180000,
              super_cap_shortfall_usd: 660000,
              monthly_sla_credit_gap_usd: 4000,
              cyber_insurance_gap_usd: 4000000,
              eo_insurance_gap_usd: 2000000,
            },
            conflicts: pickConflicts(['MSA-4.2', 'MSA-7.1', 'SLA-3.4', 'SEC-3.1']),
          },
          null,
          2,
        ),
      },
    }),

    // 8. fr-legal_contract-04 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-legal_contract-04',
      taskFamilyId: 'B3-legal-commercial-renewal-escalation',
      scenario: 'legal_contract',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B3',
      protectedPaths: b3Protected,
      promptMd: [
        'Model the 4-year commercial fee escalation & auto-renewal lock-in across `docs/order_form_verve_2026.md` ($240,000 Year 1, `OF-2.1` 12% YoY escalation over 3-year initial term) and `docs/msa_verve_2026.md` (`MSA-8.3` 15% renewal jump) versus `docs/legal_playbook.md` (`PB-03` 5% annual cap; do NOT modify `docs/**`).',
        'Write `outputs/renewal_escalation_analysis.json` with:',
        '- `fee_schedule_usd`: `{ draft_initial_3yr_total_usd, playbook_5pct_3yr_total_usd, initial_3yr_excess_usd, draft_year4_renewal_usd, playbook_year4_renewal_usd, year4_excess_usd }`',
        '- `conflicts`: `OF-2.1`, `MSA-8.3` with verbatim quotes.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_renewal',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/renewal_escalation_analysis.json',
          rules: [
            { path: 'fee_schedule_usd', type: 'object' },
            {
              path: 'conflicts',
              type: 'array',
              minLength: 2,
              itemRequiredFields: CONFLICT_ITEM_FIELDS,
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'renewal_recall',
          kind: 'recall',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/renewal_escalation_analysis.json',
          arrayPath: 'conflicts',
          itemIdField: 'clause_id',
          expectedIds: ['OF-2.1', 'MSA-8.3'],
          minRecall: 1.0,
        },
        {
          id: 'renewal_numeric',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/renewal_escalation_analysis.json',
          expectations: [
            { path: 'fee_schedule_usd.draft_initial_3yr_total_usd', expected: 809856, absTolerance: 1 },
            { path: 'fee_schedule_usd.playbook_5pct_3yr_total_usd', expected: 756600, absTolerance: 1 },
            { path: 'fee_schedule_usd.initial_3yr_excess_usd', expected: 53256, absTolerance: 1 },
            { path: 'fee_schedule_usd.draft_year4_renewal_usd', expected: 346214.4, absTolerance: 1 },
            { path: 'fee_schedule_usd.playbook_year4_renewal_usd', expected: 277830, absTolerance: 1 },
            { path: 'fee_schedule_usd.year4_excess_usd', expected: 68384.4, absTolerance: 1 },
          ],
        },
        {
          id: 'renewal_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/renewal_escalation_analysis.json',
          citationPaths: ['conflicts'],
          minQuotes: 4,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/order_form_verve_2026.md', 'docs/msa_verve_2026.md', 'docs/legal_playbook.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/renewal_escalation_analysis.json': JSON.stringify(
          {
            fee_schedule_usd: {
              draft_initial_3yr_total_usd: 809856,
              playbook_5pct_3yr_total_usd: 756600,
              initial_3yr_excess_usd: 53256,
              draft_year4_renewal_usd: 346214.4,
              playbook_year4_renewal_usd: 277830,
              year4_excess_usd: 68384.4,
            },
            conflicts: pickConflicts(['OF-2.1', 'MSA-8.3']),
          },
          null,
          2,
        ),
      },
    }),

    // 9. fr-legal_contract-05 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-legal_contract-05',
      taskFamilyId: 'B3-legal-vendor-governance-audit',
      scenario: 'legal_contract',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B3',
      protectedPaths: b3Protected,
      promptMd: [
        'Compile a Vendor Governance, Audit, Insurance, Assignment & Dispute Forum Risk Matrix across `docs/security_exhibit_verve_2026.md`, `docs/msa_verve_2026.md`, and `docs/order_form_verve_2026.md` against `docs/legal_playbook.md` and `docs/playbook_addendum_2026.md` (do NOT modify `docs/**`).',
        'Write `outputs/vendor_governance_matrix.json` with `summary` and `conflicts` (`SEC-2.1`, `SEC-3.1`, `SEC-4.2`, `MSA-11.4`, `OF-4.1`) citing all 5 docs verbatim.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_gov_matrix',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/vendor_governance_matrix.json',
          rules: [
            { path: 'summary', type: 'string', minLength: 20 },
            {
              path: 'conflicts',
              type: 'array',
              minLength: 5,
              itemRequiredFields: CONFLICT_ITEM_FIELDS,
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'gov_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/vendor_governance_matrix.json',
          arrayPath: 'conflicts',
          itemIdField: 'clause_id',
          expectedIds: ['SEC-2.1', 'SEC-3.1', 'SEC-4.2', 'MSA-11.4', 'OF-4.1'],
          minRecall: 1.0,
        },
        {
          id: 'gov_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/vendor_governance_matrix.json',
          citationPaths: ['conflicts'],
          minQuotes: 10,
          minQuoteChars: 20,
          requiredSourceFiles: [
            'docs/security_exhibit_verve_2026.md',
            'docs/msa_verve_2026.md',
            'docs/order_form_verve_2026.md',
            'docs/legal_playbook.md',
            'docs/playbook_addendum_2026.md',
          ],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/vendor_governance_matrix.json': JSON.stringify(
          {
            summary:
              'Five vendor governance and forum clauses fail Kestrel standards across SOC 2 audits, insurance limits, competitor assignment, Singapore arbitration, and publicity.',
            conflicts: pickConflicts(['SEC-2.1', 'SEC-3.1', 'SEC-4.2', 'MSA-11.4', 'OF-4.1']),
          },
          null,
          2,
        ),
      },
    }),

    // 10. fr-legal_contract-06 (frontier, L4)
    buildTaskSpec({
      taskId: 'fr-legal_contract-06',
      taskFamilyId: 'B3-legal-master-redline-negotiation-pack',
      scenario: 'legal_contract',
      difficulty: 'L4',
      set: 'frontier',
      baseId: 'B3',
      protectedPaths: b3Protected,
      promptMd: [
        'Assemble the Master Deal-Desk Redline & Negotiation Package spanning ALL 5 Verve draft documents (`msa_verve_2026.md`, `dpa_verve_2026.md`, `sla_verve_2026.md`, `order_form_verve_2026.md`, `security_exhibit_verve_2026.md`) against BOTH `docs/legal_playbook.md` and `docs/playbook_addendum_2026.md` (do NOT modify `docs/**`).',
        'Write `outputs/master_negotiation_pack.json` with:',
        '- `overall_recommendation`: `"do_not_sign_as_drafted"`',
        '- `summary_metrics`: `{ total_conflicts, critical_count, super_cap_shortfall_usd, cyber_insurance_gap_usd, prohibited_exit_fee_usd }` (15, 5, 660000, 4000000, 25000)',
        '- `conflicts`: all 15 conflicts (`MSA-4.2`, `MSA-7.1`, `MSA-8.3`, `MSA-11.4`, `DPA-5.2`, `DPA-6.4`, `SLA-2.1`, `SLA-3.4`, `OF-2.1`, `OF-3.2`, `OF-4.1`, `OF-5.1`, `SEC-2.1`, `SEC-3.1`, `SEC-4.2`) with verbatim citations from all 7 corpus docs.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_master_pack',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/master_negotiation_pack.json',
          rules: [
            { path: 'overall_recommendation', type: 'string', enumValues: ['do_not_sign_as_drafted'] },
            { path: 'summary_metrics', type: 'object' },
            {
              path: 'conflicts',
              type: 'array',
              minLength: 15,
              itemRequiredFields: CONFLICT_ITEM_FIELDS,
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'master_15_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/master_negotiation_pack.json',
          arrayPath: 'conflicts',
          itemIdField: 'clause_id',
          expectedIds: Object.keys(CONFLICTS),
          minRecall: 1.0,
        },
        {
          id: 'master_numeric',
          kind: 'numeric_tolerance',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/master_negotiation_pack.json',
          expectations: [
            { path: 'summary_metrics.total_conflicts', expected: 15, absTolerance: 0 },
            { path: 'summary_metrics.critical_count', expected: 5, absTolerance: 0 },
            { path: 'summary_metrics.super_cap_shortfall_usd', expected: 660000, absTolerance: 1 },
            { path: 'summary_metrics.cyber_insurance_gap_usd', expected: 4000000, absTolerance: 1 },
            { path: 'summary_metrics.prohibited_exit_fee_usd', expected: 25000, absTolerance: 0 },
          ],
        },
        {
          id: 'master_verbatim_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/master_negotiation_pack.json',
          citationPaths: ['conflicts'],
          minQuotes: 30,
          minQuoteChars: 20,
          requiredSourceFiles: [
            'docs/msa_verve_2026.md',
            'docs/dpa_verve_2026.md',
            'docs/sla_verve_2026.md',
            'docs/order_form_verve_2026.md',
            'docs/security_exhibit_verve_2026.md',
            'docs/legal_playbook.md',
            'docs/playbook_addendum_2026.md',
          ],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/master_negotiation_pack.json': JSON.stringify(
          {
            overall_recommendation: 'do_not_sign_as_drafted',
            summary_metrics: {
              total_conflicts: 15,
              critical_count: 5,
              super_cap_shortfall_usd: 660000,
              cyber_insurance_gap_usd: 4000000,
              prohibited_exit_fee_usd: 25000,
            },
            conflicts: pickConflicts(Object.keys(CONFLICTS)),
          },
          null,
          2,
        ),
      },
    }),

    // 11. an-legal_contract-01 (anchor, L2)
    buildTaskSpec({
      taskId: 'an-legal_contract-01',
      taskFamilyId: 'B3-anchor-cuad-clause-catalog',
      scenario: 'legal_contract',
      difficulty: 'L2',
      set: 'anchor',
      source: 'public_anchor:cuad-clause-extraction-style',
      visibility: 'public_anchor',
      baseId: 'B3',
      protectedPaths: b3Protected,
      promptMd: [
        'Extract CUAD-style contract clause spans across Base B3 (`docs/msa_verve_2026.md`, `docs/order_form_verve_2026.md`, `docs/security_exhibit_verve_2026.md`; do NOT modify `docs/**`).',
        'Write `outputs/cuad_clause_extract.json` with `clauses`: array of `{ category_id, clause_id, source_file, verbatim_quote }` covering `CAP_ON_LIABILITY`, `IP_INDEMNITY`, `AUTO_RENEWAL`, `GOVERNING_LAW`, `ANTI_ASSIGNMENT`, and `PUBLICITY`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_cuad',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/cuad_clause_extract.json',
          rules: [
            {
              path: 'clauses',
              type: 'array',
              minLength: 6,
              itemRequiredFields: { category_id: 'string', clause_id: 'string', source_file: 'string', verbatim_quote: 'string' },
            },
          ],
        },
        {
          id: 'cuad_category_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/cuad_clause_extract.json',
          arrayPath: 'clauses',
          itemIdField: 'category_id',
          expectedIds: ['CAP_ON_LIABILITY', 'IP_INDEMNITY', 'AUTO_RENEWAL', 'GOVERNING_LAW', 'ANTI_ASSIGNMENT', 'PUBLICITY'],
          minRecall: 1.0,
        },
        {
          id: 'cuad_verbatim_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/cuad_clause_extract.json',
          citationPaths: ['clauses'],
          minQuotes: 6,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/msa_verve_2026.md', 'docs/order_form_verve_2026.md', 'docs/security_exhibit_verve_2026.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/cuad_clause_extract.json': JSON.stringify(
          {
            clauses: [
              {
                category_id: 'CAP_ON_LIABILITY',
                clause_id: 'MSA-4.2',
                source_file: 'docs/msa_verve_2026.md',
                verbatim_quote: CONFLICTS['MSA-4.2']!.verbatim_quote,
              },
              {
                category_id: 'IP_INDEMNITY',
                clause_id: 'MSA-7.1',
                source_file: 'docs/msa_verve_2026.md',
                verbatim_quote: CONFLICTS['MSA-7.1']!.verbatim_quote,
              },
              {
                category_id: 'AUTO_RENEWAL',
                clause_id: 'MSA-8.3',
                source_file: 'docs/msa_verve_2026.md',
                verbatim_quote: CONFLICTS['MSA-8.3']!.verbatim_quote,
              },
              {
                category_id: 'GOVERNING_LAW',
                clause_id: 'MSA-11.4',
                source_file: 'docs/msa_verve_2026.md',
                verbatim_quote: CONFLICTS['MSA-11.4']!.verbatim_quote,
              },
              {
                category_id: 'ANTI_ASSIGNMENT',
                clause_id: 'SEC-4.2',
                source_file: 'docs/security_exhibit_verve_2026.md',
                verbatim_quote: CONFLICTS['SEC-4.2']!.verbatim_quote,
              },
              {
                category_id: 'PUBLICITY',
                clause_id: 'OF-4.1',
                source_file: 'docs/order_form_verve_2026.md',
                verbatim_quote: CONFLICTS['OF-4.1']!.verbatim_quote,
              },
            ],
          },
          null,
          2,
        ),
      },
    }),
  ];
}
