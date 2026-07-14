import fs from 'fs-extra';
import path from 'node:path';

const MAX_JSON_FILE_SIZE = 500 * 1024 * 1024; // 500 MB hard limit
const WARN_JSON_FILE_SIZE = 100 * 1024 * 1024;  // 100 MB soft warning

/**
 * Read and parse a JSON file.
 * Enforces size limits to prevent OOM on huge files.
 */
export function readJsonFile<T>(filePath: string): T {
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_JSON_FILE_SIZE) {
    throw new Error(
      `File too large: ${filePath} is ${(stat.size / 1024 / 1024).toFixed(1)} MB. ` +
      `Maximum allowed is ${MAX_JSON_FILE_SIZE / 1024 / 1024} MB.`,
    );
  }
  if (stat.size > WARN_JSON_FILE_SIZE) {
    console.warn(
      `⚠ Large file: ${filePath} is ${(stat.size / 1024 / 1024).toFixed(1)} MB. ` +
      `Processing may be slower.`,
    );
  }
  const raw = fs.readFileSync(filePath, 'utf-8');
  return JSON.parse(raw) as T;
}

/**
 * Write a JSON file. Creates parent directories as needed.
 */
export function writeJsonFile<T>(
  filePath: string,
  data: T,
  pretty = true,
): void {
  fs.ensureDirSync(path.dirname(filePath));
  const content = pretty
    ? JSON.stringify(data, null, 2)
    : JSON.stringify(data);
  fs.writeFileSync(filePath, content, 'utf-8');
}

/**
 * Ensure an output directory exists (creates if needed).
 */
export function ensureOutputDir(dir: string): void {
  fs.ensureDirSync(dir);
}

/**
 * Check if a file exists.
 */
export function fileExists(filePath: string): boolean {
  return fs.existsSync(filePath);
}

/**
 * Write a text file (non-JSON). Creates parent directories as needed.
 */
export function writeTextFile(filePath: string, content: string): void {
  fs.ensureDirSync(path.dirname(filePath));
  fs.writeFileSync(filePath, content, 'utf-8');
}
