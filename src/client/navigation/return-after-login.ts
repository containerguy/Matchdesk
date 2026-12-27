/**
 * Merkt sich die Seite, von der ein Gast zur Anmeldung geht (z. B. ein gescannter Check-in-Link
 * `#mitmachen/seats/checkin/…`), und führt nach dem Einloggen dorthin zurück.
 * Nur Hash-Ziele innerhalb der App, nie `#login` selbst; gilt nur in diesem Tab (sessionStorage).
 */
const KEY = "matchdesk.returnAfterLogin";
const MAX_LENGTH = 300;

function isAppHash(hash: string) {
  return /^#[A-Za-z0-9/_\-.~%]*$/.test(hash) && hash.length <= MAX_LENGTH && !/^#login(\/|$)/.test(hash) && hash !== "#";
}

export function rememberReturnAfterLogin(hash: string, storage: Pick<Storage, "setItem"> | undefined = globalThis.sessionStorage) {
  if (!storage || !isAppHash(hash)) return;
  try {
    storage.setItem(KEY, hash);
  } catch {
    // Privater Modus ohne Speicher: dann eben ohne Rücksprung.
  }
}

/** Liest das gemerkte Ziel einmal und löscht es. */
export function takeReturnAfterLogin(storage: Pick<Storage, "getItem" | "removeItem"> | undefined = globalThis.sessionStorage) {
  if (!storage) return null;
  try {
    const hash = storage.getItem(KEY);
    storage.removeItem(KEY);
    return hash && isAppHash(hash) ? hash : null;
  } catch {
    return null;
  }
}
