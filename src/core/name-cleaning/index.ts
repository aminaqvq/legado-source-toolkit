import {
  NAME_CLEANING_ALGORITHM_VERSION,
  type NameCleaningCandidate,
  type NameCleaningEvent,
  type NameCleaningMode,
  type NameCleaningOptions,
  type NameCleaningResult,
  type NameCleaningWarning,
} from './types.js';

export type {
  NameCleaningCandidate,
  NameCleaningEvent,
  NameCleaningMode,
  NameCleaningOptions,
  NameCleaningResult,
  NameCleaningWarning,
} from './types.js';
export { NAME_CLEANING_ALGORITHM_VERSION } from './types.js';

const KNOWN_PREFIXES = new Set(['优']);
const BRACKET_PAIRS: Record<string, string> = { '(': ')', '（': '）', '[': ']', '【': '】', '{': '}', '「': '」', '『': '』', '<': '>', '《': '》' };
const STANDARD_BRACKET_CONTENT = /^(测试(?:源)?|备用(?:源)?|临时|勿用|失效|已失效|停更|更新|最新地址|地址更新|\d{4}更新|QQ群|微信群|作者说明|维护者说明)$/u;
const URL_PATTERN = new RegExp('(?:https?:\\/\\/|www\\.)[^\\s<>()\\[\\]{}（）【】「」『』《》]+|(?:[a-z0-9-]+\\.)+(?:com|cn|net|org|cc|io|me|info|xyz)(?::\\d+)?(?:\\/[^\\s<>()\\[\\]{}（）【】「」『』《》]*)?', 'giu');
const ENCLOSED = /[\u2460-\u24FF\u3200-\u32FF\u2776-\u2793]/gu;
const INVISIBLE_CODE_POINTS = new Set([
  0x200B, 0x200C, 0x200D, 0x200E, 0x200F, 0x2060,
  0xFE00, 0xFE01, 0xFE02, 0xFE03, 0xFE04, 0xFE05, 0xFE06, 0xFE07,
  0xFE08, 0xFE09, 0xFE0A, 0xFE0B, 0xFE0C, 0xFE0D, 0xFE0E, 0xFE0F, 0xFEFF,
]);
const DECORATIVE = /[\p{Extended_Pictographic}\u25A0-\u25FF\u2600-\u27BF]/gu;

export function cleanSourceName(originalName: string, options: NameCleaningOptions): NameCleaningResult {
  const original = originalName ?? '';
  const candidates = (['cautious', 'standard', 'pure'] as const).map((mode) => runMode(original, { ...options, mode }));
  const selected = candidates.find((candidate) => candidate.mode === options.mode)!;
  const warnings = selected.warnings;
  const baseCleanName = selected.value || original.trim();
  return {
    algorithmVersion: NAME_CLEANING_ALGORITHM_VERSION,
    originalName: original,
    baseCleanName,
    selectedName: baseCleanName,
    selectedMode: options.mode,
    candidates: [{ mode: 'original', value: original, confidence: 1, warnings: [] }, ...candidates],
    events: selected.events,
    warnings,
    needsReview: warnings.length > 0,
    manuallyConfirmed: false,
  };
}

function runMode(original: string, options: NameCleaningOptions): NameCleaningCandidate & { events: NameCleaningEvent[] } {
  const warnings: NameCleaningWarning[] = [];
  const events: NameCleaningEvent[] = [];
  const emit = (ruleId: string, category: NameCleaningEvent['category'], matchedText: string, before: string, after: string, reason: string, confidence: number, codePoints?: NameCleaningEvent['codePoints'], metadata?: Record<string, unknown>) => {
    if (before === after) return;
    events.push({ id: `${options.sourceIndex ?? 0}-${events.length + 1}`, sourceIndex: options.sourceIndex ?? 0, ruleId, category, matchedText, before, after, reason, confidence, reversible: true, codePoints, metadata });
  };
  let value = original.trim();

  value = removeMatches(value, ENCLOSED, 'name.remove-enclosed-symbols', 'enclosed-symbol', '移除了带圈、封闭式或装饰字符', 0.99, emit, true);
  value = removeInvisibleCharacters(value, emit);
  value = trimDecorations(value, emit);
  value = removeTrailingHashNumbers(value, emit);
  const beforeNfkc = value;
  value = value.normalize('NFKC');
  emit('name.nfkc-normalize', 'normalization', '', beforeNfkc, value, '规范化了全角或兼容 Unicode 字符', 1);
  const urlHost = [...original.matchAll(URL_PATTERN)].map((match) => hostCandidate(match[0])).find(Boolean);
  value = removeUrls(value, emit);
  const urlOnly = Boolean(urlHost) && isUrlOnlyRemainder(value);
  if (urlOnly) {
    value = urlHost!;
    warnings.push('URL_ONLY_NAME');
  }
  value = value.replace(/\s+/gu, ' ').trim();

  if (options.mode !== 'cautious') {
    value = removeKnownPrefix(value, options, warnings, emit);
    value = removeBracketBlocks(value, options.mode, warnings, emit);
    value = removeMatches(value, DECORATIVE, 'name.remove-decorative-symbols', 'decorative-symbol', '移除了装饰符或 emoji', 0.97, emit, false);
    value = collapsePunctuation(value, emit);
  } else if (looksLikeUnknownPrefix(value)) {
    warnings.push('UNKNOWN_PREFIX');
  }

  if (options.mode === 'pure') {
    const before = value;
    value = value.replace(/[^\p{Script=Han}\p{Letter}\p{Number}]/gu, '');
    emit('name.keep-alphanumeric-han', 'punctuation', '', before, value, '纯净模式仅保留汉字、字母和数字', 1);
  }

  value = value.replace(/\s+/gu, options.mode === 'pure' ? '' : ' ').trim();
  if (!value) {
    warnings.push('EMPTY_RESULT');
    value = original.trim();
  }
  if (value.length === 1) warnings.push('TOO_SHORT');
  if (urlOnly && !warnings.includes('URL_ONLY_NAME')) warnings.push('URL_ONLY_NAME');
  return { mode: options.mode, value, confidence: warnings.length ? 0.65 : 0.98, warnings, events };
}

function removeMatches(value: string, pattern: RegExp, ruleId: string, category: NameCleaningEvent['category'], reason: string, confidence: number, emit: EventEmitter, includeCodePoints: boolean): string {
  const matches = [...value.matchAll(pattern)];
  if (!matches.length) return value;
  const matchedText = matches.map((match) => match[0]).join('');
  const after = value.replace(pattern, '');
  emit(ruleId, category, matchedText, value, after, reason, confidence, includeCodePoints ? [...matchedText].map((character) => ({ character, codePoint: `U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}` })) : undefined);
  return after;
}

type EventEmitter = (ruleId: string, category: NameCleaningEvent['category'], matchedText: string, before: string, after: string, reason: string, confidence: number, codePoints?: NameCleaningEvent['codePoints'], metadata?: Record<string, unknown>) => void;

function removeTrailingHashNumbers(value: string, emit: EventEmitter): string {
  const match = value.match(/(?:\s*[#＃]\s*[0-9０-９]+)+\s*$/u);
  if (!match) return value;
  const matchedText = match[0].trim();
  const before = value;
  const after = value.slice(0, match.index).trimEnd();
  const pieces = [...matchedText.matchAll(/([#＃])\s*([0-9０-９]+)/gu)];
  const numbers = pieces.map(piece => piece[2]);
  const codePoints = [...matchedText].map(character => ({ character, codePoint: `U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}` }));
  emit(
    'name.remove-trailing-hash-number',
    'structured-suffix',
    matchedText,
    before,
    after,
    `移除了名称末尾的编号标记“${matchedText}”`,
    0.99,
    codePoints,
    {
      prefixCharacter: pieces[0]?.[1] ?? '#',
      numbers,
      normalizedNumbers: numbers.map(number => number.normalize('NFKC')),
      normalizedMatchedText: matchedText.normalize('NFKC'),
      isFullWidth: /[＃０-９]/u.test(matchedText),
      position: 'trailing',
    },
  );
  return after;
}

function removeInvisibleCharacters(value: string, emit: EventEmitter): string {
  const removed = [...value].filter((character) => {
    const codePoint = character.codePointAt(0)!;
    return INVISIBLE_CODE_POINTS.has(codePoint) || /\p{Cc}/u.test(character);
  });
  if (!removed.length) return value;
  const after = [...value].filter((character) => !removed.includes(character)).join('');
  emit('name.remove-invisible-characters', 'invisible', removed.join(''), value, after, '移除了不可见或控制字符', 1, removed.map((character) => ({ character, codePoint: `U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}` })));
  return after;
}

function removeUrls(value: string, emit: EventEmitter): string {
  const matches = [...value.matchAll(URL_PATTERN)];
  if (!matches.length) return value;
  const after = value.replace(URL_PATTERN, ' ').replace(/[-–—]\s*$/u, ' ');
  emit('name.remove-url', 'url', matches.map((match) => match[0]).join(' '), value, after, '移除了名称中的网址', 1);
  return after;
}

function hostCandidate(value: string): string {
  try {
    const url = new URL(/^https?:\/\//iu.test(value.trim()) ? value.trim() : `https://${value.trim()}`);
    return url.hostname.replace(/^www\./iu, '').split('.')[0] || '';
  } catch { return ''; }
}

function isUrlOnlyRemainder(value: string): boolean {
  const trimmed = value.trim();
  return !trimmed || BRACKET_PAIRS[trimmed[0]] === trimmed.at(-1);
}

function trimDecorations(value: string, emit: EventEmitter): string {
  const before = value;
  const after = value.replace(/^[\s*☆★◎◆◇●○■□—–._·•-]+|[\s*☆★◎◆◇●○■□—–._·•-]+$/gu, '').trim();
  emit('name.trim-edge-decorations', 'punctuation', '', before, after, '移除了首尾纯装饰符', 0.99);
  return after;
}

function removeKnownPrefix(value: string, options: NameCleaningOptions, warnings: NameCleaningWarning[], emit: EventEmitter): string {
  const match = value.match(/^([^·｜|:：]{1,8})([·｜|:：])(.{2,})$/u);
  if (!match) return value;
  const [, prefix, separator, remainder] = match;
  const known = new Set([...KNOWN_PREFIXES, ...(options.knownPrefixes ?? [])]);
  if (!known.has(prefix)) {
    warnings.push('UNKNOWN_PREFIX');
    return value;
  }
  emit('name.remove-maintainer-prefix', 'prefix', `${prefix}${separator}`, value, remainder.trim(), `移除了已识别的维护者或分组前缀“${prefix}${separator}”`, 0.98);
  return remainder.trim();
}

function looksLikeUnknownPrefix(value: string): boolean { return /^([^·｜|:：]{1,8})[·｜|:：].{2,}$/u.test(value); }

function removeBracketBlocks(value: string, mode: NameCleaningMode, warnings: NameCleaningWarning[], emit: EventEmitter): string {
  let out = '';
  let index = 0;
  while (index < value.length) {
    const opener = value[index];
    const closer = BRACKET_PAIRS[opener];
    if (!closer) { out += opener; index++; continue; }
    let depth = 1;
    let end = index + 1;
    while (end < value.length && depth) {
      if (value[end] === opener) depth++;
      else if (value[end] === closer) depth--;
      end++;
    }
    if (depth) { out += opener; index++; continue; }
    const block = value.slice(index, end);
    const inner = block.slice(1, -1).trim();
    const remove = mode === 'pure' || STANDARD_BRACKET_CONTENT.test(inner);
    if (remove) {
      const before = value;
      const after = `${value.slice(0, index)}${value.slice(end)}`;
      emit('name.remove-bracket-annotation', 'bracket', block, before, after, `移除了${mode === 'pure' ? '纯净模式中的' : '明确的'}括号备注“${inner}”`, mode === 'pure' ? 1 : 0.96);
      value = after;
      return removeBracketBlocks(value, mode, warnings, emit);
    }
    warnings.push('UNKNOWN_BRACKET_CONTENT');
    out += block;
    index = end;
  }
  return out;
}

function collapsePunctuation(value: string, emit: EventEmitter): string {
  const before = value;
  const after = value.replace(/[·•._-]{2,}/gu, '·').replace(/\s{2,}/gu, ' ').trim();
  emit('name.collapse-punctuation', 'punctuation', '', before, after, '压缩了重复标点和空白', 0.95);
  return after;
}
