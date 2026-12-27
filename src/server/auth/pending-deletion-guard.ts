import type { NextFunction, Request, Response } from "express";
import type { DatabaseContext } from "../db/client";
import { resolveMatchdeskAuth } from "./matchdesk-auth";

/** Was ein Konto in der Löschfrist noch aufrufen darf (Pfade unter /api). */
const ALLOWED_WHILE_PENDING = new Set([
  "/auth/me",
  "/auth/csrf",
  "/auth/logout",
  "/auth/account/export",
  "/auth/account/delete/cancel",
  "/settings/public",
  "/health"
]);

/**
 * Sperrt ein Konto, dessen Löschung bestätigt ist: Bis zum endgültigen Löschen sind nur Anmelden,
 * Abmelden, Datenexport und „Löschung abbrechen“ erlaubt. API-Tokens des Kontos sind ganz gesperrt.
 */
export function pendingDeletionGuard(context: DatabaseContext) {
  return (request: Request, response: Response, next: NextFunction) => {
    // Express vergleicht Pfade ohne Rücksicht auf Groß-/Kleinschreibung (/API/events trifft auch).
    const lowerPath = request.path.toLowerCase().replace(/\/{2,}/g, "/");
    if (!lowerPath.startsWith("/api/")) {
      next();
      return;
    }
    resolveMatchdeskAuth(context, request);
    const auth = request.matchdeskAuth;
    if (!auth?.user.deletionScheduledAt) {
      next();
      return;
    }
    const path = lowerPath.slice("/api".length).replace(/\/+$/, "");
    if (auth.kind === "session" && ALLOWED_WHILE_PENDING.has(path)) {
      next();
      return;
    }
    response.status(423).json({ error: "konto_loeschung_geplant" });
  };
}
