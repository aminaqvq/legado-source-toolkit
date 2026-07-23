# P1 Dependency Remediation Plan

## Current finding

`pnpm audit --prod --json` executed on 2026-07-21 reports one production high-severity advisory:

- `brace-expansion@5.0.6`, transitive path `@fastify/static → glob → minimatch → brace-expansion`
- Advisory: `GHSA-3jxr-9vmj-r5cp` / `CVE-2026-13149`
- Impact: exponential-time expansion can cause a denial of service when attacker-controlled brace patterns reach the dependency.
- Patched version: `5.0.7` or newer.

## Required follow-up

1. Create a separate dependency-change review after P1; P1 rules prohibit version changes.
2. Update the locked dependency path to a version resolving `brace-expansion >= 5.0.7`.
3. Run `pnpm install --frozen-lockfile`, `pnpm audit --prod --json`, full tests, desktop packaging, and clean-source verification again.
4. Attach the new lockfile SHA-256, SBOM, license inventory, and audit JSON to the next release evidence.

## Release effect

This finding prevents a production release PASS until the dependency update is reviewed and verified. No automatic update was performed in this P1 run.
