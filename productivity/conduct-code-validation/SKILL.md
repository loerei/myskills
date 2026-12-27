---
name: conduct-code-validation
description: Use when iteratively validating implemented code diffs against an approved specification.
---

# Conduct Code Validation

Run iterative, clean-slate subagent validation of codebase changes against an approved, immutable specification (`implementation_plan.md`, or `PRD.md` + `tickets/*.md`). The Main Agent acts as Host and Critical Gate directly, spawning one ephemeral Reviewer subagent per round.

## Architecture & Workspace Layout

```text
<repo-root>/<review_dir>/     # .scratch/code-validation-<short_title>/
├── Context.md                # [PUBLIC] Frozen spec, base ref, diffs, regimes, Required Reading, exclusions
├── diffs/                    # Sharded per-file diffs (or patch_changes.diff at root)
├── reports/
│   └── Reviewer.md           # Single consolidated validation report for the current round
└── sandbox/
    └── Reviewer/
        └── Findings.md       # Incremental defect scratchpad (purged every round)
```

| Layer | Agent | Responsibility |
| :--- | :--- | :--- |
| **Host & Gate** | Main Agent | Resolves `<review_dir>`, generates diff artifact(s), writes `Context.md` (with `## Required Reading` guides and rationale), spawns clean-slate Reviewer per round, critically evaluates `reports/Reviewer.md`, fixes codebase defects, regenerates `.diff` artifacts, manages `!PA` / `!FPA`, and purges `<review_dir>` on completion. |
| **Reviewer** | Ephemeral Subagent | Single clean-slate validator per round auditing diff, live code, and tests per [REVIEWER-CODE-VALIDATION.md](REVIEWER-CODE-VALIDATION.md) and [REVIEWER-ANTI-LAZINESS.md](REVIEWER-ANTI-LAZINESS.md). |

## Workflow

```mermaid
flowchart TD
    Init["Init <review_dir>, .diff artifact(s), & Context.md<br/>(PassCount = 0, SP = !SP or 1)"] --> Spawn["Spawn Clean-Slate Reviewer<br/>(Invariant Prompt)"]
    Spawn --> Eval{"Main Agent: Gate Evaluation<br/>of reports/Reviewer.md"}

    Eval -->|"Valid Code Fixes Needed"| Reset["Reset PassCount = 0"] --> Fix["Fix Codebase & Regenerate .diff<br/>(Never Edit Approved Spec)"]
    Fix --> CheckPA{"!PA Active?"}
    CheckPA -->|"Yes"| Pause["PAUSE: Report Fixes & Await Resume"] --> Purge["Purge reports/ & sandbox/"] --> Spawn
    CheckPA -->|"No"| Purge

    Eval -->|"STATUS: PASS"| IncPass["PassCount += 1"] --> CheckSP{"PassCount >= SP?"}
    CheckSP -->|"Yes"| Done["Purge <review_dir> & Present Verified Result"]
    CheckSP -->|"No"| CheckPA

    Eval -->|"All Points Invalid"| Excl["Record Approved Exclusions in<br/>Out-of-Scope / Non-Goals & Ask User"]
    Excl -->|"Approved"| Done
    Excl -->|"Rejected"| Reset

    FPA["!FPA Mid-Loop"] -.-> Kill["Kill Running Reviewer & Discard Feedback"] -.-> PauseStop["PAUSE: Await Instructions"]
```

### Step 1: Initialize Workspace, Diffs, and `Context.md`

1. Resolve `<short_title>` (explicit prompt slug, H1 title stripped of `Plan:`/`Spec:` prefix, or filename stem; lowercase, hyphenated, max 25 chars) and bind `<review_dir>` = `.scratch/code-validation-<short_title>`.
2. **Generate diff artifact(s)** from the base ref (`Reviewed-At-Commit` from `PRD.md` or `origin/<default-branch>`), capturing both committed and working tree edits:
   - **Standard:** Run `git diff <base-ref>` and save the untruncated patch to `<review_dir>/patch_changes.diff`.
   - **Large multi-file sharding:** Export per-file diffs into `<review_dir>/diffs/` (`git diff --name-only <base-ref>` + per-file `git diff`) and list targeted diff paths in `Context.md`.
3. Create or purge `<review_dir>/reports/` and `<review_dir>/sandbox/Reviewer/`.
4. Author `<review_dir>/Context.md` using the template below. `Context.md` MUST stay frozen during reviewer execution and MUST NOT contain leading questions, round/iteration numbers, past reviewer scores, or meta-changelogs.

```markdown
# Validation Context

## Audit Goal
Verify that 100% of the features, safety guarantees, edge-case fixes, schema definitions, `## Intent` / `## Hard Constraints` (when present), and `BROWNFIELD` parity boundaries (`## Intentional Deltas`) specified in the approved specification are accurately and completely implemented in the codebase, with zero unasked scope creep. Do NOT alter the approved specification.

## Target Artifact(s)
- Approved Specification (IMMUTABLE): `<spec_path(s)>` (`implementation_plan.md`, or `PRD.md` + `tickets/*.md`)
- Base Ref: `<Reviewed-At-Commit or origin/<default-branch>>`
- Diff Artifact(s): `<review_dir>/patch_changes.diff` (or `<review_dir>/diffs/*.diff`)
- Key Codebase & Test Files: `<code_file_paths>`

## Execution Regimes
- **Change Mode**: `BROWNFIELD | GREENFIELD`
- **Operational Continuity**: `CONTINUOUS_OPERATION | NON_CONTINUOUS_OPERATION`
- **UX/UI Regime & Form Factor** *(if UI-facing)*: `PRAGMATIC_PRODUCT_UX | STRICT_ACCESSIBILITY_COMPLIANCE` and `DESKTOP_ONLY | CROSS_DEVICE_RESPONSIVE`

## Required Reading (MUST read all listed artifacts)

| Artifact | Path | Selection Rationale |
| :--- | :--- | :--- |
| Approved Spec | `<spec_path(s)>` | Immutable source of truth for deliverables, `## Intent`, `## Hard Constraints`, `## Intentional Deltas`, and `Replaces:` lineage |
| Diff Artifact(s) | `<diff_path(s)>` | Complete delta against base ref |
| Code & Tests | `<code_file_paths>` | Live implementation, callers, and test coverage |
| Repo Rules | `AGENTS.md` | Repository conventions and verification requirements |
| Code Validation Guide | `<skill_dir>/REVIEWER-CODE-VALIDATION.md` | Reviewer discipline, immutable spec rule, and output format |
| Anti-Laziness Guide | `<skill_dir>/REVIEWER-ANTI-LAZINESS.md` | Banned placeholder, stub, and truncation patterns |
| Domain Skill(s) | `<task_domain_skill_path>` | <Why this skill governs the changed code> |

## Coverage Verification Checklist
1. **Spec Feature & Checkbox Coverage**: Every specified deliverable implemented; completed `- [x]` items match real code and passing tests.
2. **Brownfield Parity & Scope Creep Guard**: Under `BROWNFIELD`, unmentioned observable behaviors, contracts, `initial intended UXUI`, and legacy `Replaces:` / `[DELETE]` seams are preserved with zero unauthorized edits outside `INTENTIONALLY_CHANGED`.
3. **Runtime & Verification Coverage**: Acceptance criteria backed by passing automated tests, typechecks, and build checks (no skipped or tautological assertions).
4. **Safety, Edge-Case & Transactional Guarantees**: Rollback, cleanup, crash recovery, boundary checks, and cross-platform/encoding paths handled properly.
5. **Domain Standards & Validation**: API/tool schemas, validation, state machines, and `AGENTS.md` rules satisfied.

## Out-of-Scope / Non-Goals
- <Explicit exclusions and user-approved rejected findings>

## Active Modifiers
- `<e.g. !SP1, !PA, !BF, !NC>`
```

### Step 2: Spawn Clean-Slate Reviewer (Invariant Prompt)

Reuse this exact prompt template across every iteration, changing only workspace/target paths. Do NOT include tokens `Round`, `Sweep`, `Targeted`, `Re-verify`, `Re-audit`, `Fix`, `Pass`, `Iteration`, or `Previous round` in the prompt or tool metadata. NEVER pass `SKILL.md` to the Reviewer.

```text
You are the Implementation Coverage Validator for codebase verification.
Review Workspace: <review_dir>
Target Artifact(s): <spec_path(s)> and <diff_path(s)>
Domain Context: <review_dir>/Context.md
Sandbox Directory: <review_dir>/sandbox/Reviewer/
Output Path: <review_dir>/reports/Reviewer.md

Execution Sequence:
1. Read Domain Context (<review_dir>/Context.md) FIRST to identify active regimes, scope boundaries, Out-of-Scope / Non-Goals exclusions, and the full Required Reading list.
2. Read every artifact listed under `## Required Reading` in Context.md using your native file-reading tool.
3. Deep Verification: Capture findings incrementally in <review_dir>/sandbox/Reviewer/Findings.md. Inspect live callers/readers, modified files, and test runner outputs directly on disk before finalizing any defect or Required Fix (never rely on diff hunks alone or infer behavior from memory).
4. Synthesize final evaluation directly into Output Path (<review_dir>/reports/Reviewer.md) using the output schema in REVIEWER-CODE-VALIDATION.md (`STATUS: PASS` or `STATUS: REVISIONS NEEDED`), then notify the parent agent.
```

### Step 3: Critical Evaluation & Loop Control (Main Agent Gate)

1. Read `<review_dir>/reports/Reviewer.md` and evaluate every finding against the approved spec, `AGENTS.md`, empirical codebase facts, and [REVIEWER-CODE-VALIDATION.md](REVIEWER-CODE-VALIDATION.md). Reject:
   - Demands to modify the approved spec (resolve discrepancies by fixing the **codebase**)
   - Cosmetic preferences or speculative abstractions outside the spec
   - `Ungrounded Fix Proposal` lacking `Proof` or on-disk verification
   - `BROWNFIELD` drift or regime-mismatched Mobile/WCAG/Continuous-Op demands
2. **Non-Blocking Churn Guard:** Items under `Suggestions for Improvement (Optional / Non-blocking)` do NOT affect `STATUS: PASS`. Do NOT modify code or reset `PassCount` for non-blocking suggestions unless the user explicitly asks.
3. **Iterative Diff Regeneration:** After applying codebase fixes, regenerate diff artifact(s) at the same paths before spawning the next clean-slate Reviewer.
4. **Purge Between Iterations:** Delete `<review_dir>/reports/Reviewer.md` and `<review_dir>/sandbox/Reviewer/*` before spawning the next Reviewer.
5. **Finalize:** On `PassCount >= SP` (or user-approved invalid rationale), purge `<review_dir>` and present the verified result.

## Subdoc References

- **Subagent Reviewer Rubrics:** [REVIEWER-CODE-VALIDATION.md](REVIEWER-CODE-VALIDATION.md), [REVIEWER-ANTI-LAZINESS.md](REVIEWER-ANTI-LAZINESS.md).

## Modifiers

| Modifier | Timing | Action |
| :--- | :--- | :--- |
| `!SP<N>` | Start-time | Sets consecutive `STATUS: PASS` threshold `SP = N` (default: `1`). |
| `!PA` | Mid-flight | Pauses after applying valid fixes, reports edit summary, and awaits user resume before next Reviewer (skipped when `PassCount >= SP`). |
| `!FPA` | Mid-flight | Kills the active Reviewer subagent immediately, discards pending feedback, prevents edits, and pauses awaiting user instructions. |
| `!BF` / `!GF` | Start-time | Sets `Change Mode` in `Context.md` (`BROWNFIELD` default when existing codebase present; `GREENFIELD` for new repos). |
| `!NC` | Start-time | Sets `Operational Continuity: NON_CONTINUOUS_OPERATION` in `Context.md`. |
| `!A11Y` / `!MOBILE` | Start-time | Sets `UX/UI Regime: STRICT_ACCESSIBILITY_COMPLIANCE` / `Form Factor: CROSS_DEVICE_RESPONSIVE` in `Context.md`. |
