# Parallel Clean-Slate Panel (`!PAR`)

Loaded ONLY when `!PAR` is active in `zoom-out`. Replaces single-agent Step 2 exploration with **one parallel wave** of clean-slate read-only subagents (zero iteration loop, zero file writes).

## Subagent Dispatch Rules

1. **Portable Read-Only Subagents**: Spawn 2–3 read-only subagents with codebase inspection tools (e.g., built-in read-only/research agent type or equivalent read-only agent) simultaneously in one turn.
2. **Zero-Echo Prompt Hygiene**:
   - NEVER inject the parent agent's conclusions, favored direction, leading questions ("prove why A beats B"), or prior debate verdicts.
   - Supply ONLY:
     - Pure `Intent` and confirmed `Hard Constraints`
     - Unconfirmed candidate constraints explicitly marked challengeable
     - `Ownership Ceiling` and relevant codebase/artifact pointers on disk
     - `Current Baseline Framing` (if present), framed strictly as `"Unverified baseline hypothesis to challenge or replace — do NOT echo"`
     - Explicit sibling guide paths (`MUST read` instruction): when `../conduct-deep-reviewing-loop/REF-ROUTER.md` exists relative to this skill's directory, the parent agent reads it first and lists the exact resolved path to `ARCHITECT-REVIEWER-GUIDE.md` plus every matching domain subdocument for each subagent to read before auditing (never pass only the router index and hope subagents pick correctly)
     - Mandatory **Null Exit Hatch**: `"If the baseline is already optimal or no distinct viable framing exists under your lens, report 'No better alternative under this lens' rather than fabricating one."`
     - **One distinct orthogonal lens** per subagent (never identical prompts).

## Orthogonal Lenses

| Lens | When to Spawn | Discovery Mandate |
| :--- | :--- | :--- |
| **Upstream / Root-Cause** | Always | Inspect higher owned layers, shared packages, and locally accessible sibling repos in `Ownership Ceiling` to test whether the baseline patches a downstream symptom or sits at the wrong abstraction altitude. |
| **Subtraction / Minimalist** | Always | Test whether removing an assumption, retiring a legacy layer, or reusing an existing seam eliminates the problem with near-zero new machinery. |
| **Boundary / Risk** | Only when scope touches external trust boundaries, persistence/migration, multi-repo contracts, or UX/product invariants | Expose hidden invariants, contract breaks, or operational failure modes that invalidate naive directions. |

## Synthesis Gate (Before Step 3)

1. Verify every cited file path, symbol, and architectural claim directly on disk; discard unverified or hallucinated claims.
2. Deduplicate overlapping proposals across lenses and retain ONLY genuinely distinct directions.
3. If any subagent failed, timed out, hit quota, or contradicted another lens on disk facts, disclose degraded coverage and resolve disk contradictions directly before entering Step 3.
