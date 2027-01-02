# Formal Visualization

Use this guide when rendering exam-style schematics, problem figures, and standardized diagrams (such as during `Node Solidification`) where learners must read authentic domain notation and symbols.

## Domain-Matched Library Routing

NEVER draw spatial, circuit, geometric, plot, or graph structures using ASCII art, prose-only topology, or raw hand-coded primitives when a domain-matched library applies. Select ONLY the library matching the active problem domain:

| Package / Library | Use when problem content touches |
| :--- | :--- |
| `circuitikz` | Electrical or electronic circuits with standard component symbols |
| `pgfplots` | Function curves, characteristic plots, or data plots |
| `tikz-3dplot` | 3D coordinate systems, spatial vectors, solid geometry, 3D mechanics |
| `tkz-euclide` | Euclidean plane constructions (circles, angles, compass-and-straightedge geometry) |
| `chemfig` | Molecular/organic structures and chemical reaction schemes |
| `tikz-feynman` | Feynman diagrams in particle or quantum physics |
| `forest` | Probability trees, decision trees, syntax or data-structure trees |
| `smartdiagram` | Compact process, cycle, or relationship diagrams |
| `tikz` | General schematics, free-body diagrams, geometric figures, graphs/networks |

## Toolchain Provisioning & Compilation

1. **Check & Install Before Fallback:** Check whether the required rendering toolchain (e.g., `pdflatex`/`lualatex` and `dvisvgm`) is available locally. If missing, install it using the environment's package manager (asking only when installation is blocked, requires elevation, or fails) instead of silently downgrading to a workaround.
2. **Fallback Boundary:** Fall back to a clean vector HTML/SVG artifact using standard domain symbols ONLY when installation is declined or impossible. NEVER fall back to ASCII art.
3. **Self-Contained Output & Visual Verification:**
   - Compile diagrams with `standalone` + `dvisvgm --pdf --no-fonts` (converting text to paths so glyphs render identically across viewers without external fonts or CDNs) and embed the resulting SVG inline in the HTML artifact (or deliver the compiled PDF directly).
   - Inspect the compiled output visually before sending to catch label collisions, clipped margins, or broken polarity/reference markers.
   - Wrap any key-value option containing `=` or `,` in braces `{...}` so option parsers do not split the value, and place paired annotations on the same element (e.g., value label vs. directional/measurement marker) on opposite sides to prevent collisions.
