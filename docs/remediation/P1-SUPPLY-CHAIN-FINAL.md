# P1 Supply-chain Final

development-only artifacts 位于 `reports/p1-final/development-artifacts/`：provenance、release manifest、test attestation、source manifest、package content manifest、checksums、CycloneDX SBOM、license inventory、dependency tree、install scripts、native dependency inventory 与 audit summary。

本轮 SBOM：CycloneDX 1.5，583 components；license inventory 中 2 个 component 未声明 license；86 个 install lifecycle script；6 个 native/binary-marked component。所有结果仅描述 dirty development build，不能作为 trusted formal release。

`pnpm audit --prod --json` 成功查询当前 registry，但报告 1 个 high finding：`brace-expansion@5.0.6`（`GHSA-3jxr-9vmj-r5cp` / `CVE-2026-13149`），位于 `@fastify/static → glob → minimatch` 路径。版本变更受 P1 授权禁止，因此未自动升级；详细修复计划见 `P1-DEPENDENCY-REMEDIATION-PLAN.md`。

secret scan 对最终 development artifacts 的具体 credential signatures 返回 0；普通依赖 metadata 中的单词 `Cookie` 不被视为 credential 泄露。

## Continuation verification

未重新生成 SBOM、provenance、manifest 或 attestation。已直接复核现有 `sbom.cdx.json`：CycloneDX 1.5、583 components、每个 component 均有 SHA-256；581 个 component 声明 license，`transport` 与 `benchmarks` 两项未声明 license。已将 `checksums-sha256.txt` 的五项 release artifact 哈希与当前 `release/` 文件逐项核对，结果无 mismatch。

现有 provenance/manifest/attestation 的 required fields 均可读，但 provenance 明确标记 `trustedRelease=false`、`dirtyWorktree=true`、`signed=false`。因此 FINAL-08 为 `PASS`（development evidence 完整且例外公开），FINAL-09 仍为 `BLOCKED_BY_USER_COMMIT`，不得提升为 trusted formal release。

## FINAL-09 production audit remediation — 2026-07-21

未升级 Fastify、未替换 `@fastify/static`、未重新生成 SBOM/provenance。已在现有 `pnpm.overrides` 精确固定 `brace-expansion` 为 `5.0.7`，并运行 `pnpm install` 更新 lockfile。修复前 production 链为 `@fastify/static@9.3.0 → glob@13.0.6 → minimatch@10.2.5 → brace-expansion@5.0.6`；修复后 `pnpm list --prod --depth Infinity brace-expansion` 确认同一 production 链使用 `brace-expansion@5.0.7`。

`pnpm audit --prod --json` 的真实输出保存于 `reports/p1-final/pnpm-audit-prod-final-09.json`：`high=0`、`critical=0`、无 advisories。`FINAL-09 = PASS`（仅指 production audit；现有 provenance 的 dirty/untrusted/unsigned 状态仍按原证据保留，未被改写）。
