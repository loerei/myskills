---
name: zoom-out
description: Use when challenging problem framing, abstraction level, or architectural direction before or after drafting specs.
---

# Zoom Out

Challenge problem framing, abstraction level, and architectural direction against live codebase reality before committing to PRDs, tickets, or implementation plans. Strictly read-only: NEVER write PRDs, tickets, implementation plans, or source files inside this skill, even during an active `T3` session, until the user confirms a direction and explicitly requests authoring or edits.

## Workflow

1. **Deconstruct & De-Bias**:
   - Extract high-abstraction **`Intent`**: the desired outcome stripped of mechanism, file-placement, or self-limiting ceiling assumptions.
   - Extract confirmed **`Hard Constraints`**: external, regulatory, platform, compatibility, or explicit user-mandated product bounds. Flag any suspected leaf path or implementation ceiling as an **unconfirmed candidate constraint** (treat it as challengeable during Step 2 so Step 3 lets the user confirm both tracks without a wasted pass).
   - Demote any existing proposal, PRD, or problem statement into **`Current Baseline Framing`**: an unverified hypothesis to challenge or replace, NEVER a conclusion to defend.
   - Bind **`Ownership Ceiling`**: `WHOLE_REPO` by default, or `WHOLE_ORG` for locally accessible sibling repositories.
2. **Ground-Truth Discovery & Challenge**:
   - Inspect live code within `Ownership Ceiling`. When `ARCHITECT-REVIEWER-GUIDE.md` (and matching `REF-ROUTER.md` subdocuments) are installed, consult them opportunistically; otherwise reason from first principles.
   - Challenge three questions with disk evidence (ban leading framing such as "how to make X work"):
     1. Does `Intent` embed a mechanism/placement ceiling, or are candidate constraints artificial?
     2. Does `Current Baseline Framing` target the highest-leverage root problem for `Intent` (vs. downstream symptom patching, a stale/already-solved gap, a misaligned bottleneck, or eliminable self-inflicted complexity)?
     3. What genuinely distinct directions exist within `Ownership Ceiling`, including subtraction (removing a root assumption or legacy layer) or zero action if the problem is already solved?
   - **Exploration Breadth**: Default runs single-agent in-context (`0` subagents). When `!PAR` is active, read [PANEL.md](PANEL.md) and execute Step 2 via one parallel wave of clean-slate read-only subagents before synthesizing.
   - **Null Exit Hatch**: If codebase evidence shows `Current Baseline Framing` is already optimal, the problem is already solved, or the goal violates hard technical/platform bounds, state that verdict directly instead of fabricating artificial alternatives.
3. **Plain-Language Synthesis & Recommendation**:
   - Communicate causally for co-architect decision making: lead with plain cause-and-effect and system invariants, attach canonical architectural terms in parentheses only when useful, omit raw symbol/code laundry lists unless citing a specific contract under audit, and include a concise Mermaid diagram when contrasting topologies.
   - When the Null Exit Hatch triggers, deliver the grounded verdict directly and stop.
   - Otherwise, surface any flagged `Intent` ceilings or candidate constraints for confirmation, contrast ONLY genuinely distinct directions (what problem each solves, wins, tradeoffs/failure modes, and key assumptions), and close with **one blunt recommendation**.

## Failure Modes & Recovery

| Condition | Recovery Action |
| :--- | :--- |
| `!PAR` subagent fails, times out, hits quota, or returns contradictory disk citations | Disclose degraded lens coverage explicitly and verify surviving or contradictory claims directly on disk before synthesizing; NEVER fabricate missing lens output. |
| `GREENFIELD` / empty repo or unreachable `WHOLE_ORG` sibling repo | Ground analysis in declared contracts and constraints, stating unverified external boundaries explicitly. |
| Hard physical, platform, or sandbox impossibility | Report the exact constraint and empirical proof directly instead of ranking unworkable directions. |
| Invoked during an active `T3` session | Remain strictly read-only until the user confirms a direction and explicitly requests authoring or code edits. |

## Domain Terms and Tag Commands

- **`!PAR` (Parallel Clean-Slate Panel)**: Override Step 2 exploration breadth from single-agent in-context to one parallel wave of clean-slate read-only subagents per [PANEL.md](PANEL.md) (Default: `disabled (single-agent in-context)`; Timing: `Start-time`).
  - **Agent Action**: Match case-insensitively (`!par`). Read [PANEL.md](PANEL.md), dispatch one parallel wave of read-only subagents with orthogonal lenses and zero leading conclusions, verify all cited files/symbols on disk, then proceed to Step 3.
