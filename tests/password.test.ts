import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../apps/relay/src/password.js";

describe("password storage", () => {
  it("verifies a password without storing it in plaintext", async () => {
    const encoded = await hashPassword("correct horse battery staple");

    expect(encoded).not.toContain("correct horse battery staple");
    expect(await verifyPassword("correct horse battery staple", encoded)).toBe(
      true,
    );
    expect(await verifyPassword("incorrect password", encoded)).toBe(false);
  });

  it("rejects malformed password hashes", async () => {
    await expect(verifyPassword("password", "not-a-hash")).resolves.toBe(false);
  });
});
