# Gemini Task Runtime Adapter

Applies when executing `conduct-deep-reviewing-loop` in Gemini Task. Overrides Layer 1/Layer 2 topology, subagent I/O, and trace vault storage while preserving all DAG routing, gating, cross-review, modifier (`!PA`, `!SP<N>`, `!NC`, `!BF`/`!GF`, `!NCR`, `!CRC<N>`, `!NBF`, `!REF`), and verdict invariants in `SKILL.md`, `REVIEW-HOST-GUIDE.md`, `HOW-TO-GATE.md`, and `CR-Guide.md`.

## 1. Runtime Constraints & Protocol Overrides

| Standard Protocol (`SKILL.md` / `REVIEW-HOST-GUIDE.md`) | Gemini Task Override |
| :--- | :--- |
| 3-layer topology (Layer 1 -> ephemeral Layer 2 `review_host` -> Layer 3 Reviewers) | **2-layer flattened topology:** Main Agent executes BOTH Layer 1 and Layer 2. Subagents run ONLY as Layer 3 Domain Reviewers and Cross-Reviewers (nested subagents are unsupported). |
| Custom subagent registration (`define_subagent` for `review_host` / `reviewer` with write tools) | Skip `define_subagent`. Invoke default read-only subagents directly for Layer 3 roles. |
| Shared filesystem for subagents writing `<review_dir>/reports/` and `<review_dir>/sandbox/` | **No shared VM or subagent write access:** Main Agent stages one clean source snapshot `.zip` to Google Drive (passing ONLY its exact file ID, never any Drive folder URL) for read-only Layer 3 inspection, or inlines small inputs when archiving is unavailable. Subagents return markdown reports in their final response; Main Agent writes all `<review_dir>` files and target DA mutations directly on the local filesystem. |
| Ephemeral Layer 2 reset between rounds | Main Agent persists across rounds. At every round boundary **and immediately after any context compaction**, before executing the next step, re-read `SKILL.md`, `GEMINI-TASK-GUIDE.md`, `REVIEW-HOST-GUIDE.md`, `HOW-TO-GATE.md`, `CR-Guide.md`, `<review_dir>/Context.md`, `<review_dir>/host/State.md`, and `<review_dir>/reports/` as sole protocol and state authority; NEVER rely on compaction summaries or prior-round impressions for routing, gating, mutations, or reviewer briefs. Emit one exact status line at the start of each round-boundary response: `"Context has not been compacted"` OR `"Context has been compacted, I have re-read SKILL.md, GEMINI-TASK-GUIDE.md, REVIEW-HOST-GUIDE.md, HOW-TO-GATE.md"` (after actually re-reading those files). |
| External local `<trace_vault>` (`/tmp/deep-review-trace-<short_title>`) | **Local-first Trace Vault:** When a local trace directory is connected, write `<trace_vault>` directly on disk (`<local_trace_root>/deep-review-trace-<short_title>/`) and use Google Drive ONLY to stage the snapshot `.zip` for cloud subagents. Fall back to Google Drive (`<gdrive_vault>`) as the authoritative trace vault only when no local trace directory is connected. |
| `!K` / `!PK` teardown of finished `review_host` subagents | No-op (no Layer 2 subagents exist; completed Layer 3 subagents terminate automatically). On `!FPA`, stop awaiting/processing active subagents, keep `.bak.md` intact, and pause. |
| Unlimited subagents per user turn | **10 subagents per user turn:** Track `used_subagents_in_turn` (resets to `0` on every user message, including `"Refilled..."`, `"System: ..."`, or `"C"`). When a host-side watcher (`scripts/start_watcher.bat`) is confirmed running for `<queue_dir>` (default `<local_trace_root>/gemini-refill-queue/`), register this session once at Step 1 by writing `<queue_dir>/sessions/<convo_id>.json` (`{"convoId":"<convo_id>","url":"<convo_url>"}`) and **delete that file** before pausing on `!PA` or exiting on `FINAL_PASS`, `PLAN_INFEASIBLE`, or `ABORTED` (re-register on resume). Before dispatching a DAG tier or Cross-Review wave of size $B$, verify `used_subagents_in_turn + B <= 10`. If exceeded, wait for already-dispatched subagents in the current batch to finish, save state to `<review_dir>/host/State.md`, and pause cleanly: if the watcher is running, write `<queue_dir>/<convo_id>-<nonce>.json` containing `{"convoId":"<convo_id>","nonce":"<unique-id>","url":"<optional_convo_url>","message":"Refilled. Read host/State.md, re-read the Host guides, and continue."}` as the **final tool call** and end the turn immediately without further tools or subagents; otherwise end the turn, report `Used <used>/10 subagents; next batch requires <B>. Send 'C' to refill and continue.`, and (if auto-refill is requested) instruct the user to launch `scripts/start_watcher.bat` directly from Windows File Explorer or the Run dialog (`Win+R`). NEVER execute `start_watcher.bat` from the agent sandbox, and NEVER split a single DAG tier or Cross-Review wave mid-batch. For proactive connector bounces, agents MAY also drop `"action":"restart_connector"` into `<queue_dir>/<convo_id>-<nonce>.json` while local writes still work (the watcher coalesces concurrent requests into one `GeminiConnector.exe` restart and replies after settle). On `System: Connection with the user's machine is Restarting...`, keep doing non-local work or pause until the wake-up message arrives. On `System: ...wake you up...`, verify local access or resume if paused (skip if already working); once a local write succeeds after the wake, update `<queue_dir>/sessions/<convo_id>.json` with `"lastAckAt":"<ISO-8601-UTC>"` so the watcher resets its unacked-wake budget (NEVER write counter fields into `sessions/<convo_id>.json`; the watcher tracks the budget in `.connector-state.json` and stops sending wakes after 5 unacked wakes, awaiting manual intervention, a newer `lastAckAt`, or a new `refill`/`restart_connector` request). |

## 2. Flattened Execution Loop

```mermaid
flowchart TD
    Init["Main Agent (L1+L2): Init local <review_dir>, Context.md, <trace_vault>/00-initial-context/ & Drive snapshot .zip"] --> Roster["Select/Load Roster & Determine DAG Tier"]
    Roster --> Dispatch["Dispatch Current Tier L3 Subagents in Parallel (Clean-Slate, Snapshot File ID + Inline Context)"]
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
    Mutate --> Sync["Archive Round Artifacts to <trace_vault>/round-NN/ (+ Stage Next .zip to Drive if Mutated) -> Purge Local Scratch"]
    Sync --> Verdict{"Verdict in<br/>State.md?"}
    Verdict -->|"ROUND_REVISION_NEEDED"| PA{"!PA Active &<br/>Budget B == 0?"}
    PA -->|"Yes"| Pause["Halt, Return <trace_vault> Path/Link -> Await 'C', '<N>C', or Rollback"]
    PA -->|"No"| Roster
    Verdict -->|"ROUND_PASS"| Roster
    Verdict -->|"FINAL_PASS"| Final["Stamp Primary DA -> Archive final-verified-da/ -> Purge <review_dir> -> Return <trace_vault> Path/Link"]
    Verdict -->|"PLAN_INFEASIBLE / ABORTED"| Halt["Purge <review_dir> -> Return Impasse/Failure & <trace_vault> Path/Link"]
```

## 3. Layer 3 Subagent Dispatch & Collection

1. **Snapshot Archive & Inline Input Packaging:** Because Layer 3 subagents cannot write locally and do not share the Main Agent VM:
   - **Once per round (or once initially if the repo snapshot is unchanged across rounds, excluding mutated target DAs):** Main Agent builds one clean POSIX-path `.zip` covering the declared `Ownership Ceiling` (excluding VCS dirs, dependency/build/cache dirs, binary assets, secrets such as `.env`, `.bak.md`, and any review workspace/trace directories; skipping unreadable entries without aborting the loop), verifies the archive contains non-zero entries for every owned repo plus all Target DA(s) and declared `Upstream` DA(s), and uploads ONLY that `.zip` to the Google Drive staging folder (`deep-review-trace-<short_title>/00-initial-context/` or `snapshots/`).
   - **Per subagent brief:** Pass exact `<review_dir>/Context.md` inline (plus mutated Target DA(s) or `<AuthorRole>.md` when changed since the snapshot, and `CR-Guide.md` for Cross-Reviewers), the exact snapshot archive **file ID**, and the exact relative paths inside the extracted archive for the Target DA(s), declared `Upstream` DA(s), `<Role>-REVIEWER-GUIDE.md`, and ONLY matching domain subdocuments. Instruct the subagent to download and extract the archive into its sandbox to inspect live files directly.
   - **Fallback:** For single-file/tiny targets or when archive upload is unavailable, inline the required DA(s), guides, subdocuments, and source excerpts directly.
2. **Isolation & Banned Tokens:** NEVER include `<review_dir>/host/`, sibling reviewer reports, or prior-round trace artifacts inside the snapshot archive. NEVER pass `<review_dir>/host/` contents, sibling reviewer reports, Google Drive **folder** URLs/IDs, or iteration tokens (`Round`, `Sweep`, `Targeted`, `Re-verify`, `Re-audit`, `Fix`, `Pass`, `Iteration`, `Previous round`) in subagent roles or prompts.
3. **Output Override:** Instruct each Layer 3 subagent to return the complete `<Role>.md` (or `<AuthorRole>-CR-<CrossReviewerRole>.md`) markdown report directly in its final response instead of writing to `<review_dir>/reports/` or `<review_dir>/sandbox/`.
4. **Tier & Cross-Review Batching:** Dispatch all active roles in the same DAG tier (or all Cross-Reviewers in the same wave) in parallel in one turn, then wait for all subagents in the batch to finish before gating. NEVER dispatch Tier $T+1$ before Tier $T$ clears gate, and NEVER skip Step 4B Cross-Review (including on Early Suspension) unless `!NCR` is explicitly active or remediation has `Cross-Review Roles: None`; honor the user's configured Wave Cap (`UNLIMITED` or `!CRC<N>`) without imposing a lower runtime cap.
5. **Local Persistence & Grounding Verification:** Write each returned report verbatim to `<review_dir>/reports/<Role>.md` (or `<AuthorRole>-CR-<CrossReviewerRole>.md`) using local file tools. Before accepting any defect or Required Fix at gate, inspect the cited local files, callers, symbols, and configs directly on disk.

## 4. Trace Vault Storage & Delivery

| Condition | Authoritative `<trace_vault>` | Google Drive Usage |
| :--- | :--- | :--- |
| Local trace directory connected | Local folder `<local_trace_root>/deep-review-trace-<short_title>/` | Snapshot `.zip` staging ONLY (minimum required to pass a `file_id` to cloud Layer 3 subagents) |
| No local trace directory connected | Google Drive folder `deep-review-trace-<short_title>` (`<gdrive_vault>`) | Full trace vault + snapshot `.zip` staging |

- **Vault Binding:** Record the `<trace_vault>` path/URL (and any Drive staging folder ID) ONLY in `<review_dir>/host/State.md` (NEVER in `Context.md`, to preserve reviewer isolation).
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
  1. **Step 1 (Init):** Create `<trace_vault>/00-initial-context/`, save `Context.md` and unmutated target DA(s), and upload the initial clean source snapshot `.zip` to Google Drive staging.
  2. **Step 3A (Post-Round Archive):** After applying verified DA mutations and writing `host/State.md` and `host/Analyzation.md`, archive all round artifacts into `<trace_vault>/round-<NN>/` (on local disk when local trace directory is connected; on Google Drive only in cloud fallback), upload the updated snapshot `.zip` to Drive staging when Target DAs changed, then purge local `<review_dir>/reports/`, `<review_dir>/sandbox/`, `<review_dir>/host/trace/`, and `<review_dir>/host/Analyzation.md`.
  3. **User Delivery:** Include the clickable `<trace_vault>` path or Drive URL (and active `round-<NN>/` or `final-verified-da/` subfolder) in every `!PA` pause message, `FINAL_PASS` handoff, `PLAN_INFEASIBLE` report, and `ABORTED_MUTATION_FAILURE` report.

## 5. Failure Modes & Recovery

| Failure Mode | Recovery Action |
| :--- | :--- |
| Target local repo folder is not connected or write access is denied | Request folder connection before Step 1. If a write fails mid-mutation, restore all target DAs from `.bak.md`, set `ABORTED_MUTATION_FAILURE`, archive trace to `<trace_vault>`, purge `<review_dir>`, and halt. |
| Local device disconnects mid-session | Do NOT fabricate local writes. Complete any in-flight cloud subagent collection and report exact pending local mutations; resume on disk once the device reconnects. |
| Subagent enters `BLOCKED` state | NEVER auto-approve via follow-up message. Surface the confirmation prompt to the user and wait. |
| Subagent omits required report sections or cites unverified local symbols | Verify target files locally on disk; send at most 1 targeted follow-up to the same subagent with the verified snippet, or reject/downgrade the finding at gate per `HOW-TO-GATE.md`. |
| Trace vault archival fails (local disk or Google Drive) | Preserve the round snapshot in an alternate directory outside `<review_dir>`, report the exact failed paths and error to the user, and offer to retry archival without discarding round state. |
| Source snapshot archive fails to build/upload, skips restricted files, fails completeness check, or cannot be extracted by a subagent | Skip unreadable entries without aborting the archive loop and record skipped paths in `Context.md`. If the post-build check misses any owned repo or Target/Upstream DA, rebuild the archive before uploading; never dispatch reviewers against an unverified archive. If upload or extraction still fails, fall back to inlining the required DA(s), guides, subdocuments, and referenced source excerpts directly in the subagent brief. |
| Context compaction occurs mid-round | Execute the §1 post-compaction re-read rule before any action, output `"Context has been compacted, I have re-read SKILL.md, GEMINI-TASK-GUIDE.md, REVIEW-HOST-GUIDE.md, HOW-TO-GATE.md"`, then resume the active tier/step without starting a new round. |
| Next batch would exceed the 10-subagent/turn cap | Save active round and pending tier/wave to `<review_dir>/host/State.md`, fire the configured refill trigger JSON as the final tool call (if set) and end the turn immediately; otherwise ask the user to send `'C'`. On refill, reset `used_subagents_in_turn = 0`, re-read `host/State.md` and the Host guides, and dispatch the pending batch. |
