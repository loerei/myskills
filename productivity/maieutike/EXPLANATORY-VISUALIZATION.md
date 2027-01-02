# Explanatory Visualization

Use this guide when teaching concepts, deriving mechanisms, or exploring dynamic evolution, spatial/structural geometry, topology, or coupled/limiting parameter behavior.

## Mode Selection

Choose the lightest visual mode that makes the governing mechanism directly observable:

| What the learner must observe | Mode | Required controls / cues |
| :--- | :--- | :--- |
| Continuous time evolution, wave/signal propagation, transient decay, phase/frequency motion, or step-by-step state transitions | **Animated** (`requestAnimationFrame` loop) | Play/Pause, Reset, and time/step scrubber so the learner can freeze and inspect any instant. |
| Parameter sensitivity, geometric symmetry, boundary/limiting regimes, or before/after configuration comparisons | **Interactive Stateful** (reactive redraw) | Sliders or discrete state toggles with live neutral readouts; animate transitions smoothly only when continuity aids comprehension. |
| Fixed structural relationship or single-snapshot decomposition with no varying parameter | **Static Inline Vector** (SVG) | Clear focal accent colors contrasting the elements being compared. |

## Core Rules

1. **Interleaved Explorable Layout:** Render an interactive HTML artifact (`Canvas` or `SVG`) that weaves spoken narrative, formal expressions, and inline interactive diagrams sequentially so each stage's visual sits directly under its narrative. Never split long prose in chat from a disconnected control panel.
   - For multi-stage mechanisms, decompose construction across progressive stages (`Stage 1 -> Inline Visual 1 -> Stage 2 -> Inline Visual 2 -> ... -> Socratic Prompt`).
   - Walk through or animate deterministic causal chains whose links follow directly from established nodes all the way to their resulting baseline state; stop right before the untested perturbation, coupled constraint, or non-obvious deduction targeted by the closing prompt.
   - Accompanying chat message MUST only link to the artifact and echo the closing question (plus optional exit ramp); NEVER summarize or duplicate the artifact's narrative in chat.
2. **Visual Theme:** Use a monochrome or grayscale theme for containers and text. Reserve accent colors strictly for active focal elements being compared (e.g., opposing forces, canceling vs. reinforcing components, before vs. after states).
3. **Zero-Spoiler Design:** Expose interactive controls, visual geometry, and neutral measurements only for established premises and the deterministic baseline mechanism. Lock or omit any perturbed, coupled, or downstream state that reveals the closing prompt's answer. NEVER display target formulas, unlearned terminology, or explanatory code comments that give away the deduction.
4. **Self-Contained Math & Valid Vector Markup:**
   - Every HTML artifact containing mathematical expressions MUST be self-contained (NEVER assume external CDN scripts load inside sandboxed or offline viewers): either compile formulas locally to inline SVG (e.g., via LaTeX + `dvisvgm --no-fonts`) or bundle the math renderer inline and trigger rendering on `DOMContentLoaded`.
   - Inside `<svg>` `<text>` elements, NEVER embed HTML tags (`<sub>`, `<sup>`, `<b>`, `<br>`); use SVG-native `<tspan>` positioning (`dy`, `font-size`) so HTML parsers do not break out of the SVG namespace and drop subsequent vector elements.
