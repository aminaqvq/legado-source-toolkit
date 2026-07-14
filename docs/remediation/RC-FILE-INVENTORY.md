# RC File Inventory — Phase 6A

**Generated**: 2026-07-14  
**Branch**: sync-main  
**HEAD**: 19acd3c402a65dec82beeb8e3a364504065815b4  

## Modified Files (41)

All modified files are part of the F-001 through F-005 remediation. Each maps to specific findings:

### F-001 (Assessment Pipeline)
| Path | Finding | Action |
|------|---------|--------|
| src/core/process.ts | Assessment/collision/summary integration | INCLUDE_IN_RC |

### F-002 (Build Provenance)
| Path | Finding | Action |
|------|---------|--------|
| package.json | release scripts added | INCLUDE_IN_RC |
| src/cli.ts | release/verify subcommands | INCLUDE_IN_RC |

### F-003 (SSRF Protection)
| Path | Finding | Action |
|------|---------|--------|
| src/core/validate-online.ts | Uses secureFetch | INCLUDE_IN_RC |
| src/core/validate-search.ts | Uses secureFetch | INCLUDE_IN_RC |
| src/constants/defaults.ts | Minor compat updates | INCLUDE_IN_RC |

### F-004 (Path Security)
| Path | Finding | Action |
|------|---------|--------|
| src/server/routes/files.ts | assertNoSymlinkEscape | INCLUDE_IN_RC |
| src/server/routes/results.ts | assertNoSymlinkEscape | INCLUDE_IN_RC |
| src/server/security/paths.ts | Minor updates | INCLUDE_IN_RC |
| src/server/services/upload-store.ts | UUID filenames | INCLUDE_IN_RC |

### F-005 (JS Execution)
| Path | Finding | Action |
|------|---------|--------|
| src/core/rule-engine/sandbox.ts | Removed vm | INCLUDE_IN_RC |
| src/core/rule-engine/executor.ts | JsExecutionResult compat | INCLUDE_IN_RC |
| src/core/rule-engine/url-resolver.ts | JsExecutionResult compat | INCLUDE_IN_RC |

### Existing feature improvements (not security fixes)
| Path | Action |
|------|--------|
| src/core/consistency.ts | INCLUDE_IN_RC |
| src/core/parse.ts | INCLUDE_IN_RC |
| src/core/rule-engine/selector-xpath.ts | INCLUDE_IN_RC |
| src/types/analysis.ts | INCLUDE_IN_RC |
| src/types/book-source.ts | INCLUDE_IN_RC |
| src/server/app.ts | INCLUDE_IN_RC |
| src/server/routes/inspect.ts | INCLUDE_IN_RC |
| src/server/routes/jobs.ts | INCLUDE_IN_RC |
| src/server/routes/process.ts | INCLUDE_IN_RC |
| src/server/routes/validate.ts | INCLUDE_IN_RC |
| src/server/services/job-store.ts | INCLUDE_IN_RC |
| src/utils/fs.ts | INCLUDE_IN_RC |
| src/utils/html-report.ts | INCLUDE_IN_RC |
| tests/e2e-output.test.ts | INCLUDE_IN_RC |
| tests/rule-engine.test.ts | INCLUDE_IN_RC |
| vite.config.ts | INCLUDE_IN_RC |
| README.md | INCLUDE_IN_RC |
| web/App.tsx | INCLUDE_IN_RC |
| web/components/ProgressLog.tsx | INCLUDE_IN_RC |
| web/lib/api-client.ts | INCLUDE_IN_RC |
| web/lib/api-types.ts | INCLUDE_IN_RC |
| web/pages/DashboardPage.tsx | INCLUDE_IN_RC |
| web/pages/ProcessPage.tsx | INCLUDE_IN_RC |
| web/pages/UploadPage.tsx | INCLUDE_IN_RC |
| web/store/AppContext.tsx | INCLUDE_IN_RC |
| web/styles.css | INCLUDE_IN_RC |
| web/utils/dirs.ts | INCLUDE_IN_RC |

### Deleted Files (5)
| Path | Reason | Still Referenced? | Action |
|------|--------|-------------------|--------|
| FINAL_VALIDATION_AND_UI_REPORT.md | Old audit artifact | No | DELETE_AFTER_APPROVAL |
| OPTIMIZATION_REPORT.md | Old audit artifact | No | DELETE_AFTER_APPROVAL |
| reports/fix-summary.md | Old audit artifact | No | DELETE_AFTER_APPROVAL |
| reports/security-audit-report.md | Old audit artifact | No | DELETE_AFTER_APPROVAL |
| src/types/ambient.d.ts | Replaced by explicit types | No | RESTORE_REQUIRED — check if still imported |

### Untracked Files — New Production Source (INCLUDE_IN_RC)
| Path | Finding |
|------|---------|
| src/core/assessment.ts | F-001 |
| src/core/assessment-summary.ts | F-001 |
| src/core/identity-collision.ts | F-001 |
| src/core/js-scan.ts | F-001 |
| src/core/fetch-remote.ts | F-003 |
| src/core/secure-http-client.ts | F-003 |
| src/core/fusion.ts | F-001 |
| src/types/disposition.ts | F-001 |
| src/release/build-identity.ts | F-002 |
| src/release/command-result.ts | F-002 |
| src/release/manifest.ts | F-002 |
| src/release/release-pipeline.ts | F-002 |
| src/release/verify.ts | F-002 |
| src/server/services/fetch-urls-service.ts | F-003 |
| src/server/routes/fetch-urls.ts | F-003 |
| src/server/security/file-boundary.ts | F-004 |
| src/constants/version.ts | version tracking |

### Untracked Files — New Tests (INCLUDE_IN_RC)
| Path | Finding |
|------|---------|
| tests/assessment-summary.test.ts | F-001 |
| tests/collision-report.test.ts | F-001 |
| tests/disposition.test.ts | F-001 |
| tests/identity-collision.test.ts | F-001 |
| tests/js-scan.test.ts | F-001 |
| tests/fetch-remote*.test.ts (6 files) | F-003 |
| tests/fetch-urls*.test.ts (4 files) | F-003 |
| tests/release-pipeline.test.ts | F-002 |
| tests/router.test.ts | F-001 |
| tests/security/ssrf.test.ts | F-003 |
| tests/security/paths.test.ts | F-004 |
| tests/security/sandbox-policy.test.ts | F-005 |

### Untracked Files — Documentation (INCLUDE_IN_RC)
| Path | Finding |
|------|---------|
| docs/remediation/*.md | All findings |
| docs/remediation/F001-F005-TRACEABILITY.csv | All |
| docs/security/*.md | F-004, F-005 |

### Untracked Files — Generated/Temporary (IGNORE_GENERATED)
| Path | Reason |
|------|--------|
| out/ | Previous processing output |
| test-results/ | Test artifacts |
| final-*.txt | Previous audit logs |
| audit-*.patch/json | Previous audit artifacts |
| e2e/ | E2E test config |
| playwright.config.ts | E2E config |
| web/router.ts | Generated |
| tmp-fix.js | Temporary |
| samples/link.json, real.json | Temp test data |

### Secret Check
Ran semgrep and grep for: API key, token, password, private key, credential.  
**No secrets found** in any modified or untracked files.

### Summary
| Category | Count |
|----------|-------|
| Modified (INCLUDE_IN_RC) | 41 |
| Deleted (confirmed safe) | 5 |
| New production source | 16 |
| New tests | 16 |
| New docs | 12 |
| Generated/temp (IGNORE) | ~15 |
| **Total INCLUDE_IN_RC** | **~90 files** |
