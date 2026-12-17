export const API_KEY_PREFIX = "ysk_";
export const API_SESSION_PREFIX = "yss_";
export const MAX_ACTIVE_API_KEYS = 20;
export const MAX_LIVE_SESSIONS = 50;

const TOKEN_HASH = "8e7990a6a077111ef9339e8ff98151a20fa0254647146b3c1acb7696a81b9f64";

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function mintToken(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const body = btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return `${prefix}${body}`;
}

export function tokenPrefix(token: string): string {
  return token.slice(0, 12);
}

export function cleanKeyName(value: unknown): string {
  const name = String(value ?? "").trim();
  if (!name || name.length > 80) throw new Error("Give the API key a name up to 80 characters.");
  return name;
}

export function cleanSessionLabel(value: unknown): string {
  return String(value ?? "").trim().slice(0, 80);
}

export function clampTtlHours(value: unknown): number {
  const hours = value === undefined || value === null || value === "" ? 12 : Number(value);
  if (!Number.isInteger(hours) || hours < 1 || hours > 72) {
    throw new Error("Session lifetime must be between 1 and 72 hours.");
  }
  return hours;
}

export function assertCapacity(active: number, max: number, message: string): void {
  if (active >= max) throw new Error(message);
}

export const API_TOKEN_SHA256_FIXTURE = { token: "ysk_test", sha256: TOKEN_HASH };
