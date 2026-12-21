# Productivity

General workflow tools, tone modifiers, review loops, and policy management skills.

## User-invoked

Reachable primarily on-demand or via explicit user slash commands / prompt triggers.

- **[batch-grill-me](./batch-grill-me/SKILL.md)** — Run grill sessions in batch across multiple topics or decision trees.
- **[be-blunt](./be-blunt/SKILL.md)** — Unvarnished, direct, zero-sycophancy technical critique mode cutting politeness padding and sugarcoating.
- **[claude-handoff](./claude-handoff/SKILL.md)** — Export conversation state specifically formatted for Claude handoff.
- **[grill-me](./grill-me/SKILL.md)** — Get relentlessly interviewed about a plan or design until every branch of the decision tree is resolved.
- **[handoff](./handoff/SKILL.md)** — Compact the current conversation into a handoff document so another agent can continue the work.
- **[loop-me](./loop-me/SKILL.md)** — Execute an interactive feedback loop with user input checkpoints.
- **[ponytail](./ponytail/SKILL.md)** — Inspect and run ponytail optimizations across workspace skills.
- **[ponytail-audit](./ponytail-audit/SKILL.md)** — Audit skill complexity and context footprint against ponytail baselines.
- **[ponytail-debt](./ponytail-debt/SKILL.md)** — Report technical debt and context sediment accumulated in skills.
- **[ponytail-gain](./ponytail-gain/SKILL.md)** — Show ponytail's measured impact as a compact scoreboard.
- **[ponytail-help](./ponytail-help/SKILL.md)** — Quick-reference card for all ponytail modes, skills, and commands.
- **[ponytail-review](./ponytail-review/SKILL.md)** — Perform multi-aspect ponytail review of skill structures.
- **[prompt-override-architecture](./prompt-override-architecture/SKILL.md)** — Diagnose system prompt adherence failures and apply targeted runtime overrides without imperative bloat.
- **[prune-branches](./prune-branches/SKILL.md)** — Audit, deep-review, and prune stale or merged Git branches locally and on remotes.
- **[request-refactor-plan](./request-refactor-plan/SKILL.md)** — Create a detailed refactor plan with tiny commits via user interview, then file it as a GitHub issue.
- **[review-upstream](./review-upstream/SKILL.md)** — Sync and review custom skill updates from upstream repositories.
- **[teach](./teach/SKILL.md)** — Teach the user a new skill or concept over multiple sessions, using the current directory as a stateful teaching workspace.
- **[watch](./watch/SKILL.md)** — Watch and analyze video content via frame extraction and transcript processing.
- **[writing-great-skills](./writing-great-skills/SKILL.md)** — Reference for writing and editing skills well: vocabulary and principles that make a skill predictable. Core SSOT: [HEURISTICS.md](./writing-great-skills/HEURISTICS.md).
- **[your-co-engineer-for-this-jet-engine-is-an-infant](./your-co-engineer-for-this-jet-engine-is-an-infant/SKILL.md)** — Explain technical architecture, design tradeoffs, and complex bugs through first-principles mechanics without jargon or fake analogies. Subdoc: [REFERENCE.md](./your-co-engineer-for-this-jet-engine-is-an-infant/REFERENCE.md).

## Model-invoked

Model- or user-reachable (equipped with rich trigger phrasing so agents can automatically select them).

- **[brave-browsing](./brave-browsing/SKILL.md)** — Configure and execute Chrome DevTools MCP server using Brave browser. Subdocs: [SETUP.md](./brave-browsing/SETUP.md) | [EXTENSION-POPUP.md](./brave-browsing/EXTENSION-POPUP.md).
- **[caveman](./caveman/SKILL.md)** — Ultra-compressed communication mode cutting token usage while preserving technical accuracy.
- **[conduct-code-validation](./conduct-code-validation/SKILL.md)** — Iterative clean-slate subagent validation of implemented code diffs against an approved, immutable specification using `Context.md` (`Required Reading` + regimes). Subdocs: [REVIEWER-CODE-VALIDATION.md](./conduct-code-validation/REVIEWER-CODE-VALIDATION.md) | [REVIEWER-ANTI-LAZINESS.md](./conduct-code-validation/REVIEWER-ANTI-LAZINESS.md).
- **[conduct-deep-reviewing-loop](./conduct-deep-reviewing-loop/SKILL.md)** — Multi-agent hierarchical review loop with 12 specialist roles, external trace vault archival, Targeted DAG routing, Snapshot Delta Backfill, and Cross-Domain Remediation Review enabled by default (`!NCR` to disable; `!PA<N>` / `<N>C` continuous budgets).
- **[conduct-reviewing-loop](./conduct-reviewing-loop/SKILL.md)** — Iterative clean-slate subagent audit for draft plans, PRDs, and design specs before coding, consolidating selected deep-review guides into one reviewer via `Context.md`.
- **[create-and-update-pr](./create-and-update-pr/SKILL.md)** — Create GitHub Pull Requests and dynamically update their descriptions to match recent commit changes.
- **[design-an-interface](./design-an-interface/SKILL.md)** — Generate multiple radically different interface designs for a module using parallel sub-agents.
- **[full-output-enforcement](./full-output-enforcement/SKILL.md)** — Overrides default LLM truncation behavior to enforce complete, unabridged output.
- **[git-guardrails-claude-code](./git-guardrails-claude-code/SKILL.md)** — Set up Claude Code hooks to block dangerous git commands before execution.
- **[grilling](./grilling/SKILL.md)** — Interview the user relentlessly about a plan, decision, or idea until every branch of the decision tree is resolved.
- **[manage-custom-skills](./manage-custom-skills/SKILL.md)** — Create, update, and distribute custom agent skills from the central repository to project workspaces.
- **[manage-global-policies](./manage-global-policies/SKILL.md)** — Create, update, or edit global policy rules for AI agents across multi-IDE platforms.
- **[pr](./pr/SKILL.md)** — Open, draft (`!DRF`), format, and sync GitHub Pull Requests according to repository guidelines.
- **[qa](./qa/SKILL.md)** — Interactive QA session where user reports bugs conversationally, and the agent files GitHub issues.
- **[review](./review/SKILL.md)** — Perform comprehensive code reviews, plan checks, and quality audits.
- **[scaffold-exercises](./scaffold-exercises/SKILL.md)** — Create exercise directory structures with sections, problems, solutions, and explainers that pass linting.
- **[to-issues](./to-issues/SKILL.md)** — Break a plan, spec, or PRD into independently-grabbable issues using tracer-bullet vertical slices.
- **[prd-and-tickets](./prd-and-tickets/SKILL.md)** — Create, reconcile, or migrate local PRDs and dependency-ordered tracer-bullet tickets with dual-layer checkboxes (`What to Build` and `Acceptance Criteria`).
- **[to-questionnaire](./to-questionnaire/SKILL.md)** — Generate structured questionnaires to solicit requirements from users.
- **[update-mcp](./update-mcp/SKILL.md)** — Update Model Context Protocol (MCP) servers from upstream git repositories, rebuild packages, and resolve file-lock conflicts.
- **[write-a-bug-report](./write-a-bug-report/SKILL.md)** — Write objective, reproduction-verified bug reports without speculation.
- **[write-a-request](./write-a-request/SKILL.md)** — Author structured, behavioral feature and change requests.
- **[write-a-skill](./write-a-skill/SKILL.md)** — Create new agent skills with proper structure, progressive disclosure, and bundled resources.
- **[write-for-ai](./write-for-ai/SKILL.md)** — Edit, deslop, or write AI-facing text (prompts, rules, tool schemas, error messages). Subdoc: [REFERENCE.md](./write-for-ai/REFERENCE.md).
- **[write-skill-dttc](./write-skill-dttc/SKILL.md)** — Audit human-in-the-loop UX friction in target skill workflows and append standardized Domain Terms and Tag Commands (DTTC). Subdoc: [REFERENCE.md](./write-skill-dttc/REFERENCE.md).
- **[write-skill-subdocs](./write-skill-subdocs/SKILL.md)** — Extract supporting material from `SKILL.md` into disclosed sub-documents using mathematical bounds and decision matrix. Core SSOT: [HEURISTICS.md](./writing-great-skills/HEURISTICS.md).
