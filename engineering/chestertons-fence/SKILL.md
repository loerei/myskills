---
name: chestertons-fence
description: Use before deleting, disabling, or weakening existing code, schemas, validation rules, or pipelines.
---

# Chesterton's Fence

Verify why an existing structure, validation rule, schema, or configuration exists BEFORE deleting, disabling, or weakening it.

## Directives

1. **Gather Evidence First**: Before proposing removal or relaxation, inspect callers/importers, tests, and git history (e.g., `git log -L <start>,<end>:<file>`, `git blame -w -C`, or `git log -S`) to trace the introducing commit (`git show <sha>`) and establish original intent, stepping back past formatting/refactor commits (`<sha>~1`) when `blame` masks the origin.
2. **Preserve Contract by Default**: While the original goal still holds, preserve its invariant (fix local/upstream defects or migrate to a parity-verified replacement); drop or relax it only when the goal is obsolete or intentionally changed and the user approves the disclosed risk.
3. **Trace Upstream First**: Verify whether runtime errors originate from invalid upstream data providers before altering downstream enforcers.
4. **Approval Gate**: Output the Intent Audit report and obtain explicit user approval BEFORE modifying or deleting code.

## Decision Matrix

| Condition | Verdict | Action |
| :--- | :--- | :--- |
| Original goal still holds (local/upstream defect, refactor, move, or replacement) | `[PRESERVE CONTRACT]` | Keep the invariant intact: fix the defect at its source or migrate dependents to a parity-verified replacement before deleting or moving the old code. |
| Original goal is obsolete or intentionally changed | `[CHANGE / REMOVE]` | Disclose remaining dependents, dropped guards, and any needed migration; proceed only after explicit user approval. |
| Intent cannot be confirmed from code, tests, or git history | `[BLOCKED: UNKNOWN INTENT]` | Do NOT delete, disable, or weaken; present findings and ask the user. |

## Audit Report Output

```markdown
**Target:** `<file-path / symbol / rule>`
- **Original Intent:** <problem solved, citing commit/code/tests>
- **Active Invariants & Dependents:** <edge cases, security/contract guards, callers/pipelines relying on it>
- **Verdict:** `[PRESERVE CONTRACT | CHANGE / REMOVE | BLOCKED: UNKNOWN INTENT]` — <concrete action, parity replacement, or disclosed risk>
```
