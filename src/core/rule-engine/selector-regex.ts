/** Dynamic regex handling with bounded input/output and zero-length progress guards. */

import { Worker } from 'node:worker_threads';

export const REGEX_LIMITS = {
  maxPatternLength: 4_096,
  maxInputLength: 1_000_000,
  maxMatches: 10_000,
  maxOutputChars: 1_000_000,
  executionTimeoutMs: 250,
  maxWorkerPayloadBytes: 4_064_000,
} as const;

export interface RegexResult {
  text: string;
  list: string[];
}

type RegexErrorCode =
  | 'REGEX_INVALID'
  | 'REGEX_TOO_LONG'
  | 'REGEX_INPUT_TOO_LARGE'
  | 'REGEX_MATCH_LIMIT_EXCEEDED'
  | 'REGEX_OUTPUT_TOO_LARGE'
  | 'REGEX_TIMEOUT';

function regexError(code: RegexErrorCode, message: string): Error & { code: RegexErrorCode } {
  return Object.assign(new Error(message), { code });
}

function assertRegexInput(pattern: string, input: string): void {
  if (pattern.length > REGEX_LIMITS.maxPatternLength) throw regexError('REGEX_TOO_LONG', 'Regex pattern exceeds the configured length limit');
  if (input.length > REGEX_LIMITS.maxInputLength) throw regexError('REGEX_INPUT_TOO_LARGE', 'Regex input exceeds the configured length limit');
  // Synchronous selector APIs must reject known catastrophic forms before RegExp can
  // monopolise the event loop. Async callers can additionally use the Worker timeout.
  if (isPotentiallyCatastrophic(pattern)) throw regexError('REGEX_TIMEOUT', 'Regex pattern is rejected as potentially catastrophic');
}

function isPotentiallyCatastrophic(pattern: string): boolean {
  return /\((?:[^()\\]|\\.)+[+*][^)]*\)[+*{]/.test(pattern)
    // Repeated alternatives where one literal branch prefixes the other, e.g. (a|aa)+.
    || /\(([^()|\\]+)\|\1[^()|\\]*\)[+*{]/.test(pattern)
    || /\(([^()|\\]+)[^()|\\]*\|\1\)[+*{]/.test(pattern);
}

/** Runs an untrusted regex in a disposable worker; timeout terminates the worker. */
export function runRegexInWorker(pattern: string, input: string, timeoutMs: number): Promise<string[]> {
  if (timeoutMs <= 0) return Promise.reject(regexError('REGEX_TIMEOUT', 'Regex timeout must be positive'));
  const workerSource = `
    const { parentPort, workerData } = require('node:worker_threads');
    try {
      const regex = new RegExp(workerData.pattern, 'gu');
      const values = []; let match;
      while ((match = regex.exec(workerData.input)) !== null) {
        if (values.length >= workerData.maxMatches) throw Object.assign(new Error('match limit'), { code: 'REGEX_MATCH_LIMIT_EXCEEDED' });
        values.push(match[0]);
        if (match[0].length === 0) regex.lastIndex += 1;
      }
      parentPort.postMessage({ ok: true, values });
    } catch (error) { parentPort.postMessage({ ok: false, code: error.code || 'REGEX_INVALID', message: error.message }); }
  `;
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerSource, { eval: true, workerData: { pattern, input, maxMatches: REGEX_LIMITS.maxMatches } });
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(regexError('REGEX_TIMEOUT', `Regex worker exceeded ${timeoutMs}ms`));
    }, timeoutMs);
    worker.once('message', message => {
      clearTimeout(timer);
      void worker.terminate();
      if (message.ok) resolve(message.values as string[]);
      else reject(regexError(message.code as RegexErrorCode, message.message));
    });
    worker.once('error', error => {
      clearTimeout(timer);
      void worker.terminate();
      reject(regexError('REGEX_INVALID', error.message));
    });
  });
}

type WorkerRegexRequest =
  | { operation: 'replace'; pattern: string; flags: string; input: string; replacement: string }
  | { operation: 'extract'; pattern: string; flags: string; input: string; groupIndex: number };

type WorkerRegexResponse = { ok: true; value: string | string[] } | { ok: false; code: RegexErrorCode; message: string };

/**
 * Executes the actual selector operation in an isolated Worker and waits on shared
 * memory. Atomics.wait blocks only this synchronous compatibility boundary; the
 * regex remains interruptible because it never runs on the main thread.
 */
function runRegexSelectorSync(request: WorkerRegexRequest): string | string[] {
  assertRegexInput(request.pattern, request.input);
  const shared = new SharedArrayBuffer(8 + REGEX_LIMITS.maxWorkerPayloadBytes);
  const state = new Int32Array(shared, 0, 2);
  const payload = new Uint8Array(shared, 8);
  const workerSource = `
    const { parentPort, workerData } = require('node:worker_threads');
    const state = new Int32Array(workerData.shared, 0, 2);
    const payload = new Uint8Array(workerData.shared, 8);
    const encoder = new TextEncoder();
    const advance = (input, index, unicode) => {
      if (!unicode || index + 1 >= input.length) return index + 1;
      const first = input.charCodeAt(index), second = input.charCodeAt(index + 1);
      return first >= 0xd800 && first <= 0xdbff && second >= 0xdc00 && second <= 0xdfff ? index + 2 : index + 1;
    };
    const fail = (code, message) => ({ ok: false, code, message });
    try {
      const request = workerData.request;
      let value;
      if (request.operation === 'replace') {
        const regex = new RegExp(request.pattern, request.flags);
        value = request.input.replace(regex, request.replacement);
        if (value.length > workerData.maxOutputChars) value = fail('REGEX_OUTPUT_TOO_LARGE', 'Regex output exceeds the configured length limit');
      } else {
        const regex = new RegExp(request.pattern, request.flags);
        const values = [];
        let outputChars = 0, match;
        while ((match = regex.exec(request.input)) !== null) {
          if (values.length >= workerData.maxMatches) throw Object.assign(new Error('Regex match count exceeds the configured limit'), { code: 'REGEX_MATCH_LIMIT_EXCEEDED' });
          const item = match[request.groupIndex] ?? match[0];
          outputChars += item.length;
          if (outputChars > workerData.maxOutputChars) throw Object.assign(new Error('Regex output exceeds the configured length limit'), { code: 'REGEX_OUTPUT_TOO_LARGE' });
          values.push(item);
          if (match[0].length === 0) {
            regex.lastIndex = advance(request.input, regex.lastIndex, regex.unicode);
            if (regex.lastIndex > request.input.length) break;
          }
        }
        value = values;
      }
      const response = value && value.ok === false ? value : { ok: true, value };
      const bytes = encoder.encode(JSON.stringify(response));
      if (bytes.length > payload.length) {
        const fallback = encoder.encode(JSON.stringify(fail('REGEX_OUTPUT_TOO_LARGE', 'Regex output exceeds the configured limit')));
        payload.set(fallback); Atomics.store(state, 1, fallback.length); Atomics.store(state, 0, 1); Atomics.notify(state, 0);
      } else {
        payload.set(bytes); Atomics.store(state, 1, bytes.length); Atomics.store(state, 0, 1); Atomics.notify(state, 0);
      }
    } catch (error) {
      const response = fail(error && error.code || 'REGEX_INVALID', error && error.message || 'Invalid regex pattern');
      const bytes = encoder.encode(JSON.stringify(response));
      payload.set(bytes); Atomics.store(state, 1, bytes.length); Atomics.store(state, 0, 1); Atomics.notify(state, 0);
    }
    parentPort.close();
  `;
  const worker = new Worker(workerSource, { eval: true, workerData: { shared, request, maxMatches: REGEX_LIMITS.maxMatches, maxOutputChars: REGEX_LIMITS.maxOutputChars } });
  const waitResult = Atomics.wait(state, 0, 0, REGEX_LIMITS.executionTimeoutMs);
  void worker.terminate();
  if (waitResult === 'timed-out' || Atomics.load(state, 0) !== 1) throw regexError('REGEX_TIMEOUT', `Regex worker exceeded ${REGEX_LIMITS.executionTimeoutMs}ms`);
  const length = Atomics.load(state, 1);
  if (length < 1 || length > payload.length) throw regexError('REGEX_INVALID', 'Regex worker returned an invalid response');
  let response: WorkerRegexResponse;
  try { response = JSON.parse(new TextDecoder().decode(payload.subarray(0, length))) as WorkerRegexResponse; }
  catch { throw regexError('REGEX_INVALID', 'Regex worker returned malformed JSON'); }
  if (!response.ok) throw regexError(response.code, response.message);
  return response.value;
}

export function regexReplace(input: string, pattern: string, replacement: string, replaceFirst = false): RegexResult {
  const text = runRegexSelectorSync({ operation: 'replace', input, pattern, replacement, flags: replaceFirst ? '' : 'g' });
  if (typeof text !== 'string') throw regexError('REGEX_INVALID', 'Regex worker returned an invalid replacement result');
  return { text, list: [text] };
}

export function regexExtract(input: string, patterns: string[], groupIndex = 0): string[] {
  let currentText = input;
  for (const pattern of patterns) {
    const extracted = runRegexSelectorSync({ operation: 'extract', input: currentText, pattern, flags: 'gu', groupIndex });
    if (!Array.isArray(extracted) || extracted.some(value => typeof value !== 'string')) throw regexError('REGEX_INVALID', 'Regex worker returned an invalid extraction result');
    if (extracted.length === 0) return [];
    currentText = extracted.join('\n');
  }
  // Empty captures are meaningful regex matches; preserve them rather than filtering.
  return currentText.split('\n');
}

export function hasReplacePattern(rule: string): boolean {
  return /##.+?##.+?(?:##first?)?##?$/.test(rule);
}

export function parseReplacePattern(rule: string): { pattern: string; replacement: string; replaceFirst: boolean } | null {
  const match = rule.match(/##(.+?)##(.+?)(?:##(first?))?##?$/);
  if (!match) return null;
  return { pattern: match[1], replacement: match[2], replaceFirst: match[3] === 'first' };
}
