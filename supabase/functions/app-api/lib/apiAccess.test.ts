import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import {
  API_TOKEN_SHA256_FIXTURE,
  assertCapacity,
  clampTtlHours,
  cleanKeyName,
  keyExpiresAt,
  mintToken,
  sha256Hex,
  tokenPrefix,
  API_KEY_PREFIX,
} from "./apiAccess.ts";

Deno.test("API token digest matches the catalog API SHA-256 hex", async () => {
  assertEquals(await sha256Hex(API_TOKEN_SHA256_FIXTURE.token), API_TOKEN_SHA256_FIXTURE.sha256);
});

Deno.test("minted keys are prefixed and only the prefix is safe to display", () => {
  const token = mintToken(API_KEY_PREFIX);
  assertEquals(token.startsWith(API_KEY_PREFIX), true);
  assertEquals(token.length > 20, true);
  assertEquals(tokenPrefix(token), token.slice(0, 12));
  assertEquals(token.includes("+") || token.includes("/"), false);
});

Deno.test("key names and session lifetimes stay inside the admin bounds", () => {
  assertEquals(cleanKeyName("  ERP sync  "), "ERP sync");
  assertThrows(() => cleanKeyName("  "), Error, "name");
  assertThrows(() => cleanKeyName("x".repeat(81)), Error, "name");
  assertEquals(clampTtlHours(undefined), 12);
  assertEquals(clampTtlHours(24), 24);
  assertEquals(clampTtlHours("never"), null);
  assertEquals(clampTtlHours(null), null);
  assertThrows(() => clampTtlHours(0), Error, "never");
  assertThrows(() => clampTtlHours(1.5), Error, "72");
  assertEquals(keyExpiresAt("never"), null);
  assertEquals(keyExpiresAt(30)?.length, 24);
  assertThrows(() => keyExpiresAt(10), Error, "never");
  assertThrows(() => assertCapacity(20, 20, "full"), Error, "full");
  assertCapacity(19, 20, "full");
});
