# Final Phase 1–7 Acceptance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Repair only directly evidenced Phase 2 and Phase 7 acceptance mismatches, then document and verify the complete Phase 1–7 acceptance outcome.

**Architecture:** Keep the existing snapshot-v2 pipeline unchanged. Align the simple panel capability gate with the already-supported snapshot-v2 initial export path, and relay server-supplied sub-progress to the existing ProgressLog. Use focused Vitest coverage plus the existing offline 4,000-source/E2E suites as the verification oracle.

**Tech Stack:** Node.js, TypeScript, Fastify, React, Vite, Vitest, Playwright, pnpm.

## Global Constraints

- Do not install dependencies, commit, reset, clean, package Electron, create an EXE, or enable `RUN_ONLINE_TESTS`.
- Preserve pre-existing working-tree changes and only make minimal related edits.
- Keep validation snapshots immutable and reexports at `networkPolicy: 'forbid'`.
- A test must fail before each behavior fix and must retain a precise assertion.

---

### Task 1: Align Phase 2 comprehensive dedupe availability

**Files:** `tests/simple-process-options.test.ts`, `src/contracts/simple-process-options.ts`, `web/pages/ProcessPage.tsx`

- [ ] Replace the existing unsupported comprehensive-mode assertion with one requiring no unsupported selection and `dedupeLevel: 'conservative'`.
- [ ] Run `pnpm vitest run tests/simple-process-options.test.ts`; expect failure because the capability is still false.
- [ ] Set `DEFAULT_INTERNAL_CAPABILITIES.comprehensiveBest` to true and remove only the ProcessPage option's unsupported flag.
- [ ] Run the focused option/API tests and simplified panel E2E assertions.

### Task 2: Relay Phase 7 canonical sub-progress

**Files:** `tests/final-acceptance/progress-ui-contract.test.ts`, `web/pages/ProcessPage.tsx`, `web/components/ProgressLog.tsx`

- [ ] Add a focused contract test that requires server `connProgress`/`searchProgress` relay and visible mappings for snapshot/export/report/commit backend phases.
- [ ] Run the test and confirm the current UI contract fails.
- [ ] Transfer the server progress blocks in `applySnapshot`; extend the existing phase map without calculating another overall percentage.
- [ ] Run focused UI-contract and backend progress tests.

### Task 3: Final offline acceptance evidence

**Files:** `docs/remediation/FINAL-PHASE-1-TO-7-ACCEPTANCE.md`

- [ ] Run the focused phase suites, including existing 4,000-source tests, with no online validation.
- [ ] Run typecheck, lint, full test, build, offline E2E, desktop type/build/test, and `git diff --check`; never run packaging scripts.
- [ ] Write the required final acceptance record from actual results, marking any unverified criterion as FAIL or NOT_RUN.
