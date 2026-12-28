# Test-Suite Architecture, Cohesion, and Anti-Bloat

Audits test-file cohesion, parameterized case matrices, DAMP fixture factories, helper placement altitude, contract-coupled assertions, and test-pyramid deduplication. *(Test validity, anti-tautology, schema-validated mocks, determinism, handle teardown, and brownfield parity live in [`TEST-UNIT-INTEGRATION.md`](TEST-UNIT-INTEGRATION.md).)*

## Domain Audit Checklist

### 1. Test-File Cohesion (`Split vs. Keep Together`) & Boiling-Frog Accretion
NEVER split or merge test files solely on raw line count. Decide by contract axes, fixture lifecycle, and deletion blast radius:

| Structural Signal | Required Action |
| :--- | :--- |
| **Disjoint contract axes or mock/environment lifecycles** (distinct modules, domains, or incompatible harnesses bundled in one test file) | **Split** — align sibling test files with module/contract boundaries |
| **Boiling-Frog Test Accretion** (DA appends a new feature or independent behavior axis onto an already tangled multi-concern legacy test file on disk) | **Split ($S \to B$)** — declare a `[NEW]` sibling test file and/or extract shared fixture factories in prerequisite step $S$ before adding behavior $B$ |
| **Reusable fake, harness, or factory embedded inside one spec file** (needed by 2+ test suites) | **Extract** — move to a dedicated non-test helper module at common ancestor test scope |
| **High LOC testing one cohesive contract/state machine** (sharing one lightweight builder and single axis of change) | **Keep together** — do not split purely on line count |
| **Shallow per-function fragmentation** (dozens of tiny single-case files like `parseEmpty.test.*`) | **Keep together** — preserve locality and readable suite structure |

- [ ] **Deletion & Refactor Blast-Radius Test**: Verify removing one feature deletes cleanly within one scoped test file or `describe` block without untangling shared mutable setup used by unrelated features, and refactoring an internal helper while preserving public behavior does not break unrelated test suites.

### 2. Parameterized Matrices vs. Copy-Paste Expansion
- [ ] **Table-Driven Case Matrices**: When 3+ test cases exercise the same contract flow across varying inputs, boundary values, normalization variants, or state-matrix rows, require parameterized/table-driven tests (`it.each` / `test.each`, `@pytest.mark.parametrize`, Go table-driven `t.Run`) rather than copy-pasting repetitive `test(...)` blocks with duplicated setup. Keep distinct behavioral workflows as separate named tests.

### 3. DAMP Factories & Helper Placement Altitude vs. Hub-`beforeEach` / Over-DRY DSLs
- [ ] **Local Override Factories (DAMP)**: Replace repeated inline DTO/fixture/mock construction boilerplate with small factory helpers accepting targeted overrides (`makeOrder({ status: "paid" })`) so each test displays only the fields relevant to its assertion and schema additions update one factory instead of dozens of test sites.
- [ ] **Ban Hub-`beforeEach` Traps**: Reject monolithic `beforeEach` hooks initializing 5+ shared mutable mocks or services where individual test groups use only a subset (artificially glues unrelated suites, hides arrange state, and slows test runs). Instantiate only the collaborators each test or tightly scoped group uses.
- [ ] **Ban Over-DRY Cryptic Test DSLs**: Reject multi-layer abstraction helpers or opaque flag runners (`runScenario(true, false, 3)`) that hide inputs, setup, or assertions across files; each test case MUST stay locally readable.
- [ ] **Helper Placement Altitude & Ban Cross-Test-File Imports**: Keep single-suite factories local inside that test file (never prematurely extract a shared helper for one consumer). Elevate fakes, harnesses, and schema-validated factories shared by 2+ suites to a dedicated non-test helper directory at common ancestor test scope (`test/helpers/`, `tests/fixtures/`, matching existing repo conventions verified on disk). **NEVER import helpers from another `.test.*` / `*_test.*` file** (prevents cross-suite coupling and accidental test-registration side effects).

### 4. Contract-Coupled Assertions & Test-Pyramid Deduplication
- [ ] **Assert Public Contracts, Not Incidental Internals**: Reject brittle assertions pinned to internal helper call order, non-contract log phrasing, or full snapshots of volatile fields when observable return values, persisted state, or boundary side effects verify the contract.
- [ ] **Test-Pyramid Deduplication**: Verify combinatorial input/edge-case matrices once at the lowest owning layer (pure unit/contract tests). Higher-layer integration and E2E suites MUST verify boundary wiring, persistence, and critical end-to-end flows rather than duplicating the full unit matrix.

## Concrete Anti-Patterns

### Anti-Pattern 1: Copy-Paste Test Explosion & Hub-`beforeEach` Trap

```typescript
// BAD: Global beforeEach builds 6 shared mocks most tests ignore;
// each boundary case copy-pastes 20 lines of object setup.
let db: MockDb, mailer: MockMailer, queue: MockQueue, clock: MockClock;
beforeEach(() => {
  db = createMockDb(); mailer = createMockMailer(); queue = createMockQueue(); clock = createMockClock();
});
test("rejects negative amount", () => { /* 15-line inline Order literal */ });
test("rejects zero amount", () => { /* 15-line inline Order literal */ });
test("rejects overflow amount", () => { /* 15-line inline Order literal */ });

// GOOD: Local override factory (DAMP) + parameterized matrix + minimal per-group setup
function makeOrder(overrides: Partial<OrderInput> = {}): OrderInput {
  return OrderInputSchema.parse({ id: "ord_1", amountCents: 1000, currency: "USD", ...overrides });
}

test.each([
  { label: "negative", amountCents: -1 },
  { label: "zero", amountCents: 0 },
  { label: "overflow", amountCents: Number.MAX_SAFE_INTEGER },
])("rejects $label amount", ({ amountCents }) => {
  const result = validateOrder(makeOrder({ amountCents }));
  expect(result).toEqual({ ok: false, code: "INVALID_AMOUNT" });
});
```

### Anti-Pattern 2: Cross-Test-File Helper Import & Over-DRY Opaque DSL

```typescript
// BAD: Imports fixture from another test file (pulls test registrations & cross-suite coupling)
// and hides inputs/assertions behind boolean flags.
import { makeFakeFs, runSyncCase } from "../parser/parser.test";
test("handles conflict", () => runSyncCase(true, false, "overwrite"));

// GOOD: Shared fake elevated to common ancestor non-test helper; explicit local arrange/assert
import { createInMemoryFs } from "../helpers/in-memory-fs";
test("preserves existing target when conflict policy is skip", async () => {
  const fs = createInMemoryFs({ "/dst.json": '{"v":1}' });
  const outcome = await syncFile(fs, { src: "/src.json", dst: "/dst.json", onConflict: "skip" });
  expect(outcome.status).toBe("skipped");
  expect(fs.readText("/dst.json")).toBe('{"v":1}');
});
```

### Anti-Pattern 3: Brittle Internal-Wiring Assertions & Pyramid Duplication

```typescript
// BAD: Pins internal call order and re-runs all 18 unit validation cases through Playwright E2E
expect(repo.normalizePath).toHaveBeenCalledBefore(repo.writeFile);
expect(logger.debug).toHaveBeenCalledWith("Normalized path in 2ms");

// GOOD: Unit matrix verifies all 18 normalization rules; integration/E2E asserts persisted contract once
expect(await store.save(" User/Doc.md ", payload)).toEqual({ key: "user/doc.md", saved: true });
```

## Failure Modes & Mitigations

| Failure Mode | Root Cause | Mitigation |
| :--- | :--- | :--- |
| **Unmaintainable God Test File** | DA bolts new features/axes onto an existing legacy test file or packs disjoint harnesses into one file. | Split along module/contract boundaries (`[NEW]` sibling test file) and extract shared setup in Step $S$; never split purely on LOC. |
| **Copy-Paste & Schema-Churn Cascade** | AI implementer expands every matrix row into a separate copy-pasted test with raw inline DTO literals. | Mandate parameterized/table-driven tests plus schema-validated override factories (`makeX(overrides)`). |
| **Hidden Arrange State / Brittle Suite** | Hub-`beforeEach` sets up unrelated shared mutable mocks, or opaque test DSLs hide inputs and assert internal call sequences. | Keep setup local and explicit (DAMP), ban cross-`.test.*` imports, and assert observable contracts at public boundaries. |
| **Slow Redundant CI Pyramid** | Full unit edge-case matrix is duplicated at integration and browser E2E layers. | Keep combinatorial matrices at the unit layer; scope integration/E2E to boundary wiring and critical user flows. |
