import { describe, expect, it } from "vitest";
import { rememberReturnAfterLogin, takeReturnAfterLogin } from "./return-after-login";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key)
  };
}

describe("Rücksprung nach der Anmeldung", () => {
  it("führt einmal zur gemerkten Seite zurück", () => {
    const storage = memoryStorage();
    rememberReturnAfterLogin("#mitmachen/seats/checkin/abc_DEF-123", storage);
    expect(takeReturnAfterLogin(storage)).toBe("#mitmachen/seats/checkin/abc_DEF-123");
    expect(takeReturnAfterLogin(storage)).toBeNull();
  });

  it("merkt sich nur Seiten der App", () => {
    const storage = memoryStorage();
    for (const hash of ["#login", "#login/konto", "", "#", "https://evil.example", "#a b", "#<script>", `#${"x".repeat(400)}`]) {
      rememberReturnAfterLogin(hash, storage);
      expect(takeReturnAfterLogin(storage)).toBeNull();
    }
    storage.setItem("matchdesk.returnAfterLogin", "javascript:alert(1)");
    expect(takeReturnAfterLogin(storage)).toBeNull();
  });
});
