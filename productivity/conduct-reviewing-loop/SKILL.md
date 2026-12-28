---
name: conduct-reviewing-loop
description: Use when iteratively auditing draft implementation plans, PRDs, or design specs before coding.
---

# Conduct Reviewing Loop

Run iterative, clean-slate subagent audits to stress-test unapproved draft plans, PRDs, RFCs, or skill specs before implementation. For post-implementation code diff validation against an approved spec, use `conduct-code-validation`. The Main Agent acts as Host and Critical Gate directly; all specialist reviewer roles are consolidated into one ephemeral Reviewer subagent per round.

## Architecture & Workspace Layout

```text
<repo-root>/<review_dir>/     # .scratch/review-<short_title>/
├── Context.md                # [PUBLIC] Frozen scope, regimes, Required Reading (guides + rationale), exclusions
├── reports/
│   └── Reviewer.md           # Single consolidated reviewer evaluation for the current round
└── sandbox/
    └── Reviewer/
        └── Findings.md       # Incremental defect scratchpad (purged every round)

/tmp/review-trace-<short_title>/  # External trace vault (outside <repo-root> to prevent prior-round leakage)
├── 00-initial-context/
│   ├── Context.md            # Frozen context snapshot
│   └── da-initial/           # Unmutated target draft(s)
├── round-<NN>/               # Zero-padded round archive (01, 02, ...)
│   ├── Reviewer.md           # Archived reports/Reviewer.md
│   ├── Findings.md           # Archived sandbox/Reviewer/Findings.md (if present)
│   ├── Gate.md               # Verdict, accepted/rejected items, and optional runtime session/subagent IDs
│   └── da-snapshot/          # Target draft(s) after round edits
└── final-verified-da/        # Verified target draft(s) on completed PASS
```

| Layer | Agent | Responsibility |
| :--- | :--- | :--- |
| **Host & Gate** | Main Agent | Resolves `<review_dir>` and `<trace_vault>`, initializes `Context.md` (with `## Required Reading` guides and selection rationale), spawns clean-slate Reviewer per round, critically evaluates `reports/Reviewer.md`, updates the draft document, archives each round to `<trace_vault>` before purging `reports/` and `sandbox/`, manages `!PA` / `!FPA`, and purges `<review_dir>` on completion. |
| **Reviewer** | Ephemeral Subagent | Single clean-slate reviewer per round consolidating all selected `<Role>-REVIEWER-GUIDE.md` domains from `../conduct-deep-reviewing-loop/`. |

## Workflow

```mermaid
flowchart TD
    Init["Init <review_dir>, <trace_vault> & Context.md<br/>(Required Reading + Regimes, Round = 1, PassCount = 0, SP = !SP or 1)"] --> Spawn["Spawn Clean-Slate Reviewer<br/>(Invariant Prompt)"]
    Spawn --> Eval{"Main Agent: Gate Evaluation<br/>of reports/Reviewer.md"}

    Eval -->|"Valid Blocking Edits"| Reset["Reset PassCount = 0"] --> Fix["Update Draft Document<br/>(Neutral Spec, No Reviewer Refs)"]
    Fix --> CheckPA{"!PA Active?"}
    CheckPA -->|"Yes"| Pause["PAUSE: Report Edits & Await Resume"] --> Purge["Archive round-NN to <trace_vault>,<br/>Round += 1, Purge reports/ & sandbox/"] --> Spawn
    CheckPA -->|"No"| Purge

    Eval -->|"STATUS: PASS"| IncPass["PassCount += 1"] --> CheckSP{"PassCount >= SP?"}
    CheckSP -->|"Yes"| Done["Archive round-NN & final-verified-da,<br/>Purge <review_dir> & Present Draft"]
    CheckSP -->|"No"| CheckPA

    Eval -->|"STATUS: INFEASIBLE"| CheckInf{"Proof Verified?"}
    CheckInf -->|"Yes"| HaltInf["Archive round-NN, Purge <review_dir> & Halt<br/>(No REVIEWED Stamp)"]
    CheckInf -->|"No (+ Valid Fixes)"| Reset
    CheckInf -->|"No (Only INFEASIBLE)"| AskInf["Halt & Show Both Sides to User"]
    AskInf -->|"User Agrees Invalid"| HaltInf
    AskInf -->|"User Confirms Premise"| RecordConst["Record Confirmed Constraint in Context.md"] --> Reset

    Eval -->|"All Points Invalid"| Excl["Record Approved Exclusions in<br/>Out-of-Scope / Non-Goals & Ask User"]
    Excl -->|"Approved"| Done
    Excl -->|"Rejected"| Reset

    FPA["!FPA Mid-Loop"] -.-> Kill["Kill Running Reviewer & Discard Feedback"] -.-> PauseStop["PAUSE: Await Instructions"]
```

### Step 1: Initialize `<review_dir>`, `<trace_vault>`, and `Context.md`

1. Resolve `<short_title>` (explicit prompt slug, H1 title stripped of `Plan:`/`Spec:` prefix, or filename stem; lowercase, hyphenated, max 25 chars). Bind `<review_dir>` = `.scratch/review-<short_title>` and `<trace_vault>` = `/tmp/review-trace-<short_title>` (physically outside `<repo-root>` so subagent searches inside `<repo-root>` cannot leak prior rounds). Initialize `Round = 1` in Main Agent state only.
2. Create or purge `<review_dir>/reports/` and `<review_dir>/sandbox/Reviewer/`. Create or purge `<trace_vault>/00-initial-context/da-initial/` and copy unmutated target draft(s) into `da-initial/`.
3. Author `<review_dir>/Context.md` using the template below, then copy it to `<trace_vault>/00-initial-context/Context.md`. Because this uses the same regime headers as `conduct-deep-reviewing-loop`, loaded `<Role>-REVIEWER-GUIDE.md` files resolve regimes directly without missing-context overrides. `Context.md` MUST stay frozen during reviewer execution and MUST NOT contain `<trace_vault>` paths, leading questions, round/iteration numbers, past reviewer scores, or meta-changelogs.

````markdown
# Review Context

## Target Artifact(s)
- Draft Artifact: `<draft_path>`
- Repository Guidelines: `AGENTS.md`

## Cross-Referenced DAs & Dependency Lineage *(omit if none)*
- `<Upstream | Downstream>` | `<Implemented | Unimplemented>` | `<path>` | `<contract boundary>`

## Execution Regimes & Baseline
- **Change Mode**: `BROWNFIELD | GREENFIELD` *(Default `BROWNFIELD` whenever an existing product codebase exists: `Intent & Explicit User Directives > Existing Product Patterns & initial intended UXUI > Guide Defaults`; existing observable behavior, contracts, and `initial intended UXUI` default to `PRESERVE` unless declared under `INTENTIONALLY_CHANGED`)*
- **Baseline Commit**: `<git rev-parse HEAD>`
- **Reviewed Scope**: `<target paths / source directories>`
- **Operational Continuity**: `CONTINUOUS_OPERATION | NON_CONTINUOUS_OPERATION | NON_CONTINUOUS_INTERMEDIATE` *(If `NON_CONTINUOUS_OPERATION`: end-to-end runtime operation is required only at terminal cutover, not between intermediate tickets; temporary cross-ticket bridges/shims are prohibited, and existing persisted data MUST migrate cleanly V1 -> V2 at cutover)*
- **UX/UI Regime & Form Factor** *(if UI-facing)*: `PRAGMATIC_PRODUCT_UX | STRICT_ACCESSIBILITY_COMPLIANCE` and `DESKTOP_ONLY | CROSS_DEVICE_RESPONSIVE`

## Ownership Ceiling & Solution Authority
- **Ownership Ceiling**: `WHOLE_REPO` *(default; or `WHOLE_ORG` listing locally accessible sibling repository paths for polyrepo work; narrow only when user criteria restrict editable layers)*
- **Intent (Immutable)**: <If DA has `## Intent`, cite `See <da_path> §Intent` (+ invocation override if any); otherwise extract high-level desired outcome without mechanism choices>
- **Hard Constraints (Immutable)**: <If DA has `## Hard Constraints`, cite `See <da_path> §Hard Constraints` (+ invocation override if any); if DA has `## Intent` and `## Problem Framing` without `## Hard Constraints`, write `None`; otherwise list only explicit non-negotiable external, platform, compatibility, or user-mandated constraints>
- **Problem Framing, Draft Solution, Placement & Title (Mutable)**: <Reviewer may reframe the assumed problem or replace the draft's mechanism, target layer, or title within `Ownership Ceiling` whenever live disk evidence proves a cleaner root path to the declared `Intent`>

## Required Reading (MUST read all listed artifacts)

| Artifact | Path | Selection Rationale |
| :--- | :--- | :--- |
| Target Draft | `<draft_path>` | Artifact under audit |
| Repo Rules | `AGENTS.md` | Repository conventions, tier boundaries, and plan format |
| Subdoc Router | `../conduct-deep-reviewing-loop/REF-ROUTER.md` | Routes matching domain subdocuments for selected guides |
| Reviewer Guide(s) | `../conduct-deep-reviewing-loop/<Role>-REVIEWER-GUIDE.md` | <Why this domain role applies to this draft> |
| Domain Skill(s) | `<task_domain_skill_path>` | <Why this skill governs the target artifact> |

<!-- Conditional Domain Scope Sections (include ONLY for guides listed in Required Reading above; use exact headings and enum values from ../conduct-deep-reviewing-loop/SKILL.md Step 1 so each guide's routing table loads the matching subdocuments and skips out-of-regime rules):
- If `DATA-MIGRATION-REVIEWER-GUIDE.md` is listed -> add `## Data Storage & Migration Scope` (`Persistence Status: TOUCHES_PERSISTENCE`, `Storage Archetype`, engine, target seams)
- If `DATA-SCIENCE-REVIEWER-GUIDE.md` is listed -> add `## Data Science & ML Modeling Scope` (`ML Status: TOUCHES_DATA_SCIENCE`, `Objective Regime`, `Active Subsystems`, `DA Constraints`)
- If `OBSERVABILITY-REVIEWER-GUIDE.md` is listed -> add `## Observability Scope & Monitoring Archetype` (`Observability Status: TOUCHES_OBSERVABILITY`, `Primary Archetype`, diagnostic sinks/privacy)
- If `SECURITY-REVIEWER-GUIDE.md` is listed -> add `## Security Scope & Threat Model Tier` (`Security Status: TOUCHES_SECURITY_BOUNDARY`, `Primary Archetype`, trust boundaries/vectors)
-->

## Task Audit Checklist
1. **User Requirements**: <Synthesized feature requirements and constraints>
2. **Architecture & Repo Rules**: <Key invariants from `AGENTS.md` and referenced skills>
3. **Domain & Edge-Case Completeness**: <Error paths, boundary validation, and safety criteria>
4. **Plan / Spec Structure**: Verify `AGENTS.md` plan layout (`- [ ]` on file entries/test commands; no standalone execution-steps section) for implementation plans, or `prd-and-tickets` structure (`Change Mode`, `## Intent`, optional `## Hard Constraints`, `## Problem Framing`, `## Intentional Deltas`, `- [ ] N. **Title**:` + indented `- **Files:**`, and `Replaces:` on legacy replacements) for PRDs/tickets.
5. **Coverage Completeness**: Verify proposed edits, schema changes, and edge cases map to concrete verification checks.

## Out-of-Scope / Non-Goals
- <Explicit exclusions and user-approved rejected findings>

## Active Modifiers
- `<e.g. !SP1, !PA, !BF, !NC>`

## Output Format (Consolidated Single Reviewer)
Ignore `host/`, `Gate Response Protocol`, and `Cross-Review` sections inside deep-review guides. Write `<review_dir>/reports/Reviewer.md` using this exact format (`STATUS: PASS`, `STATUS: REVISIONS NEEDED`, or `STATUS: INFEASIBLE` strictly for hard physical/platform/sandbox/mathematical impossibility or an already-solved/non-existent problem on live disk). MUST include `### Zoom-Out, Problem Framing & Layer Placement` **before** `### Blocking Issues` (`REFRAME_PROPOSED` MUST set `STATUS: REVISIONS NEEDED` with a grounded Blocking Issue; `INVALID_PREMISE` MUST set `STATUS: INFEASIBLE`; a downstream hard impossibility may also set `STATUS: INFEASIBLE` while `Problem Framing Verdict` is `KEEP`), and MUST include one subsection per `<Role>-REVIEWER-GUIDE.md` listed in `## Required Reading` (never silently omit a category):

```markdown
### Review Evaluation

- **Status**: `STATUS: PASS`, `STATUS: REVISIONS NEEDED`, or `STATUS: INFEASIBLE`

### Zoom-Out, Problem Framing & Layer Placement
- **Ownership Ceiling Checked**: `<shared packages, core layers, or sibling repos inspected>`
- **Problem Framing Verdict**: `KEEP`, `REFRAME_PROPOSED`, or `INVALID_PREMISE` *(justify whether the framed problem is the right root problem for declared `Intent`)*
- **Placement Verdict**: `KEEP` or `OVERRIDE_PROPOSED` *(explain whether the draft's split/layer/upstream contract is cohesive and optimal, or cite the higher owned layer that should own it)*

<!-- Include ONLY when Status is STATUS: INFEASIBLE -->
### Infeasibility / Invalid Premise
- **Infeasibility Proof**: <Empirical codebase/platform evidence of hard impossibility OR proof that the target problem is already solved / non-existent>
- **Alternative Architectural Paths**: <Viable pivot options or recommendation to retire the spec>

### Blocking Issues (Grouped by Selected Reviewer Guide):

#### <Guide / Domain Name>
*(List all blocking issues for this domain, OR write `No blocking issues. Checked: <files, packages, callers, or branches inspected>.`)*
1. **[Issue Title]**: <Concrete flaw, gap, or broken requirement>
   - **Target Section**: `<Section Name / Draft Path>`
   - **Proof**: `Evidence:` <verified `path:line`/config/runtime proof on disk> | `Placement & Impact:` <Local-only or cross-module/upstream placement impact>
   - **Required Edit**: <Exact modification to be made to the draft document>

### Suggestions for Improvement (Optional / Non-blocking):
- <Optional polish that does NOT block PASS status>
```
````

**Checklist When Populating `Context.md`:**
- [ ] `Intent`, `Hard Constraints`, and `Out-of-Scope / Non-Goals` explicitly stated
- [ ] `Execution Regimes` match prompt and repo archetype
- [ ] Matching `<Role>-REVIEWER-GUIDE.md` files listed with concrete `Selection Rationale` (consolidate applicable roles; omit irrelevant ones)
- [ ] Task-specific domain skills listed
- [ ] Neutral draft check: no past reviewer references, meta-changelogs, or anchoring tags
- [ ] No hardcoded env values, magic numbers, or fixed pixel layouts
- [ ] Surgical changes, boundary validation, rollback/recovery, and empirical verification plan checked
- [ ] Plan/PRD structure verified (`AGENTS.md` layout or `prd-and-tickets` structure)

### Step 2: Spawn Clean-Slate Reviewer (Invariant Prompt)

Reuse this exact prompt template across every iteration, changing only workspace/target paths. Do NOT include tokens `Round`, `Sweep`, `Targeted`, `Re-verify`, `Re-audit`, `Fix`, `Pass`, `Iteration`, or `Previous round` in the prompt or tool metadata. NEVER pass `SKILL.md` to the Reviewer.

```text
You are the Consolidated Reviewer for <Artifact Type> design audit.
Review Workspace: <review_dir>
Target Artifact(s): <draft_path(s)>
Domain Context: <review_dir>/Context.md
Sandbox Directory: <review_dir>/sandbox/Reviewer/
Output Path: <review_dir>/reports/Reviewer.md

Execution Sequence:
1. Read Domain Context (<review_dir>/Context.md) FIRST to identify active regimes, scope boundaries, Out-of-Scope / Non-Goals exclusions, and the full Required Reading list.
2. Read every artifact listed under `## Required Reading` in Context.md using your native file-reading tool.
3. Selective Subdoc Loading: Cross-reference each loaded `<Role>-REVIEWER-GUIDE.md` Routing Table with Context.md and Target Artifact(s). Read ONLY subguides whose trigger conditions match.
4. Zoom-Out, Problem Framing & Per-Category Deep Audit: FIRST validate `Problem Framing` against immutable `Intent` and `Hard Constraints` and inspect `Ownership Ceiling` (shared packages, core layers, and locally accessible sibling repositories on disk to check whether the right root problem or split belongs at a higher owned layer; use `STATUS: INFEASIBLE` strictly for verified hard impossibility or an already-solved/non-existent problem on live disk) and record that verdict in `Findings.md` before hunting local bugs. Next, audit every `<Role>-REVIEWER-GUIDE.md` listed in `## Required Reading` one category at a time, capturing findings and checked files/branches per category in <review_dir>/sandbox/Reviewer/Findings.md. Inspect live callers/readers, CSS/tokens, fixtures, and runner/bundler configs directly on disk before finalizing any defect or Required Edit (never infer keys, paths, or behavior from memory). Ignore `host/`, `Gate Response Protocol`, and `Cross-Review` sections inside deep-review guides.
5. Synthesize final evaluation directly into Output Path (<review_dir>/reports/Reviewer.md) using the output schema in Context.md (`STATUS: PASS`, `STATUS: REVISIONS NEEDED`, or `STATUS: INFEASIBLE`). Fill `### Zoom-Out, Problem Framing & Layer Placement` AND every selected guide category explicitly (no silent skips: write `No blocking issues. Checked: ...` for clean domains), then notify the parent agent.
```

### Step 3: Critical Evaluation & Loop Control (Main Agent Gate)

1. Read `<review_dir>/reports/Reviewer.md` and evaluate every finding against YAGNI, empirical codebase facts, `AGENTS.md`, and rejection criteria in `../conduct-deep-reviewing-loop/HOW-TO-GATE.md`.
   - **On `STATUS: INFEASIBLE`**: Verify `Infeasibility Proof` directly on disk. If verified, archive Round `<NN>` to `<trace_vault>`, purge `<review_dir>`, do NOT stamp `REVIEWED`, present `Infeasibility Proof`, `Alternative Architectural Paths`, and `<trace_vault>/` to the user, and halt. If ungrounded AND valid fixable Blocking Issues also exist, discard the ungrounded `INFEASIBLE`, apply the valid fixes, reset `PassCount = 0`, archive Round `<NN>`, purge reports/sandbox, and spawn the next Reviewer. If ONLY an ungrounded `STATUS: INFEASIBLE` remains, HALT and present both the Reviewer's `Infeasibility Proof` and Main Agent's verified counter-evidence to the user (NEVER unilaterally dismiss `INFEASIBLE` or stamp `REVIEWED`): if the user agrees the premise is invalid, archive Round `<NN>`, purge `<review_dir>`, and stop without stamping `REVIEWED`; if the user confirms the premise/constraint holds, record that user-confirmed constraint under `Hard Constraints` or `Out-of-Scope / Non-Goals` in `Context.md`, reset `PassCount = 0`, archive Round `<NN>`, purge reports/sandbox, and spawn the next Reviewer.
   - Reject:
     - `Spec-Induced Regression` overriding `BROWNFIELD` observable patterns or `initial intended UXUI` without `INTENTIONALLY_CHANGED`
     - `Ungrounded Fix Proposal` or `Ungrounded Infeasibility Claim` lacking `Proof` or on-disk verification of APIs/CSS/keys/runner paths
     - `Speculative Over-Engineering` (incl. unauthorized rewrites of immutable `Intent` / `Hard Constraints`)
     - Regime-mismatched Mobile/WCAG/Continuous-Op demands
2. **Non-Blocking Churn Guard:** Items under `Suggestions for Improvement (Optional / Non-blocking)` do NOT affect `STATUS: PASS`. Do NOT edit the draft or reset `PassCount` for non-blocking suggestions unless the user explicitly asks; on completion, summarize any `[Product / Scope Advisory]` items briefly to the user.
3. **Clean & Neutral Artifact Rule (Anti-Anchoring):** Integrate draft edits seamlessly as native specifications with zero reviewer references, reviewer-based version tags, or meta-changelogs.
   - **BAD:** `# Plan v4 (Per Reviewer #3 Feedback)` / `Fixes edgecase A pointed out by Reviewer #3 by...`
   - **GOOD:** `# Comprehensive Feature Upgrade Plan` / `Normalizes effectiveText using cleanText || media.url to ensure unique pairKey generation for media-only messages.`
4. **Stamp Verified PRDs:** On `PassCount >= SP` for a `PRD.md` (or plan with header metadata), stamp `Review Status: REVIEWED` and `Reviewed-At-Commit: <git rev-parse HEAD>`.
5. **Archive Round & Purge Between Iterations:** Before deleting `<review_dir>/reports/Reviewer.md` and `<review_dir>/sandbox/Reviewer/*` (or purging `<review_dir>` on halt/completion), archive Round `<NN>` (zero-padded 2 digits: `01`, `02`, ...) into `<trace_vault>/round-<NN>/`:
   - Copy `<review_dir>/reports/Reviewer.md` and `<review_dir>/sandbox/Reviewer/Findings.md` (if present).
   - Copy current target draft(s) into `da-snapshot/`.
   - Write `Gate.md` recording verdict, accepted edits, rejected items with rationale, and (when exposed by the host runtime) session/subagent IDs for external cost/token correlation.
   - If archiving fails (e.g., unwritable `/tmp`), stop and report the error before deleting `<review_dir>/reports/` or `<review_dir>/sandbox/`. On continuing loops, delete `reports/Reviewer.md` and `sandbox/Reviewer/*`, increment `Round += 1`, and spawn the next Reviewer.
6. **Finalize:** On `PassCount >= SP` (or user-approved invalid rationale), archive the final round into `<trace_vault>/round-<NN>/`, copy verified target draft(s) into `<trace_vault>/final-verified-da/` (on `PASS`), purge `<review_dir>`, and present the verified draft along with `<trace_vault>/`.

## Modifiers

| Modifier | Timing | Action |
| :--- | :--- | :--- |
| `!SP<N>` | Start-time | Sets consecutive `STATUS: PASS` threshold `SP = N` (default: `1`). |
| `!PA` | Mid-flight | Pauses after applying valid fixes, reports edit summary, and awaits user resume before next Reviewer (skipped when `PassCount >= SP`). |
| `!FPA` | Mid-flight | Kills the active Reviewer subagent immediately, discards pending feedback, prevents edits, and pauses awaiting user instructions. |
| `!BF` / `!GF` | Start-time | Sets `Change Mode` in `Context.md` (`BROWNFIELD` default when existing codebase present; `GREENFIELD` for new repos). |
| `!NC` | Start-time | Sets `Operational Continuity: NON_CONTINUOUS_OPERATION` in `Context.md`. |
| `!NC0` / `!NCI` | Start-time | Sets `Operational Continuity: NON_CONTINUOUS_INTERMEDIATE` in `Context.md`. |
| `!A11Y` / `!MOBILE` | Start-time | Sets `UX/UI Regime: STRICT_ACCESSIBILITY_COMPLIANCE` / `Form Factor: CROSS_DEVICE_RESPONSIVE` in `Context.md`. |
