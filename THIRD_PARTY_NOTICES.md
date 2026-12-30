# Third-Party Notices

Harness Relay bundles offline declarative Markdown skills (`src/server/recommendedSkills.ts`) adapted from the following permissively-licensed open-source repositories. All bundled copies are frozen, security-audited snapshots with executable scripts, remote fetches, and client-specific slash-command/plugin references removed, and Harness Relay safety guardrails appended. Harness Relay never auto-upgrades bundled skills.

---

## 1. obra/superpowers (MIT License)

- **Repository**: https://github.com/obra/superpowers (commit `522986dabe61`)
- **Copyright**: Copyright (c) 2025 Jesse Vincent
- **Skills adapted**:
  - `skills/systematic-debugging/SKILL.md` → `root-cause-debug`
  - `skills/verification-before-completion/SKILL.md` → `verification-before-completion`
- **Modifications**: Flattened into single-file CLI-agnostic Markdown, removed `superpowers:` cross-skill references and broken local links, and appended Harness Relay safety rules.

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

---

## 2. anthropics/skills (Apache License 2.0)

- **Repository**: https://github.com/anthropics/skills (commit `c82f95bc9d46`)
- **License**: Apache License, Version 2.0 (`skills/frontend-design/LICENSE.txt`)
- **Skill adapted**:
  - `skills/frontend-design/SKILL.md` → `frontend-prototype`
- **Modifications**: Neutralized client-specific wording for multi-agent CLI compatibility and appended Harness Relay safety rules.

---

## 3. anthropics/knowledge-work-plugins (Apache License 2.0)

- **Repository**: https://github.com/anthropics/knowledge-work-plugins (commit `f25a35d97b8f`)
- **License**: Apache License, Version 2.0 (root `LICENSE`)
- **Skills adapted**:
  - `engineering/skills/code-review/SKILL.md` → `code-review`
  - `engineering/skills/incident-response/SKILL.md` → `incident-triage`
  - `product-management/skills/synthesize-research/SKILL.md` & `product-management/skills/write-spec/SKILL.md` → `interview-to-prd`
  - `design/skills/design-critique/SKILL.md` → `design-critique`
  - `design/skills/accessibility-review/SKILL.md` → `accessibility-review`
  - `marketing/skills/competitive-brief/SKILL.md` → `competitor-teardown`
  - `data/skills/explore-data/SKILL.md` → `data-exploration`
  - `data/skills/sql-queries/SKILL.md` → `sql-query-audit`
  - `data/skills/statistical-analysis/SKILL.md` → `metric-diagnosis`
  - `finance/skills/reconciliation/SKILL.md` → `ledger-reconciliation`
  - `finance/skills/variance-analysis/SKILL.md` → `variance-analysis`
  - `finance/skills/financial-statements/SKILL.md` → `earnings-filing-breakdown`
  - `legal/skills/review-contract/SKILL.md` → `contract-redline`
  - `legal/skills/triage-nda/SKILL.md` → `nda-triage`
  - `sales/skills/call-prep/SKILL.md` → `client-call-brief`
  - `sales/skills/call-summary/SKILL.md` → `meeting-followup`
  - `sales/skills/daily-briefing/SKILL.md` → `daily-weekly-briefing`
  - `customer-support/skills/ticket-triage/SKILL.md` → `ticket-triage-reply`
  - `human-resources/skills/interview-prep/SKILL.md` → `interview-rubric`
  - `human-resources/skills/onboarding/SKILL.md` → `employee-onboarding`
  - `human-resources/skills/performance-review/SKILL.md` → `performance-review`
- **Modifications**: Flattened into single-file CLI-agnostic Markdown, stripped Claude Cowork `~~placeholder` tokens, slash-command triggers, `.local.md`, and `CONNECTORS.md` links, added confidentiality, outbox, and pricing/policy guardrails, and appended Harness Relay safety rules.

---

## 4. coreyhaines31/marketingskills (MIT License)

- **Repository**: https://github.com/coreyhaines31/marketingskills (commit `913b9028f339`)
- **Copyright**: Copyright (c) Corey Haines
- **License**: MIT License (root `LICENSE`)
- **Skills adapted**:
  - `skills/copywriting/SKILL.md` → `copywriting`
  - `skills/copy-editing/SKILL.md` → `copy-editing`
- **Modifications**: Flattened into single-file CLI-agnostic Markdown, stripped external URLs, `.agents/` workspace assumptions, and `references/` links, standardized placeholder tokens, and appended Harness Relay safety rules.

---

## 5. gamedev-skills/awesome-gamedev-agent-skills (Apache License 2.0)

- **Repository**: https://github.com/gamedev-skills/awesome-gamedev-agent-skills (commit `70affc740b09`)
- **License**: Apache License, Version 2.0 (root `LICENSE`)
- **Skills adapted**:
  - `skills/workflows/game-docs/SKILL.md` → `game-design-doc`
  - `skills/disciplines/performance-optimization/SKILL.md` → `game-perf-profiling`
  - `skills/disciplines/shader-programming/SKILL.md` → `shader-programming`
- **Modifications**: Flattened into single-file CLI-agnostic Markdown, stripped helper script paths, cross-skill router tokens, and `references/` links, and appended Harness Relay safety rules.

---

## 6. EL4CTEO/blender-skills (MIT License)

- **Repository**: https://github.com/EL4CTEO/blender-skills (commit `164b01d081a3`)
- **Copyright**: Copyright (c) 2026 EL4CTEO
- **License**: MIT License (root `LICENSE`)
- **Skills adapted**:
  - `skills/blender-retopology-uv/SKILL.md` → `3d-retopology-uv`
  - `skills/blender-export-pipelines/SKILL.md` → `3d-asset-export-qa`
- **Modifications**: Flattened into single-file engine- and CLI-agnostic Markdown, stripped `blender-core` Python runner commands and `references/` links, and appended Harness Relay safety rules.

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

---

## 7. IxTechCrypto/kicad-skills (MIT License)

- **Repository**: https://github.com/IxTechCrypto/kicad-skills (commit `f187be5cc48a`)
- **Copyright**: Copyright (c) 2026 IxTechCrypto
- **License**: MIT License (root `LICENSE`)
- **Skill adapted**:
  - `skills/pcb-routing-best-practices/SKILL.md` → `pcb-schematic-layout-review`
- **Modifications**: Flattened into single-file EDA- and CLI-agnostic Markdown, stripped helper script references and external URLs, added schematic power/decoupling and DFM checks, and appended Harness Relay safety rules.

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

---

## 8. full-stack-skills/firmware-skills (Apache License 2.0)

- **Repository**: https://github.com/full-stack-skills/firmware-skills (commit `1bac1a62ce39`)
- **License**: Apache License, Version 2.0 (root `LICENSE`)
- **Skill adapted**:
  - `skills/fw-core/SKILL.md` → `embedded-firmware-bringup`
- **Modifications**: Flattened into single-file MCU- and CLI-agnostic Markdown, stripped external links and client-specific hooks, added explicit hardware flashing/eFuse confirmation guardrails, and appended Harness Relay safety rules.

---

## 9. adithya-s-k/manim_skill (MIT License)

- **Repository**: https://github.com/adithya-s-k/manim_skill (commit `cef045011722`)
- **Copyright**: Copyright (c) 2026 Adithya S Kolavi (adithyaskolavi@gmail.com)
- **License**: MIT License (root `LICENSE` and `skills/manimce-best-practices/LICENSE.txt`)
- **Skills adapted**:
  - `skills/manim-composer/SKILL.md` & `skills/manimce-best-practices/SKILL.md` → `manim-math-animation`
- **Modifications**: Merged the MIT-licensed scene composer and Manim Community Edition best practices into a single CLI-agnostic offline Markdown workflow, stripped `references/`, `rules/`, `examples/`, and `templates/` relative links and external URLs, strictly excluded the non-MIT (`CC BY-NC-SA 4.0`) `manimgl-best-practices` directory, and appended Harness Relay safety rules.

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

---

## 10. heygen-com/hyperframes (Apache License 2.0)

- **Repository**: https://github.com/heygen-com/hyperframes (commit `408b524f9279`)
- **License**: Apache License, Version 2.0 (root `LICENSE`)
- **Skill adapted**:
  - `skills/hyperframes/SKILL.md` → `hyperframes-video`
- **Modifications**: Flattened into a single-file offline HTML/CSS/GSAP deterministic video workflow, stripped usage-telemetry beacon commands (`events`), `npx` auto-downloads, `plugin-cli.mjs` wrapper paths, `references/` links, cross-skill slash commands, and cloud account prompts, and appended Harness Relay safety rules.

---

## 11. collaborative-agents/coco (Apache License 2.0)

- **Repository**: https://github.com/collaborative-agents/coco
- **License**: Apache License, Version 2.0 (root `LICENSE`)
- **Concepts adapted**:
  - Observer → Judge → Instant Suggestion proactive workflow and short-lived `SupportFeedback` anti-nagging suppression (`src/shared/proactive.ts`, `src/server/proactive.ts`)
- **Modifications**: Re-implemented natively in TypeScript and Electron with zero Python dependencies and zero keystroke logging; extended with a three-tier sensing cascade (MSE diff & idle/meeting/window exclusion, optional SystemOne Tier 1 pre-filter, local Ollama vision presets), Horvitz utility calibration, live-capability delegation into isolated git worktrees, and Bend 2 formal verification (`bend/proactive.bend`).
