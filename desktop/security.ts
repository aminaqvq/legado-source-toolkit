export function isTrustedAppUrl(value: string, origin: string): boolean {
  try {
    const url = new URL(value);
    return url.origin === origin;
  } catch {
    return false;
  }
}

export function isSafeExternalUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}
