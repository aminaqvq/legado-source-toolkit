/**
 * command-result.ts — F-002: Structured command recording
 *
 * Wraps child_process.execSync/execFileSync to record every command's
 * argv, cwd, timing, exit code, stdout/stderr path, and log SHA-256.
 * The runner MUST be used for every step in the release pipeline.
 */

import { execSync, execFileSync, type ExecSyncOptions, type ExecFileSyncOptions } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// ── Types ──

export type CommandStatus = 'PASS' | 'FAILED' | 'NOT_RUN';

export interface CommandResult {
  seq: number;
  buildId: string;
  argv: string[];
  commandLabel: string;
  cwd: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  exitCode: number | null;
  signal: string | null;
  status: CommandStatus;
  stdoutPath: string;
  stderrPath: string;
  logSha256: string;
}

export interface CommandRunner {
  /** Sequence counter */
  seq: number;
  /** Output directory for logs */
  logDir: string;
  /** Build ID to associate with all results */
  buildId: string;
  /** Results accumulated so far */
  results: CommandResult[];
}

// ── Factory ──

export function createCommandRunner(buildId: string, logDir: string): CommandRunner {
  mkdirSync(logDir, { recursive: true });
  return { seq: 0, logDir, buildId, results: [] };
}

export interface RunOptions {
  /** Human-readable label for this command (e.g. "typecheck") */
  label: string;
  /** Command and args */
  cmd: string;
  args?: string[];
  cwd?: string;
  /** If true, non-zero exit does NOT throw — captured as FAILED */
  allowFailure?: boolean;
  /** If true, skip execution and mark NOT_RUN */
  skip?: boolean;
  /** Env overrides */
  env?: Record<string, string | undefined>;
}

/**
 * Run a command and record structured result.
 * Returns the CommandResult (never throws — errors become FAILED results).
 */
export function runCommand(runner: CommandRunner, opts: RunOptions): CommandResult {
  runner.seq++;
  const seq = runner.seq;
  const startedAt = new Date().toISOString();
  const cwd = opts.cwd ?? process.cwd();

  // Log file paths
  const stdoutPath = join(runner.logDir, `${seq.toString().padStart(3, '0')}-${opts.label}-stdout.log`);
  const stderrPath = join(runner.logDir, `${seq.toString().padStart(3, '0')}-${opts.label}-stderr.log`);

  // Handle skip
  if (opts.skip) {
    const now = new Date().toISOString();
    const result: CommandResult = {
      seq, buildId: runner.buildId, argv: [opts.cmd, ...(opts.args ?? [])],
      commandLabel: opts.label, cwd,
      startedAt: now, finishedAt: now, durationMs: 0,
      exitCode: null, signal: null, status: 'NOT_RUN',
      stdoutPath, stderrPath, logSha256: '',
    };
    writeFileSync(stdoutPath, 'NOT_RUN\n');
    writeFileSync(stderrPath, 'NOT_RUN\n');
    runner.results.push(result);
    return result;
  }

  // Execute
  let exitCode: number | null = 0;
  let signal: string | null = null;
  let stdout = '';
  let stderr = '';

  try {
    if (opts.args && opts.args.length > 0) {
      const result = execFileSync(opts.cmd, opts.args, {
        cwd,
        encoding: 'utf-8',
        maxBuffer: 50 * 1024 * 1024,
        env: opts.env ? { ...process.env, ...opts.env } : undefined,
        stdio: ['ignore', 'pipe', 'pipe'],
      } as ExecFileSyncOptions);
      stdout = typeof result === 'string' ? result : result?.toString() ?? '';
    } else {
      const result = execSync(opts.cmd, {
        cwd,
        encoding: 'utf-8',
        maxBuffer: 50 * 1024 * 1024,
        env: opts.env ? { ...process.env, ...opts.env } : undefined,
        stdio: ['ignore', 'pipe', 'pipe'],
      } as ExecSyncOptions);
      stdout = typeof result === 'string' ? result : result?.toString() ?? '';
    }
  } catch (err: unknown) {
    const e = err as { status?: number; signal?: string; stdout?: string | Buffer; stderr?: string | Buffer };
    exitCode = e.status ?? 1;
    signal = e.signal ?? null;
    stdout = e.stdout ? (typeof e.stdout === 'string' ? e.stdout : e.stdout.toString()) : '';
    stderr = e.stderr ? (typeof e.stderr === 'string' ? e.stderr : e.stderr.toString()) : '';
  }

  const finishedAt = new Date().toISOString();
  const durationMs = new Date(finishedAt).getTime() - new Date(startedAt).getTime();

  // Compute log hash
  const logContent = `STDOUT:\n${stdout}\nSTDERR:\n${stderr}`;
  const logSha256 = createHash('sha256').update(logContent).digest('hex');

  // Write log files
  writeFileSync(stdoutPath, stdout);
  writeFileSync(stderrPath, stderr);

  const status: CommandStatus = opts.allowFailure
    ? (exitCode === 0 ? 'PASS' : 'FAILED')
    : (exitCode === 0 ? 'PASS' : 'FAILED');

  const result: CommandResult = {
    seq, buildId: runner.buildId,
    argv: opts.args && opts.args.length > 0 ? [opts.cmd, ...opts.args] : [opts.cmd],
    commandLabel: opts.label, cwd,
    startedAt, finishedAt, durationMs,
    exitCode, signal, status,
    stdoutPath, stderrPath, logSha256,
  };

  runner.results.push(result);
  return result;
}

/**
 * Write all accumulated command results to a JSONL file.
 */
export function writeCommandResults(runner: CommandRunner, outputPath: string): void {
  const dir = resolve(outputPath, '..');
  mkdirSync(dir, { recursive: true });
  const lines = runner.results.map(r => JSON.stringify(r)).join('\n') + '\n';
  writeFileSync(outputPath, lines);
}
