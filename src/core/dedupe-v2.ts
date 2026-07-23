import { createHash } from 'node:crypto';
import type { BookSource } from '../types/book-source.js';
import type { OutputScope, ValidationSnapshot, ValidationSnapshotSource, ValidationStatus } from './validation-retention.js';
import { shouldIncludeByScope } from './validation-retention.js';

/** Bump only when evidence, ranking or stable identity semantics change. */
export const DEDUPE_ALGORITHM_VERSION = '2';
export type UserDedupeMode = 'keep-all' | 'same-url-best' | 'comprehensive-best';
export type DuplicateConfidence = 'high' | 'medium' | 'low';
export type DuplicateUserDecision =
  | { type: 'automatic' }
  | { type: 'keep-selected'; sourceIds: string[] }
  | { type: 'keep-all' }
  | { type: 'not-duplicate' };

export interface DuplicateEvidence {
  type: 'same-normalized-url' | 'same-host' | 'same-search-url' | 'same-rule-fingerprint' | 'same-clean-name';
  strength: 'strong' | 'medium' | 'weak';
  description: string;
  metadata?: Record<string, unknown>;
}

export interface DuplicateGroupMember {
  sourceId: string;
  originalIndex: number;
  validationStatus: ValidationStatus;
  score?: number;
  originalName: string;
  baseCleanName: string;
  originalUrl?: string;
  normalizedUrlKey?: string;
  ruleCompleteness: number;
  riskCount: number;
  enabled: boolean;
  validationCapabilities: { detailPassed?: boolean; tocPassed?: boolean; contentPassed?: boolean; searchPassed?: boolean };
  suggestedRank: number;
  suggestedKeep: boolean;
  finalKeep: boolean;
  manuallyOverridden: boolean;
}

export interface DuplicateGroup {
  groupId: string;
  mode: 'same-url-best' | 'comprehensive-best';
  confidence: DuplicateConfidence;
  evidence: DuplicateEvidence[];
  members: DuplicateGroupMember[];
  autoAction: 'keep-all' | 'keep-best' | 'review';
  suggestedWinnerId?: string;
  userDecision: DuplicateUserDecision;
  createdFromSnapshotId: string;
  algorithmVersion: typeof DEDUPE_ALGORITHM_VERSION;
  staleDecision: boolean;
}

export interface PersistedDedupeDecision {
  schemaVersion: 1;
  snapshotId: string;
  groupId: string;
  algorithmVersion: string;
  dedupeMode: UserDedupeMode;
  decision: DuplicateUserDecision;
  memberSourceIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface DedupeTransformationEvent {
  stage: 'dedupe';
  ruleId: string;
  groupId: string;
  sourceId: string;
  before: { kept: boolean };
  after: { kept: boolean };
  reason: string;
  metadata: { dedupeMode: UserDedupeMode; confidence: DuplicateConfidence; winnerId?: string; removedSourceId: string; directEvidence: DuplicateEvidence[]; reasonCodes: DuplicateEvidence['type'][]; algorithmVersion: typeof DEDUPE_ALGORITHM_VERSION; rank: number; evidence: DuplicateEvidence[]; manuallyOverridden: boolean };
  reversible: true;
}

export interface DedupePlan {
  mode: UserDedupeMode;
  members: DuplicateGroupMember[];
  groups: DuplicateGroup[];
  events: DedupeTransformationEvent[];
  invalidUrlWarnings: Array<{ sourceId: string; originalUrl?: string; message: string }>;
  summary: {
    candidateGroupCount: number;
    highConfidenceGroupCount: number;
    reviewGroupCount: number;
    lowConfidenceGroupCount: number;
    candidateMemberCount: number;
    estimatedRemovedCount: number;
    estimatedFinalCount: number;
    manualDecisionCount: number;
    staleDecisionCount: number;
  };
}

export interface BuildDedupePlanOptions {
  outputScope: OutputScope;
  dedupeMode: UserDedupeMode;
  decisions?: PersistedDedupeDecision[];
}

interface PairEvidence {
  memberIds: [string, string];
  evidence: DuplicateEvidence[];
}

/** Comparison-only key. It intentionally never writes a normalized URL back to a source. */
export function normalizeSourceUrlForDedupeComparison(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    parsed.protocol = parsed.protocol.toLowerCase();
    parsed.hostname = parsed.hostname.toLowerCase();
    if ((parsed.protocol === 'http:' && parsed.port === '80') || (parsed.protocol === 'https:' && parsed.port === '443')) parsed.port = '';
    parsed.hash = '';
    if (!parsed.pathname) parsed.pathname = '/';
    return parsed.toString();
  } catch { return null; }
}

export function rankDuplicateMembers(members: DuplicateGroupMember[]): DuplicateGroupMember[] {
  return [...members].sort((a, b) =>
    validationRank(a.validationStatus) - validationRank(b.validationStatus)
    || (b.score ?? 0) - (a.score ?? 0)
    || boolRank(b.validationCapabilities.detailPassed) - boolRank(a.validationCapabilities.detailPassed)
    || boolRank(b.validationCapabilities.contentPassed) - boolRank(a.validationCapabilities.contentPassed)
    || boolRank(b.validationCapabilities.tocPassed) - boolRank(a.validationCapabilities.tocPassed)
    || boolRank(b.validationCapabilities.searchPassed) - boolRank(a.validationCapabilities.searchPassed)
    || a.riskCount - b.riskCount
    || b.ruleCompleteness - a.ruleCompleteness
    || boolRank(b.enabled) - boolRank(a.enabled)
    || compareStable(a.sourceId, b.sourceId)
    || a.originalIndex - b.originalIndex,
  );
}

export function buildDedupePlan(snapshot: ValidationSnapshot, options: BuildDedupePlanOptions): DedupePlan {
  const selected = snapshot.sources.filter(source => source.hardFilterPassed && shouldIncludeByScope(source.assessment.status, options.outputScope));
  const invalidUrlWarnings: DedupePlan['invalidUrlWarnings'] = [];
  const memberById = new Map(selected.map(source => [source.sourceId, toMember(source, invalidUrlWarnings)]));
  // keep-all still records conservative candidate groups; only its action differs.
  const pairs = collectEvidence(selected, options.dedupeMode === 'comprehensive-best');
  const groupEntries = groupPairs(pairs, memberById);
  const evidenceByPair = new Map(pairs.map(pair => [pair.memberIds.join('\n'), pair.evidence]));
  const decisions = new Map((options.decisions ?? []).filter(decision => decision.dedupeMode === options.dedupeMode).map(decision => [decision.groupId, decision]));
  const groups = groupEntries.map(entry => buildGroup(entry, snapshot.snapshotId, options, memberById, evidenceByPair, decisions.get(stableGroupId(options.dedupeMode, entry.memberIds))));
  const groupedIds = new Set(groups.flatMap(group => group.members.map(member => member.sourceId)));
  const ungrouped = [...memberById.values()].filter(member => !groupedIds.has(member.sourceId));
  const finalMembers = [...groups.flatMap(group => group.members), ...ungrouped].sort((a, b) => a.originalIndex - b.originalIndex || compareStable(a.sourceId, b.sourceId));
  const events = groups.flatMap(group => group.members.filter(member => !member.finalKeep).map(member => ({
    stage: 'dedupe' as const,
    ruleId: group.userDecision.type === 'automatic' ? 'dedupe.automatic' : `dedupe.manual.${group.userDecision.type}`,
    groupId: group.groupId,
    sourceId: member.sourceId,
    before: { kept: true },
    after: { kept: false },
    reason: removalReason(group, member),
    metadata: { dedupeMode: options.dedupeMode, confidence: group.confidence, winnerId: group.suggestedWinnerId, removedSourceId: member.sourceId, directEvidence: group.suggestedWinnerId ? directEvidenceForMembers(group.members, group.suggestedWinnerId, member.sourceId, evidenceByPair) : [], reasonCodes: group.suggestedWinnerId ? directEvidenceForMembers(group.members, group.suggestedWinnerId, member.sourceId, evidenceByPair).map(item => item.type) : [], algorithmVersion: DEDUPE_ALGORITHM_VERSION as typeof DEDUPE_ALGORITHM_VERSION, rank: member.suggestedRank, evidence: group.evidence, manuallyOverridden: member.manuallyOverridden },
    reversible: true as const,
  })));
  const summary = {
    candidateGroupCount: groups.length,
    highConfidenceGroupCount: groups.filter(group => group.confidence === 'high').length,
    reviewGroupCount: groups.filter(group => group.confidence === 'medium').length,
    lowConfidenceGroupCount: groups.filter(group => group.confidence === 'low').length,
    candidateMemberCount: groups.reduce((total, group) => total + group.members.length, 0),
    estimatedRemovedCount: finalMembers.filter(member => !member.finalKeep).length,
    estimatedFinalCount: finalMembers.filter(member => member.finalKeep).length,
    manualDecisionCount: groups.filter(group => group.userDecision.type !== 'automatic').length,
    staleDecisionCount: groups.filter(group => group.staleDecision).length,
  };
  return { mode: options.dedupeMode, members: finalMembers, groups, events, invalidUrlWarnings, summary };
}

export function validateDecisionForGroup(group: DuplicateGroup, decision: DuplicateUserDecision): void {
  if (decision.type !== 'keep-selected') return;
  if (!decision.sourceIds.length) throw dedupeError('INVALID_DEDUPE_DECISION', '至少选择一个当前重复组成员');
  const allowed = new Set(group.members.map(member => member.sourceId));
  if (decision.sourceIds.some(id => !allowed.has(id))) throw dedupeError('INVALID_DEDUPE_DECISION', '只能选择当前重复组的成员');
  if (new Set(decision.sourceIds).size !== decision.sourceIds.length) throw dedupeError('INVALID_DEDUPE_DECISION', '不能重复选择成员');
}

function collectEvidence(sources: ValidationSnapshotSource[], comprehensive: boolean): PairEvidence[] {
  // Stable source ordering ensures bucket anchors, evidence, and explanations do not depend on input order.
  const orderedSources = [...sources].sort((a, b) => compareStable(a.sourceId, b.sourceId) || a.originalIndex - b.originalIndex);
  // Candidate-key buckets prevent the old O(n²) all-pairs scan on large snapshots.
  const pairs = new Map<string, PairEvidence>();
  const addBuckets = (keyFor: (source: ValidationSnapshotSource) => string | null, makeEvidence: (key: string) => DuplicateEvidence) => {
    const buckets = new Map<string, ValidationSnapshotSource[]>();
    for (const source of orderedSources) {
      const key = keyFor(source);
      if (key) buckets.set(key, [...(buckets.get(key) ?? []), source]);
    }
    for (const [key, members] of buckets) {
      if (members.length < 2) continue;
      // A star topology connects the complete bucket with O(n) pairs. Pairwise
      // expansion was O(n²) and could exhaust memory for a shared host.
      const anchor = members[0];
      for (const member of members.slice(1)) {
        const ids = [anchor.sourceId, member.sourceId].sort() as [string, string];
        const pairKey = ids.join('\n');
        const pair = pairs.get(pairKey) ?? { memberIds: ids, evidence: [] };
        pair.evidence.push(makeEvidence(key));
        pairs.set(pairKey, pair);
      }
    }
  };
  addBuckets(source => normalizeSourceUrlForDedupeComparison(source.originalSource.bookSourceUrl), key => ({ type: 'same-normalized-url', strength: 'strong', description: '书源地址规范化后完全相同。', metadata: { normalizedUrlKey: key } }));
  if (comprehensive) {
    addBuckets(source => hostKey(normalizeSourceUrlForDedupeComparison(source.originalSource.bookSourceUrl)), key => ({ type: 'same-host', strength: 'medium', description: '书源地址的域名相同。', metadata: { host: key } }));
    addBuckets(source => normalizeSourceUrlForDedupeComparison(source.originalSource.searchUrl), key => ({ type: 'same-search-url', strength: 'medium', description: '搜索地址规范化后相同。', metadata: { normalizedSearchUrl: key } }));
    addBuckets(source => ruleFingerprint(source.originalSource), key => ({ type: 'same-rule-fingerprint', strength: 'strong', description: '核心规则指纹相同。', metadata: { fingerprint: key } }));
    addBuckets(source => cleanName(source.baseCleanName ?? source.originalName ?? source.originalSource.bookSourceName) || null, () => ({ type: 'same-clean-name', strength: 'weak', description: '清洗后名称相同，仅作为提示依据。' }));
  }
  return [...pairs.values()].map(pair => ({ ...pair, evidence: uniqueEvidence(pair.evidence) }));
}

function groupPairs(pairs: PairEvidence[], members: Map<string, DuplicateGroupMember>): Array<{ memberIds: string[]; evidence: DuplicateEvidence[] }> {
  const parent = new Map<string, string>();
  const find = (value: string): string => { const root = parent.get(value) ?? value; if (root === value) return value; const resolved = find(root); parent.set(value, resolved); return resolved; };
  const join = (a: string, b: string) => { const rootA = find(a); const rootB = find(b); if (rootA !== rootB) parent.set(rootB, rootA); };
  for (const pair of pairs) {
    if (!parent.has(pair.memberIds[0])) parent.set(pair.memberIds[0], pair.memberIds[0]);
    if (!parent.has(pair.memberIds[1])) parent.set(pair.memberIds[1], pair.memberIds[1]);
    join(pair.memberIds[0], pair.memberIds[1]);
  }
  const buckets = new Map<string, { memberIds: Set<string>; evidence: DuplicateEvidence[] }>();
  for (const pair of pairs) {
    const root = find(pair.memberIds[0]); const bucket = buckets.get(root) ?? { memberIds: new Set(), evidence: [] };
    pair.memberIds.forEach(id => { if (members.has(id)) bucket.memberIds.add(id); }); bucket.evidence.push(...pair.evidence); buckets.set(root, bucket);
  }
  return [...buckets.values()].map(bucket => ({ memberIds: [...bucket.memberIds].sort(), evidence: uniqueEvidence(bucket.evidence) })).filter(group => group.memberIds.length > 1);
}

function buildGroup(entry: { memberIds: string[]; evidence: DuplicateEvidence[] }, snapshotId: string, options: BuildDedupePlanOptions, sourceMembers: Map<string, DuplicateGroupMember>, evidenceByPair: Map<string, DuplicateEvidence[]>, persisted?: PersistedDedupeDecision): DuplicateGroup {
  const mode = options.dedupeMode === 'same-url-best' ? 'same-url-best' : 'comprehensive-best';
  const groupId = stableGroupId(options.dedupeMode, entry.memberIds);
  const staleDecision = Boolean(persisted && (persisted.snapshotId !== snapshotId || persisted.algorithmVersion !== DEDUPE_ALGORITHM_VERSION || !sameMembers(persisted.memberSourceIds, entry.memberIds)));
  const userDecision = !persisted || staleDecision ? { type: 'automatic' } as const : persisted.decision;
  const confidence = confidenceFor(entry.evidence);
  const members = rankDuplicateMembers(entry.memberIds.map(id => {
    const member = sourceMembers.get(id);
    if (!member) throw new Error(`Unknown dedupe member ${id}`);
    return { ...member };
  })).map((member, index) => ({ ...member, suggestedRank: index + 1, suggestedKeep: index === 0 }));
  const suggestedWinnerId = members[0]?.sourceId;
  const directStrongForEveryMember = Boolean(suggestedWinnerId) && members.filter(member => member.sourceId !== suggestedWinnerId).every(member => hasDirectStrongEvidence(directEvidenceForMembers(members, suggestedWinnerId!, member.sourceId, evidenceByPair)));
  const allowedAutomatic = options.dedupeMode === 'same-url-best' || (confidence === 'high' && directStrongForEveryMember);
  const automaticAction: DuplicateGroup['autoAction'] = options.dedupeMode === 'keep-all' ? 'keep-all' : allowedAutomatic ? 'keep-best' : confidence === 'medium' || confidence === 'high' ? 'review' : 'keep-all';
  validateDecisionForGroup({ groupId, mode, confidence, evidence: entry.evidence, members, autoAction: automaticAction, suggestedWinnerId, userDecision, createdFromSnapshotId: snapshotId, algorithmVersion: DEDUPE_ALGORITHM_VERSION, staleDecision }, userDecision);
  const selectedIds = selectIds(members, userDecision, automaticAction, suggestedWinnerId);
  return { groupId, mode, confidence, evidence: entry.evidence, members: members.map(member => ({ ...member, finalKeep: selectedIds.has(member.sourceId), manuallyOverridden: userDecision.type !== 'automatic' })), autoAction: automaticAction, suggestedWinnerId, userDecision, createdFromSnapshotId: snapshotId, algorithmVersion: DEDUPE_ALGORITHM_VERSION, staleDecision };
}

function toMember(source: ValidationSnapshotSource, invalidWarnings: DedupePlan['invalidUrlWarnings']): DuplicateGroupMember {
  const normalizedUrlKey = normalizeSourceUrlForDedupeComparison(source.originalSource.bookSourceUrl);
  if (source.originalSource.bookSourceUrl && !normalizedUrlKey) invalidWarnings.push({ sourceId: source.sourceId, originalUrl: source.originalSource.bookSourceUrl, message: '书源地址无法用于自动去重，已保留原成员。' });
  const member: DuplicateGroupMember = {
    sourceId: source.sourceId, originalIndex: source.originalIndex, validationStatus: source.assessment.status, score: source.score,
    originalName: source.originalName ?? source.originalSource.bookSourceName ?? '', baseCleanName: source.baseCleanName ?? source.originalName ?? source.originalSource.bookSourceName ?? '',
    originalUrl: source.originalUrl ?? source.originalSource.bookSourceUrl ?? undefined, normalizedUrlKey: normalizedUrlKey ?? undefined, ruleCompleteness: ruleCompleteness(source.originalSource), riskCount: source.risks?.length ?? 0,
    enabled: source.originalSource.enabled !== false, validationCapabilities: source.assessment.capabilities, suggestedRank: 0, suggestedKeep: false, finalKeep: true, manuallyOverridden: false,
  };
  return member;
}

function selectIds(members: DuplicateGroupMember[], decision: DuplicateUserDecision, action: DuplicateGroup['autoAction'], winnerId?: string): Set<string> {
  if (decision.type === 'keep-selected') return new Set(decision.sourceIds);
  if (decision.type === 'keep-all' || decision.type === 'not-duplicate' || action !== 'keep-best' || !winnerId) return new Set(members.map(member => member.sourceId));
  return new Set([winnerId]);
}
function pairKey(a: string, b: string): string { return [a, b].sort().join('\n'); }
function directEvidenceForMembers(members: DuplicateGroupMember[], winnerId: string, sourceId: string, evidenceByPair: Map<string, DuplicateEvidence[]>): DuplicateEvidence[] {
  const direct = evidenceByPair.get(pairKey(winnerId, sourceId)) ?? [];
  if (direct.length > 0) return direct;
  const winner = members.find(member => member.sourceId === winnerId);
  const candidate = members.find(member => member.sourceId === sourceId);
  return winner?.normalizedUrlKey && winner.normalizedUrlKey === candidate?.normalizedUrlKey
    ? [{ type: 'same-normalized-url', strength: 'strong', description: '书源地址规范化后完全相同。', metadata: { normalizedUrlKey: winner.normalizedUrlKey } }]
    : [];
}
function hasDirectStrongEvidence(evidence: DuplicateEvidence[]): boolean { return evidence.some(item => item.strength === 'strong'); }
function stableGroupId(mode: UserDedupeMode, sourceIds: string[]): string { return createHash('sha256').update(`${DEDUPE_ALGORITHM_VERSION}\n${mode}\n${[...sourceIds].sort().join('\n')}`).digest('hex').slice(0, 20); }
function confidenceFor(evidence: DuplicateEvidence[]): DuplicateConfidence { if (evidence.some(item => item.type === 'same-normalized-url')) return 'high'; if (evidence.filter(item => item.strength === 'strong').length >= 2 || (evidence.some(item => item.type === 'same-rule-fingerprint') && evidence.some(item => item.type === 'same-host' || item.type === 'same-search-url'))) return 'high'; if (evidence.filter(item => item.strength !== 'weak').length >= 2) return 'medium'; return 'low'; }
function validationRank(status: ValidationStatus): number { return status === 'verified' ? 0 : status === 'complex_unverified' ? 1 : status === 'unknown' ? 2 : 3; }
function boolRank(value: boolean | undefined): number { return value ? 1 : 0; }
function hostKey(url: string | null): string | null { try { return url ? new URL(url).host : null; } catch { return null; } }
function cleanName(value: string | undefined): string { return (value ?? '').trim().toLowerCase(); }
function sameMembers(a: string[], b: string[]): boolean { return [...a].sort().join('\n') === [...b].sort().join('\n'); }
function uniqueEvidence(values: DuplicateEvidence[]): DuplicateEvidence[] { return [...new Map(values.map(value => [`${value.type}:${JSON.stringify(value.metadata ?? {})}`, value])).values()]; }
function ruleCompleteness(source: BookSource): number { return [source.ruleSearch?.bookList, source.ruleSearch?.bookUrl, source.ruleBookInfo?.name, source.ruleToc?.chapterList, source.ruleContent?.content].filter(Boolean).length; }
function ruleFingerprint(source: BookSource): string | null { const core = { search: source.ruleSearch, detail: source.ruleBookInfo, toc: source.ruleToc, content: source.ruleContent }; if (!Object.values(core).some(Boolean)) return null; return createHash('sha256').update(JSON.stringify(sortValue(core))).digest('hex').slice(0, 20); }
function compareStable(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }
function sortValue(value: unknown): unknown { if (typeof value === 'string') return value.trim(); if (Array.isArray(value)) return value.map(sortValue); if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => compareStable(a, b)).map(([key, item]) => [key, sortValue(item)])); return value; }
function removalReason(group: DuplicateGroup, member: DuplicateGroupMember): string { const winner = group.members.find(item => item.sourceId === group.suggestedWinnerId); const evidence = group.evidence.map(item => item.description).join('；'); return `该书源与组内推荐成员“${winner?.originalName ?? group.suggestedWinnerId}”存在重复依据（${evidence}），当前排名第 ${member.suggestedRank}，因此本次暂不导出。`; }
function dedupeError(code: string, message: string): Error & { code: string } { return Object.assign(new Error(message), { code }); }
