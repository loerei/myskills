# Gemini Task Runtime Adapter

Applies when executing `conduct-deep-reviewing-loop` in Gemini Task. Overrides Layer 1/Layer 2 topology, subagent I/O, and trace vault storage while preserving all DAG routing, gating, cross-review, modifier (`!PA`, `!SP<N>`, `!NC`, `!BF`/`!GF`, `!NCR`, `!CRC<N>`, `!NBF`, `!REF`), and verdict invariants in `SKILL.md`, `REVIEW-HOST-GUIDE.md`, `HOW-TO-GATE.md`, and `CR-Guide.md`.

## 1. Runtime Constraints & Protocol Overrides

| Standard Protocol (`SKILL.md` / `REVIEW-HOST-GUIDE.md`) | Gemini Task Override |
| :--- | :--- |
| 3-layer topology (Layer 1 -> ephemeral Layer 2 `review_host` -> Layer 3 Reviewers) | **2-layer flattened topology:** Main Agent executes BOTH Layer 1 and Layer 2. Subagents run ONLY as Layer 3 Domain Reviewers and Cross-Reviewers (nested subagents are unsupported). |
| Custom subagent registration (`define_subagent` for `review_host` / `reviewer` with write tools) | Skip `define_subagent`. Invoke default read-only subagents directly for Layer 3 roles. |
| Shared filesystem for subagents writing `<review_dir>/reports/` and `<review_dir>/sandbox/` | **No shared VM or subagent write access:** Main Agent stages a clean source snapshot archive to `<gdrive_vault>/00-initial-context/` (passing ONLY its exact file ID, never the vault folder URL) for read-only Layer 3 inspection, or inlines small inputs directly when archiving is unavailable. Subagents return markdown reports in their final response; Main Agent writes all `<review_dir>` files and target DA mutations locally. |
| Ephemeral Layer 2 reset between rounds | Main Agent persists across rounds. At every round boundary, re-read `<review_dir>/Context.md` and `<review_dir>/host/State.md` as sole state authority; NEVER carry unverified prior-round impressions into gating or reviewer briefs. |
| External local `<trace_vault>` (`/tmp/deep-review-trace-<short_title>`) | Use Google Drive folder `<gdrive_vault>` (`deep-review-trace-<short_title>`) as the authoritative trace vault and user delivery surface. |
| `!K` / `!PK` teardown of finished `review_host` subagents | No-op (no Layer 2 subagents exist; completed Layer 3 subagents terminate automatically). On `!FPA`, stop awaiting/processing active subagents, keep `.bak.md` intact, and pause. |

## 2. Flattened Execution Loop

```mermaid
flowchart TD
    Init["Main Agent (L1+L2): Init local <review_dir>, Context.md & <gdrive_vault>/00-initial-context/"] --> Roster["Select/Load Roster & Determine DAG Tier"]
    Roster --> Dispatch["Dispatch Current Tier L3 Subagents in Parallel (Clean-Slate, Inline Inputs)"]
    Dispatch --> Collect["Collect Responses -> Write <review_dir>/reports/<Role>.md Locally"]
    Collect --> Gate["Verify Cited Local Files on Disk -> Gate per HOW-TO-GATE.md"]
    Gate --> HasFixes{"Blocking Issues /<br/>Early Suspension?"}
    HasFixes -->|"No"| NextTier{"More Active<br/>DAG Tiers?"}
    NextTier -->|"Yes"| Dispatch
    NextTier -->|"No"| Mutate["Write State.md & Analyzation.md (Zero DA Mutation)"]
    HasFixes -->|"Yes"| CR{"!NCR Active?"}
    CR -->|"No"| RunCR["Dispatch Step 4B Cross-Reviewers per REVIEW-HOST-GUIDE.md -> Gate & Incorporate"]
    CR -->|"Yes"| MutateFix["Mutate Target DA(s) Locally (+ .bak.md) -> Write State.md & Analyzation.md"]
    RunCR --> MutateFix
    MutateFix --> Sync
    Mutate --> Sync["Upload Round Artifacts to <gdrive_vault>/round-NN/ -> Purge Local Scratch"]
    Sync --> Verdict{"Verdict in<br/>State.md?"}
    Verdict -->|"ROUND_REVISION_NEEDED"| PA{"!PA Active &<br/>Budget B == 0?"}
    PA -->|"Yes"| Pause["Halt, Return <gdrive_vault> Link -> Await 'C', '<N>C', or Rollback"]
    PA -->|"No"| Roster
    Verdict -->|"ROUND_PASS"| Roster
    Verdict -->|"FINAL_PASS"| Final["Stamp Primary DA -> Upload final-verified-da/ -> Purge <review_dir> -> Return <gdrive_vault> Link"]
    Verdict -->|"PLAN_INFEASIBLE / ABORTED"| Halt["Purge <review_dir> -> Return Impasse/Failure & <gdrive_vault> Link"]
```

## 3. Layer 3 Subagent Dispatch & Collection

1. **Snapshot Archive & Inline Input Packaging:** Because Layer 3 subagents cannot write locally and do not share the Main Agent VM:
   - **Once per round (or once initially if the repo snapshot is unchanged across rounds, excluding mutated target DAs):** Main Agent builds one clean POSIX-path `.zip` covering the declared `Ownership Ceiling` (excluding VCS dirs, dependency/build/cache dirs, binary assets, secrets such as `.env`, and any review workspace/trace directories; skipping unreadable entries without aborting the loop), verifies the archive contains non-zero entries for every owned repo plus all Target DA(s) and declared `Upstream` DA(s) before uploading, and uploads it into `<gdrive_vault>/00-initial-context/`.
   - **Per subagent brief:** Pass exact `<review_dir>/Context.md` inline (plus mutated Target DA(s) or `<AuthorRole>.md` when changed since the snapshot, and `CR-Guide.md` for Cross-Reviewers), the exact snapshot archive **file ID**, and the exact relative paths inside the extracted archive for the Target DA(s), declared `Upstream` DA(s), `<Role>-REVIEWER-GUIDE.md`, and ONLY matching domain subdocuments. Instruct the subagent to download and extract the archive into its sandbox to inspect live files directly.
   - **Fallback:** For single-file/tiny targets or when archive upload is unavailable, inline the required DA(s), guides, subdocuments, and source excerpts directly.
2. **Isolation & Banned Tokens:** NEVER include `<review_dir>/host/`, sibling reviewer reports, or prior-round trace artifacts inside the snapshot archive. NEVER pass `<review_dir>/host/` contents, sibling reviewer reports, Google Drive **folder** URLs/IDs, or iteration tokens (`Round`, `Sweep`, `Targeted`, `Re-verify`, `Re-audit`, `Fix`, `Pass`, `Iteration`, `Previous round`) in subagent roles or prompts.
3. **Output Override:** Instruct each Layer 3 subagent to return the complete `<Role>.md` (or `<AuthorRole>-CR-<CrossReviewerRole>.md`) markdown report directly in its final response instead of writing to `<review_dir>/reports/` or `<review_dir>/sandbox/`.
4. **Tier & Cross-Review Batching:** Dispatch all active roles in the same DAG tier (or all Cross-Reviewers in the same wave) in parallel in one turn, then wait for all subagents in the batch to finish before gating. NEVER dispatch Tier $T+1$ before Tier $T$ clears gate, and NEVER skip Step 4B Cross-Review (including on Early Suspension) unless `!NCR` is explicitly active; honor the user's configured Wave Cap (`UNLIMITED` or `!CRC<N>`) without imposing a lower runtime cap.
5. **Local Persistence & Grounding Verification:** Write each returned report verbatim to `<review_dir>/reports/<Role>.md` (or `<AuthorRole>-CR-<CrossReviewerRole>.md`) using local file tools. Before accepting any defect or Required Fix at gate, inspect the cited local files, callers, symbols, and configs directly on disk.

## 4. Google Drive Trace Vault & Delivery

- **Vault Binding:** Create or bind Google Drive folder `<gdrive_vault>` = `deep-review-trace-<short_title>` (inside a user-specified parent Drive folder if given, otherwise My Drive root). Record the `<gdrive_vault>` URL ONLY in `<review_dir>/host/State.md` (NEVER in `Context.md`, to preserve reviewer isolation).
- **Vault Layout:**
  ```text
  deep-review-trace-<short_title>/
  ├── 00-initial-context/
  │   ├── Context.md
  │   └── da-initial/          # Unmutated target DA snapshot(s)
  ├── round-<NN>/
  │   ├── State.md
  │   ├── Analyzation.md
  │   ├── Reviewer_Choice_Rationale.md
  │   ├── reports/             # Accepted <Role>.md, Gated_Issues, Explain, CR files
  │   ├── da-pre-mutation/     # Pre-mutation .bak.md snapshot(s)
  │   └── da-post-mutation/    # Target DA snapshot(s) after round mutations
  └── final-verified-da/       # Populated on FINAL_PASS
  ```
- **Sync Points:**
  1. **Step 1 (Init):** Create `<gdrive_vault>/00-initial-context/` and upload `Context.md`, unmutated target DA(s), and (when using archive staging) the clean source snapshot `.zip`.
  2. **Step 3A (Post-Round Archive):** After applying verified DA mutations and writing `host/State.md` and `host/Analyzation.md`, create `<gdrive_vault>/round-<NN>/`, upload all round artifacts, then purge local `<review_dir>/reports/`, `<review_dir>/sandbox/`, `<review_dir>/host/trace/`, and `<review_dir>/host/Analyzation.md`.
  3. **User Delivery:** Include clickable Google Drive links to `<gdrive_vault>` (and the active `round-<NN>/` or `final-verified-da/` subfolder) in every `!PA` pause message, `FINAL_PASS` handoff, `PLAN_INFEASIBLE` report, and `ABORTED_MUTATION_FAILURE` report.

## 5. Failure Modes & Recovery

| Failure Mode | Recovery Action |
| :--- | :--- |
| Target local repo folder is not connected or write access is denied | Request folder connection before Step 1. If a write fails mid-mutation, restore all target DAs from `.bak.md`, set `ABORTED_MUTATION_FAILURE`, upload trace to `<gdrive_vault>`, purge `<review_dir>`, and halt. |
| Subagent enters `BLOCKED` state | NEVER auto-approve via follow-up message. Surface the confirmation prompt to the user and wait. |
| Subagent omits required report sections or cites unverified local symbols | Verify target files locally on disk; send at most 1 targeted follow-up to the same subagent with the verified snippet, or reject/downgrade the finding at gate per `HOW-TO-GATE.md`. |
| Google Drive folder creation or file upload fails | Preserve the round snapshot locally in a fallback archive directory outside `<review_dir>`, report the exact failed files and error to the user, and offer to retry Drive upload without discarding round state. |
| Source snapshot archive fails to build/upload, skips restricted files, fails completeness check, or cannot be extracted by a subagent | Skip unreadable entries without aborting the archive loop and record skipped paths in `Context.md`. If the post-build check misses any owned repo or Target/Upstream DA, rebuild the archive before uploading; never dispatch reviewers against an unverified archive. If upload or extraction still fails, fall back to inlining the required DA(s), guides, subdocuments, and referenced source excerpts directly in the subagent brief. |
| Context compaction occurs mid-round | Re-read `SKILL.md`, `GEMINI-TASK-GUIDE.md`, `REVIEW-HOST-GUIDE.md`, `HOW-TO-GATE.md`, `<review_dir>/Context.md`, `<review_dir>/host/State.md`, and `<review_dir>/reports/`; resume the active tier/step without starting a new round. |
