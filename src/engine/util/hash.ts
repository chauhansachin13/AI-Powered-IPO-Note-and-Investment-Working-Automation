// SHA-256 via Web Crypto (available in browsers and in Node 20+ as globalThis.crypto).

export async function sha256Hex(bytes: Uint8Array | ArrayBuffer): Promise<string> {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data as BufferSource);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * A short fingerprint of a value as a reading gave it, kept with a person's selection of a table (a
 * table is not written into the audit trail in full), so that a later change of the table shows.
 */
export function valueKey(v: unknown): string {
  return fnv1a(JSON.stringify(v ?? null));
}

/** Small deterministic string hash (FNV-1a) for stable ids. */
export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
