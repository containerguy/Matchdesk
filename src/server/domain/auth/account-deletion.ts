/**
 * Konto selbst löschen: Code per Mail anfordern → mit dem Code bestätigen → 7 Tage gesperrt →
 * endgültiges Entfernen durch `runDueAccountDeletions()`. In der Frist kann sich der Benutzer
 * anmelden und die Löschung abbrechen; alles andere sperrt `pendingDeletionGuard()`.
 */
import { and, desc, eq, gt, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { tryWriteAuditLog } from "../../audit-log";
import { generateOtp, hashOtp, verifyOtp } from "../../auth/otp";
import type { DatabaseContext } from "../../db/client";
import { accountDeletionChallenges, gameEvents, participations, sessions, users } from "../../db/schema";
import { readEnv } from "../../env";
import { sendAccountDeletionCode } from "../../mail/mailer";
import { purgeUserData } from "../users/account-data";
import type { CurrentAuth, UserRow } from "./profile";

export const ACCOUNT_DELETION_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
const CODE_VALID_MS = 10 * 60 * 1000;
/** Nach so vielen falschen Codes ist der Code verbraucht (unabhängig von der IP-Allowlist). */
const MAX_CODE_ATTEMPTS = 5;

export const accountDeletionConfirmSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/)
});

function nowIso() {
  return new Date().toISOString();
}

/** Das Konto ist der einzige aktive Admin: dann darf es sich nicht selbst löschen. */
function isLastAdmin(context: DatabaseContext, user: UserRow) {
  if (user.role !== "admin") return false;
  const other = context.db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.role, "admin"),
        ne(users.id, user.id),
        isNull(users.deletedAt),
        isNull(users.deletionScheduledAt)
      )
    )
    .get();
  return !other;
}

export type DeletionRequestResult = { ok: true } | { ok: false; status: 409 | 502; error: string };

export async function requestAccountDeletion(
  context: DatabaseContext,
  current: CurrentAuth,
  options: { acceptLanguage?: string | null } = {}
): Promise<DeletionRequestResult> {
  if (current.user.deletionScheduledAt) {
    return { ok: false, status: 409, error: "konto_loeschung_geplant" };
  }
  if (isLastAdmin(context, current.user)) {
    return { ok: false, status: 409, error: "letzter_admin" };
  }

  const timestamp = nowIso();
  const code = readEnv("DEV_LOGIN_CODE") ?? generateOtp();
  context.sqlite.transaction(() => {
    // Ältere Codes ungültig machen; abgelaufene aufräumen.
    context.db
      .delete(accountDeletionChallenges)
      .where(eq(accountDeletionChallenges.userId, current.user.id))
      .run();
    context.db
      .insert(accountDeletionChallenges)
      .values({
        id: randomUUID(),
        userId: current.user.id,
        codeHash: hashOtp(code),
        expiresAt: new Date(Date.now() + CODE_VALID_MS).toISOString(),
        consumedAt: null,
        createdAt: timestamp
      })
      .run();
  })();

  try {
    await sendAccountDeletionCode(context, {
      to: current.user.email,
      username: current.user.username,
      displayName: current.user.displayName,
      locale: current.user.locale,
      acceptLanguage: options.acceptLanguage ?? null,
      code
    });
  } catch (error) {
    console.error("[Matchdesk] Failed to send account deletion code", error);
    return { ok: false, status: 502, error: "mailversand_fehlgeschlagen" };
  }

  tryWriteAuditLog(context, {
    actor: current.user,
    action: "user.self_delete_request",
    entityType: "user",
    entityId: current.user.id,
    summary: `${current.user.username} hat einen Code zum Löschen des eigenen Kontos angefordert.`
  });
  return { ok: true };
}

export type DeletionConfirmResult =
  | { ok: true; user: UserRow }
  | { ok: false; status: 401 | 409; error: string };

export function confirmAccountDeletion(
  context: DatabaseContext,
  current: CurrentAuth,
  code: string
): DeletionConfirmResult {
  if (current.user.deletionScheduledAt) {
    return { ok: false, status: 409, error: "konto_loeschung_geplant" };
  }
  const timestamp = nowIso();
  const challenge = context.db
    .select()
    .from(accountDeletionChallenges)
    .where(
      and(
        eq(accountDeletionChallenges.userId, current.user.id),
        isNull(accountDeletionChallenges.consumedAt),
        gt(accountDeletionChallenges.expiresAt, timestamp)
      )
    )
    .orderBy(desc(accountDeletionChallenges.createdAt))
    .get();

  if (!challenge) {
    return { ok: false, status: 401, error: "code_abgelehnt" };
  }
  if (!verifyOtp(code, challenge.codeHash)) {
    context.db
      .update(accountDeletionChallenges)
      .set({
        failedAttempts: sql`${accountDeletionChallenges.failedAttempts} + 1`,
        consumedAt: challenge.failedAttempts + 1 >= MAX_CODE_ATTEMPTS ? timestamp : null
      })
      .where(eq(accountDeletionChallenges.id, challenge.id))
      .run();
    return { ok: false, status: 401, error: "code_abgelehnt" };
  }
  // Zwischen Anfordern und Bestätigen könnte der andere Admin gelöscht worden sein.
  if (isLastAdmin(context, current.user)) {
    return { ok: false, status: 409, error: "letzter_admin" };
  }

  const scheduledAt = new Date(Date.now() + ACCOUNT_DELETION_GRACE_MS).toISOString();
  context.sqlite.transaction(() => {
    context.db
      .update(accountDeletionChallenges)
      .set({ consumedAt: timestamp })
      .where(eq(accountDeletionChallenges.id, challenge.id))
      .run();
    context.db
      .update(users)
      .set({ deletionRequestedAt: timestamp, deletionScheduledAt: scheduledAt, updatedAt: timestamp })
      .where(eq(users.id, current.user.id))
      .run();
    // Aus laufenden und offenen Runden austragen, damit der Platz sofort frei wird.
    const activeRounds = context.db
      .select({ id: gameEvents.id })
      .from(gameEvents)
      .where(inArray(gameEvents.status, ["open", "ready", "running"]))
      .all()
      .map((row) => row.id);
    if (activeRounds.length > 0) {
      context.db
        .delete(participations)
        .where(and(eq(participations.userId, current.user.id), inArray(participations.eventId, activeRounds)))
        .run();
    }
    // Konto sperren: alle anderen Geräte abmelden. Die aktuelle Sitzung bleibt, damit die Seite
    // den Hinweis mit „Löschung abbrechen“ zeigen kann.
    context.db
      .update(sessions)
      .set({ revokedAt: timestamp })
      .where(and(eq(sessions.userId, current.user.id), ne(sessions.id, current.session.id), isNull(sessions.revokedAt)))
      .run();
  })();

  tryWriteAuditLog(context, {
    actor: current.user,
    action: "user.self_delete_scheduled",
    entityType: "user",
    entityId: current.user.id,
    summary: `${current.user.username} hat das Löschen des eigenen Kontos bestätigt (endgültig ab ${scheduledAt.slice(0, 10)}).`,
    metadata: { scheduledAt }
  });

  const updated = context.db.select().from(users).where(eq(users.id, current.user.id)).get();
  return { ok: true, user: updated ?? current.user };
}

export type DeletionCancelResult = { ok: true; user: UserRow } | { ok: false; status: 409; error: string };

export function cancelAccountDeletion(context: DatabaseContext, current: CurrentAuth): DeletionCancelResult {
  if (!current.user.deletionScheduledAt) {
    return { ok: false, status: 409, error: "keine_loeschung_geplant" };
  }
  const timestamp = nowIso();
  context.db
    .update(users)
    .set({ deletionRequestedAt: null, deletionScheduledAt: null, updatedAt: timestamp })
    .where(eq(users.id, current.user.id))
    .run();
  tryWriteAuditLog(context, {
    actor: current.user,
    action: "user.self_delete_cancel",
    entityType: "user",
    entityId: current.user.id,
    summary: `${current.user.username} hat das Löschen des eigenen Kontos abgebrochen.`
  });
  const updated = context.db.select().from(users).where(eq(users.id, current.user.id)).get();
  return { ok: true, user: updated ?? current.user };
}

/** Entfernt alle Konten, deren Frist abgelaufen ist. Gibt die Anzahl zurück. */
export function runDueAccountDeletions(context: DatabaseContext, now = new Date()) {
  const due = context.db
    .select()
    .from(users)
    .where(and(isNull(users.deletedAt), isNotNull(users.deletionScheduledAt), lte(users.deletionScheduledAt, now.toISOString())))
    .all();
  let removed = 0;
  for (const user of due) {
    // In der Frist kann der andere Admin weggefallen sein: dann nicht ohne Admin zurücklassen.
    if (isLastAdmin(context, user)) {
      console.error("[Matchdesk] Account deletion postponed: account is the last admin", user.id);
      continue;
    }
    try {
      purgeUserData(context, user);
      removed += 1;
      tryWriteAuditLog(context, {
        action: "user.self_delete",
        entityType: "user",
        entityId: user.id,
        summary: "Ein Konto wurde nach Ablauf der Frist auf Wunsch des Benutzers endgültig gelöscht."
      });
    } catch (error) {
      console.error("[Matchdesk] Account deletion failed", error);
    }
  }
  return removed;
}
