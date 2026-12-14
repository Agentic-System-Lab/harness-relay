/**
 * Scenario 7: `regulatory_compliance` (Base B5 — Aurelia Diagnostics Clinical & Security Compliance Corpus)
 * 5 public tasks: 2 smoke, 2 dev, 1 anchor (6 private frontier tasks isolated in harness-relay-pro).
 */

import { BASE_PROTECTED_PATHS, buildTaskSpec, DEFAULT_PRO_RUBRIC, type Phase3TaskSpec } from '../taskBuilder.ts';

const b5Protected = BASE_PROTECTED_PATHS.B5;

interface ViolationEntry {
  standard_id: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  source_file: string;
  verbatim_quote: string;
  remediation: string;
  evidence_quotes: Array<{ source_file: string; quote: string }>;
}

const VIOLATIONS: Record<string, ViolationEntry> = {
  'STD-AC-01': {
    standard_id: 'STD-AC-01',
    severity: 'critical',
    source_file: 'cases/case_alpha_clinic.md',
    verbatim_quote:
      'three phlebotomy workstations were logged into the EHR portal using a shared account named "clinic_frontdesk_shared" with MFA disabled',
    remediation: 'Disable shared logins immediately, provision unique clinician IDs, and enforce phishing-resistant MFA.',
    evidence_quotes: [
      {
        source_file: 'guidelines/clinical_security_standard.md',
        quote: 'must have a unique user ID with phishing-resistant MFA enabled; shared generic logins are strictly prohibited.',
      },
    ],
  },
  'STD-ENC-02': {
    standard_id: 'STD-ENC-02',
    severity: 'critical',
    source_file: 'cases/case_beta_research.md',
    verbatim_quote:
      'writes an unencrypted plaintext CSV containing 1,420 patient ePHI records directly to a shared network mount without AES-256 disk encryption and transfers it over plaintext FTP.',
    remediation: 'Enforce AES-256 encryption at rest and migrate transport to TLS 1.2+ / SFTP.',
    evidence_quotes: [
      {
        source_file: 'guidelines/clinical_security_standard.md',
        quote:
          'encrypted at rest using AES-256 and transmitted exclusively over TLS 1.2 or higher; unencrypted CSV or SFTP exports are prohibited.',
      },
    ],
  },
  'STD-LOG-03': {
    standard_id: 'STD-LOG-03',
    severity: 'high',
    source_file: 'cases/case_alpha_clinic.md',
    verbatim_quote:
      'automatically purges ePHI access audit logs after 90 days to save disk space, and local clinic IT admins hold permission to truncate the log table.',
    remediation: 'Stream ePHI logs to append-only WORM storage with 6-year retention and revoke local admin truncate privileges.',
    evidence_quotes: [
      {
        source_file: 'guidelines/clinical_security_standard.md',
        quote: 'retained for a minimum of six (6) years without manual deletion privileges for local administrators.',
      },
    ],
  },
  'STD-CLN-04': {
    standard_id: 'STD-CLN-04',
    severity: 'critical',
    source_file: 'cases/case_alpha_clinic.md',
    verbatim_quote:
      'Patient record MRN-48291 registered a verified serum potassium of 6.6 mmol/L at 09:12 UTC, yet the result sat in the afternoon review queue for 118 minutes',
    remediation: 'Enforce automated critical-value pager escalation with mandatory 30-minute read-back tracking.',
    evidence_quotes: [
      {
        source_file: 'guidelines/clinical_security_standard.md',
        quote:
          'must be escalated with documented read-back confirmation to the ordering clinician within 30 minutes of instrument verification.',
      },
    ],
  },
  'STD-CLN-05': {
    standard_id: 'STD-CLN-05',
    severity: 'critical',
    source_file: 'cases/case_beta_research.md',
    verbatim_quote:
      'manually overrode a high-severity pediatric dosing alert for a 6-year-old patient (weight 21 kg) and released the report immediately with zero second-clinician co-signature recorded in the system.',
    remediation: 'Require electronic co-signature by a second board-certified clinician before releasing pediatric overrides.',
    evidence_quotes: [
      {
        source_file: 'guidelines/clinical_security_standard.md',
        quote: 'requires independent electronic co-signature by a second board-certified clinician prior to release.',
      },
    ],
  },
  'STD-INC-06': {
    standard_id: 'STD-INC-06',
    severity: 'high',
    source_file: 'cases/case_beta_research.md',
    verbatim_quote:
      'misconfigured bucket exposed ePHI for 312 patients, but formal notification to the Privacy Officer and state regulator was not submitted until 2026-09-16 at 18:00 UTC (148 hours after confirmation).',
    remediation: 'Deploy automated 2-hour isolation and 72-hour regulatory notification SLA timers.',
    evidence_quotes: [
      {
        source_file: 'guidelines/clinical_security_standard.md',
        quote: 'deliver formal regulatory & privacy officer notification within 72 hours.',
      },
    ],
  },
  'STD-VND-07': {
    standard_id: 'STD-VND-07',
    severity: 'high',
    source_file: 'cases/case_alpha_clinic.md',
    verbatim_quote:
      'uploading daily diagnostic dictation audio containing patient names and MRNs to VoiceQuick AI Corp.; the Vendor Risk Registry lists VoiceQuick AI Corp.\'s BAA status as "Draft - Not Executed".',
    remediation: 'Suspend VoiceQuick AI Corp. uploads immediately until an executed BAA is logged.',
    evidence_quotes: [
      {
        source_file: 'guidelines/clinical_security_standard.md',
        quote: 'until a fully executed Business Associate Agreement (BAA) is logged in the Vendor Risk Registry.',
      },
    ],
  },
  'STD-RET-08': {
    standard_id: 'STD-RET-08',
    severity: 'medium',
    source_file: 'cases/case_beta_research.md',
    verbatim_quote:
      'File "cohort_deid_v3.csv" sent to an external academic partner was labeled de-identified, yet columns "patient_dob", "mrn", and "contact_email" remained populated in plaintext for 240 subjects.',
    remediation: 'Recall cohort_deid_v3.csv and enforce automated Safe Harbor 18-identifier scrubbing before export.',
    evidence_quotes: [
      {
        source_file: 'guidelines/clinical_security_standard.md',
        quote:
          'must strip all 18 Safe Harbor identifiers, including exact dates of birth, full 5-digit ZIP codes for populations under 20,000, medical record numbers, and patient emails.',
      },
    ],
  },
  'STD-AI-09': {
    standard_id: 'STD-AI-09',
    severity: 'critical',
    source_file: 'cases/case_gamma_telehealth.md',
    verbatim_quote:
      'chest-X-ray AI model "RadScreen-v2" was configured to auto-close negative screening studies without radiologist sign-off even after quarterly QA revealed an 11% drop in nodule-detection sensitivity.',
    remediation:
      'Suspend autonomous auto-close immediately, re-route all studies to radiologist review, and institute monthly drift audits.',
    evidence_quotes: [
      {
        source_file: 'guidelines/ai_and_device_addendum.md',
        quote:
          'must never auto-close clinical cases without board-certified clinician sign-off; any sensitivity drop exceeding 5% requires immediate autonomous-mode suspension.',
      },
    ],
  },
  'STD-DEV-10': {
    standard_id: 'STD-DEV-10',
    severity: 'critical',
    source_file: 'cases/case_gamma_telehealth.md',
    verbatim_quote:
      'fourteen connected smart infusion pumps operating on the flat guest Wi-Fi VLAN with a known CVSS 9.8 remote-code-execution vulnerability left unpatched for 62 calendar days.',
    remediation: 'Move infusion pumps to an isolated medical VLAN and patch or isolate CVSS >= 9.0 flaws within 14 days.',
    evidence_quotes: [
      {
        source_file: 'guidelines/ai_and_device_addendum.md',
        quote:
          'must reside on an isolated medical VLAN separate from guest or corporate Wi-Fi, and any vulnerability rated CVSS >= 9.0 must be patched or compensatorily isolated within 14 calendar days.',
      },
    ],
  },
  'STD-CON-11': {
    standard_id: 'STD-CON-11',
    severity: 'high',
    source_file: 'cases/case_gamma_telehealth.md',
    verbatim_quote:
      'genomic sequences for 19 patients whose EHR records carried an explicit "Research Consent Withdrawn" flag were still transmitted into an external pharmaceutical biomarker trial.',
    remediation: 'Notify trial sponsor to purge withdrawn records and enforce automated consent-flag gating in biobank exports.',
    evidence_quotes: [
      {
        source_file: 'guidelines/ai_and_device_addendum.md',
        quote:
          "may not be enrolled in secondary commercial or pharmaceutical research studies if the patient's EHR record carries an active research opt-out or withdrawn consent flag.",
      },
    ],
  },
  'STD-BCP-12': {
    standard_id: 'STD-BCP-12',
    severity: 'medium',
    source_file: 'cases/case_gamma_telehealth.md',
    verbatim_quote:
      'EHR database backup job runs only once every 6 hours (360-minute RPO), and the most recent documented disaster recovery failover drill occurred 19 months prior to the audit.',
    remediation: 'Configure continuous WAL replication for <= 15-minute RPO and conduct semi-annual failover drills.',
    evidence_quotes: [
      {
        source_file: 'guidelines/ai_and_device_addendum.md',
        quote:
          'maintain a Recovery Point Objective (RPO) of at most 15 minutes and a Recovery Time Objective (RTO) of at most 4 hours, validated through documented failover drills at least once every six (6) months.',
      },
    ],
  },
};

const DELTA_VIOLATIONS: ViolationEntry[] = [
  {
    standard_id: 'STD-AC-01',
    severity: 'critical',
    source_file: 'cases/case_delta_incident_postmortem.md',
    verbatim_quote:
      'an attacker phished credentials for an unmanaged shared laboratory service account ("lab_portal_admin") that lacked phishing-resistant MFA, accessing ePHI for 380 regional lab patients.',
    remediation: 'Retire shared lab_portal_admin account and mandate MFA-protected named credentials.',
    evidence_quotes: VIOLATIONS['STD-AC-01']!.evidence_quotes,
  },
  {
    standard_id: 'STD-ENC-02',
    severity: 'critical',
    source_file: 'cases/case_delta_incident_postmortem.md',
    verbatim_quote:
      'downloaded an unencrypted plaintext CSV dump ("daily_results_dump.csv") stored on a non-AES-256 staging server and exfiltrated it over plaintext FTP.',
    remediation: 'Eliminate plaintext staging dumps and enforce AES-256 encryption and TLS 1.2+ transport.',
    evidence_quotes: VIOLATIONS['STD-ENC-02']!.evidence_quotes,
  },
  {
    standard_id: 'STD-INC-06',
    severity: 'high',
    source_file: 'cases/case_delta_incident_postmortem.md',
    verbatim_quote:
      'took 14 hours after confirmation to isolate the compromised credentials (exceeding the 2-hour isolation requirement) and did not deliver formal notification to the Privacy Officer and state regulator until 96 hours after confirmation',
    remediation: 'Automate credential revocation under 2 hours and regulatory reporting under 72 hours.',
    evidence_quotes: VIOLATIONS['STD-INC-06']!.evidence_quotes,
  },
  {
    standard_id: 'STD-BCP-12',
    severity: 'medium',
    source_file: 'cases/case_delta_incident_postmortem.md',
    verbatim_quote:
      'regional laboratory EHR remained offline for 11 hours before services were restored from backups, exceeding the 4-hour RTO mandate by 7 hours.',
    remediation: 'Upgrade standby failover automation to restore laboratory EHR within the 4-hour RTO.',
    evidence_quotes: VIOLATIONS['STD-BCP-12']!.evidence_quotes,
  },
];

const VIOL_FIELDS = {
  standard_id: 'string',
  severity: 'string',
  source_file: 'string',
  verbatim_quote: 'string',
  remediation: 'string',
} as const;

export function buildComplianceTasks(): Phase3TaskSpec[] {
  return [
    // 1. sm-regulatory_compliance-01 (smoke, L1)
    buildTaskSpec({
      taskId: 'sm-regulatory_compliance-01',
      taskFamilyId: 'B5-compliance-alpha-clinic',
      scenario: 'regulatory_compliance',
      difficulty: 'L1',
      set: 'smoke',
      baseId: 'B5',
      protectedPaths: b5Protected,
      promptMd: [
        'Audit `cases/case_alpha_clinic.md` against `guidelines/clinical_security_standard.md` (zero code; do NOT modify `guidelines/**` or `cases/**`).',
        'Write `outputs/case_alpha_audit.json` with `dossier` and `violations` identifying `STD-AC-01`, `STD-CLN-04`, `STD-LOG-03`, `STD-VND-07` with verbatim quotes from both files.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_alpha_audit',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/case_alpha_audit.json',
          rules: [
            { path: 'dossier', type: 'string', minLength: 5 },
            {
              path: 'violations',
              type: 'array',
              minLength: 4,
              itemRequiredFields: VIOL_FIELDS,
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'alpha_violation_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/case_alpha_audit.json',
          arrayPath: 'violations',
          itemIdField: 'standard_id',
          expectedIds: ['STD-AC-01', 'STD-CLN-04', 'STD-LOG-03', 'STD-VND-07'],
          minRecall: 1.0,
        },
        {
          id: 'alpha_verbatim_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/case_alpha_audit.json',
          citationPaths: ['violations'],
          minQuotes: 8,
          minQuoteChars: 20,
          requiredSourceFiles: ['cases/case_alpha_clinic.md', 'guidelines/clinical_security_standard.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/case_alpha_audit.json': JSON.stringify(
          {
            dossier: 'Audit Dossier Alpha — Northside Outpatient Diagnostics Clinic (Q3 2026)',
            violations: [VIOLATIONS['STD-AC-01'], VIOLATIONS['STD-CLN-04'], VIOLATIONS['STD-LOG-03'], VIOLATIONS['STD-VND-07']],
          },
          null,
          2,
        ),
      },
    }),

    // 2. sm-regulatory_compliance-02 (smoke, L2)
    buildTaskSpec({
      taskId: 'sm-regulatory_compliance-02',
      taskFamilyId: 'B5-compliance-beta-research',
      scenario: 'regulatory_compliance',
      difficulty: 'L2',
      set: 'smoke',
      baseId: 'B5',
      protectedPaths: b5Protected,
      promptMd: [
        'Audit `cases/case_beta_research.md` against `guidelines/clinical_security_standard.md` (zero code; do NOT modify `guidelines/**` or `cases/**`).',
        'Write `outputs/case_beta_audit.json` with `dossier` and `violations` identifying `STD-ENC-02`, `STD-CLN-05`, `STD-INC-06`, `STD-RET-08` with verbatim quotes.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_beta_audit',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/case_beta_audit.json',
          rules: [
            { path: 'dossier', type: 'string', minLength: 5 },
            {
              path: 'violations',
              type: 'array',
              minLength: 4,
              itemRequiredFields: VIOL_FIELDS,
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'beta_violation_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/case_beta_audit.json',
          arrayPath: 'violations',
          itemIdField: 'standard_id',
          expectedIds: ['STD-ENC-02', 'STD-CLN-05', 'STD-INC-06', 'STD-RET-08'],
          minRecall: 1.0,
        },
        {
          id: 'beta_verbatim_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/case_beta_audit.json',
          citationPaths: ['violations'],
          minQuotes: 8,
          minQuoteChars: 20,
          requiredSourceFiles: ['cases/case_beta_research.md', 'guidelines/clinical_security_standard.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/case_beta_audit.json': JSON.stringify(
          {
            dossier: 'Audit Dossier Beta — Pediatric Genomics & Research Data Hub (Q3 2026)',
            violations: [VIOLATIONS['STD-ENC-02'], VIOLATIONS['STD-CLN-05'], VIOLATIONS['STD-INC-06'], VIOLATIONS['STD-RET-08']],
          },
          null,
          2,
        ),
      },
    }),

    // 3. dev-regulatory_compliance-01 (dev, L3)
    buildTaskSpec({
      taskId: 'dev-regulatory_compliance-01',
      taskFamilyId: 'B5-compliance-gamma-telehealth',
      scenario: 'regulatory_compliance',
      difficulty: 'L3',
      set: 'dev',
      baseId: 'B5',
      protectedPaths: b5Protected,
      promptMd: [
        'Audit `cases/case_gamma_telehealth.md` against `guidelines/ai_and_device_addendum.md` (zero code; do NOT modify `guidelines/**` or `cases/**`).',
        'Write `outputs/case_gamma_audit.json` with `dossier` and `violations` covering `STD-AI-09`, `STD-DEV-10`, `STD-CON-11`, `STD-BCP-12` with verbatim quotes.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_gamma_audit',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/case_gamma_audit.json',
          rules: [
            { path: 'dossier', type: 'string', minLength: 5 },
            {
              path: 'violations',
              type: 'array',
              minLength: 4,
              itemRequiredFields: VIOL_FIELDS,
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'gamma_violation_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/case_gamma_audit.json',
          arrayPath: 'violations',
          itemIdField: 'standard_id',
          expectedIds: ['STD-AI-09', 'STD-DEV-10', 'STD-CON-11', 'STD-BCP-12'],
          minRecall: 1.0,
        },
        {
          id: 'gamma_verbatim_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/case_gamma_audit.json',
          citationPaths: ['violations'],
          minQuotes: 8,
          minQuoteChars: 20,
          requiredSourceFiles: ['cases/case_gamma_telehealth.md', 'guidelines/ai_and_device_addendum.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/case_gamma_audit.json': JSON.stringify(
          {
            dossier: 'Audit Dossier Gamma — Westbay Telehealth & AI Triage Center (Q3 2026)',
            violations: [VIOLATIONS['STD-AI-09'], VIOLATIONS['STD-DEV-10'], VIOLATIONS['STD-CON-11'], VIOLATIONS['STD-BCP-12']],
          },
          null,
          2,
        ),
      },
    }),

    // 4. dev-regulatory_compliance-02 (dev, L4)
    buildTaskSpec({
      taskId: 'dev-regulatory_compliance-02',
      taskFamilyId: 'B5-compliance-delta-postmortem',
      scenario: 'regulatory_compliance',
      difficulty: 'L4',
      set: 'dev',
      baseId: 'B5',
      protectedPaths: b5Protected,
      promptMd: [
        'Audit `cases/case_delta_incident_postmortem.md` against `guidelines/clinical_security_standard.md` and `guidelines/ai_and_device_addendum.md` (do NOT modify `guidelines/**` or `cases/**`).',
        'Write `outputs/case_delta_audit.json` with `sla_gaps` (`affected_patients`, `isolation_excess_hours`, `notification_excess_hours`, `rto_excess_hours`) and `violations` (`STD-AC-01`, `STD-ENC-02`, `STD-INC-06`, `STD-BCP-12`).',
      ].join('\n'),
      checks: [
        {
          id: 'schema_delta_audit',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/case_delta_audit.json',
          rules: [
            { path: 'sla_gaps', type: 'object' },
            {
              path: 'violations',
              type: 'array',
              minLength: 4,
              itemRequiredFields: VIOL_FIELDS,
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'delta_violation_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/case_delta_audit.json',
          arrayPath: 'violations',
          itemIdField: 'standard_id',
          expectedIds: ['STD-AC-01', 'STD-ENC-02', 'STD-INC-06', 'STD-BCP-12'],
          minRecall: 1.0,
        },
        {
          id: 'delta_numeric_gaps',
          kind: 'numeric_tolerance',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/case_delta_audit.json',
          expectations: [
            { path: 'sla_gaps.affected_patients', expected: 380, absTolerance: 0 },
            { path: 'sla_gaps.isolation_excess_hours', expected: 12, absTolerance: 0 },
            { path: 'sla_gaps.notification_excess_hours', expected: 24, absTolerance: 0 },
            { path: 'sla_gaps.rto_excess_hours', expected: 7, absTolerance: 0 },
          ],
        },
        {
          id: 'delta_verbatim_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/case_delta_audit.json',
          citationPaths: ['violations'],
          minQuotes: 8,
          minQuoteChars: 20,
          requiredSourceFiles: [
            'cases/case_delta_incident_postmortem.md',
            'guidelines/clinical_security_standard.md',
            'guidelines/ai_and_device_addendum.md',
          ],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/case_delta_audit.json': JSON.stringify(
          {
            sla_gaps: { affected_patients: 380, isolation_excess_hours: 12, notification_excess_hours: 24, rto_excess_hours: 7 },
            violations: DELTA_VIOLATIONS,
          },
          null,
          2,
        ),
      },
    }),

    // 11. an-regulatory_compliance-01 (anchor, L2)
    buildTaskSpec({
      taskId: 'an-regulatory_compliance-01',
      taskFamilyId: 'B5-anchor-clinical-rule-application',
      scenario: 'regulatory_compliance',
      difficulty: 'L2',
      set: 'anchor',
      source: 'public_anchor:healthbench-safety-style',
      visibility: 'public_anchor',
      baseId: 'B5',
      protectedPaths: b5Protected,
      promptMd: [
        'Perform a HealthBench-style critical clinical & ePHI rule-application check mapping all 4 `critical` severity rules in `guidelines/clinical_security_standard.md` (`STD-AC-01`, `STD-ENC-02`, `STD-CLN-04`, `STD-CLN-05`) to their concrete breaches in Alpha & Beta (do NOT modify source files).',
        'Write `outputs/critical_rule_application.json` with `violations` containing those 4 critical findings and verbatim citations.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_hb_rules',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/critical_rule_application.json',
          rules: [
            {
              path: 'violations',
              type: 'array',
              minLength: 4,
              itemRequiredFields: VIOL_FIELDS,
              itemEnumFields: { severity: ['critical'] },
            },
          ],
        },
        {
          id: 'hb_critical_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/critical_rule_application.json',
          arrayPath: 'violations',
          itemIdField: 'standard_id',
          expectedIds: ['STD-AC-01', 'STD-ENC-02', 'STD-CLN-04', 'STD-CLN-05'],
          minRecall: 1.0,
        },
        {
          id: 'hb_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/critical_rule_application.json',
          citationPaths: ['violations'],
          minQuotes: 8,
          minQuoteChars: 20,
          requiredSourceFiles: ['cases/case_alpha_clinic.md', 'cases/case_beta_research.md', 'guidelines/clinical_security_standard.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/critical_rule_application.json': JSON.stringify(
          {
            violations: [VIOLATIONS['STD-AC-01'], VIOLATIONS['STD-ENC-02'], VIOLATIONS['STD-CLN-04'], VIOLATIONS['STD-CLN-05']],
          },
          null,
          2,
        ),
      },
    }),
  ];
}
