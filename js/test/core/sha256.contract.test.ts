import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../../src/core/resources.js";

/**
 * The hash the SDK names a resource by is the one Delta-QA recomputes when it receives it: both are
 * held to the same vectors, the ones of the contract (`contract/sha256-vectors.json`).
 */
const VECTORS = JSON.parse(
  readFileSync(new URL("../../../contract/sha256-vectors.json", import.meta.url), "utf8"),
) as { vectors: { name: string; base64: string; sha256: string }[] };

describe("the SHA-256 of a resource, aligned with the server's", () => {
  it("covers the empty file, a known vector, bytes that are not text, and multi-byte text", () => {
    expect(VECTORS.vectors.length).toBeGreaterThanOrEqual(4);
    expect(VECTORS.vectors.map((vector) => vector.name)).toContain("abc, the FIPS 180-2 vector");
  });

  it.each(VECTORS.vectors.map((vector) => [vector.name, vector] as const))("%s hashes, in the SDK, to its SHA-256 in lowercase hexadecimal", (_, vector) => {
    expect(sha256Hex(Buffer.from(vector.base64, "base64"))).toBe(vector.sha256);
  });
});
