export const NAME_CLEANING_ALGORITHM_VERSION = 3;

export type NameCleaningMode = 'cautious' | 'standard' | 'pure';
export type NameCleaningWarning =
  | 'EMPTY_RESULT'
  | 'TOO_SHORT'
  | 'URL_ONLY_NAME'
  | 'UNKNOWN_PREFIX'
  | 'UNKNOWN_BRACKET_CONTENT'
  | 'NORMALIZED_NAME_COLLISION';

export interface NameCleaningOptions {
  mode: NameCleaningMode;
  sourceIndex?: number;
  knownPrefixes?: string[];
}

export interface NameCleaningCandidate {
  mode: 'original' | NameCleaningMode;
  value: string;
  confidence: number;
  warnings: NameCleaningWarning[];
}

export interface NameCleaningEvent {
  id: string;
  sourceIndex: number;
  ruleId: string;
  category: 'unicode' | 'invisible' | 'enclosed-symbol' | 'geometric-symbol' | 'decorative-symbol' | 'url' | 'bracket' | 'prefix' | 'punctuation' | 'normalization' | 'structured-suffix' | 'manual';
  matchedText: string;
  before: string;
  after: string;
  codePoints?: Array<{ character: string; codePoint: string; unicodeCategory?: string }>;
  metadata?: Record<string, unknown>;
  reason: string;
  confidence: number;
  reversible: boolean;
}

export interface NameCleaningResult {
  algorithmVersion: number;
  originalName: string;
  baseCleanName: string;
  selectedName: string;
  selectedMode: 'original' | NameCleaningMode | 'manual';
  candidates: NameCleaningCandidate[];
  events: NameCleaningEvent[];
  warnings: NameCleaningWarning[];
  needsReview: boolean;
  manuallyConfirmed: boolean;
}
