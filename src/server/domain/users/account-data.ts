/**
 * Eigene Daten eines Benutzers: Export (DSGVO Art. 15/20) und endgültiges Entfernen (Art. 17).
 *
 * Beides arbeitet über das Schema der Datenbank statt über eine feste Tabellenliste: Jede Tabelle
 * mit einem Fremdschlüssel auf `users(id)` gehört dazu, auch die Tabellen installierter Module und
 * von Drittmodulen. Neue Tabellen sind damit automatisch abgedeckt.
 *
 * - Export: Zeilen, die über eine Benutzerspalte dem Benutzer gehören, plus ihre reinen
 *   Unterzeilen (z. B. Positionen einer Pizzabestellung). Hashes, Tokens und Codes fehlen,
 *   Kennungen anderer Benutzer werden geschwärzt.
 * - Entfernen: wie ein echtes `DELETE FROM users` (CASCADE löscht, SET NULL trennt), nur dass die
 *   Zeile in `users` als anonymer Platzhalter stehen bleibt. So bleiben Runden und Events, die der
 *   Benutzer angelegt hat (RESTRICT), erhalten.
 */
import { eq, or, sql } from "drizzle-orm";
import type { DatabaseContext } from "../../db/client";
import { auditLogs, loginChallenges, users } from "../../db/schema";
import { emitCoreEvent } from "../../modules/core-events";

type UserRow = typeof users.$inferSelect;

/** Ersetzt den Namen eines gelöschten Benutzers in Texten (Audit-Log). */
export const DELETED_USER_LABEL = "Gelöschter Benutzer";

/** Spalten, die nie in einen Export gehören (Geheimnisse oder Prüfwerte). */
const SECRET_COLUMN = /(hash|token|secret|password|passwd|_enc$|^code$|_code$|signals|^auth$|p256dh|^endpoint$)/i;

/** Tabellen ohne persönliche Daten des Benutzers (nur Einstellungen oder Betriebszustand). */
const EXPORT_SKIPPED_TABLES = new Set(["app_settings", "storage_backup_status", "storage_restore_recoveries"]);

/**
 * Nur diese Spalten exportieren: Freitext im Audit-Log nennt oft andere Personen (z. B. „X hat Y
 * eingeladen“), darum nur, was man getan hat und wann.
 */
const EXPORT_COLUMNS: Record<string, string[]> = {
  audit_logs: ["action", "entity_type", "created_at"]
};

/** Spalten, die ohne Fremdschlüssel trotzdem einen Benutzer bezeichnen. */
const USER_COLUMN_NAME = /(^|_)user_id$/;

type ForeignKey = { table: string; from: string; to: string | null; on_delete: string };
type ColumnInfo = { name: string; notnull: number; pk: number };

type UserReference = {
  table: string;
  column: string;
  onDelete: "CASCADE" | "SET NULL" | "OTHER";
  /** Echter Fremdschlüssel (sonst nur am Spaltennamen erkannt). */
  foreignKey: boolean;
  notNull: boolean;
};

function quote(name: string) {
  return `"${name.replace(/"/g, '""')}"`;
}

function listTables(context: DatabaseContext) {
  return (
    context.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

function columnsOf(context: DatabaseContext, table: string) {
  return context.sqlite.prepare(`PRAGMA table_info(${quote(table)})`).all() as ColumnInfo[];
}

function foreignKeysOf(context: DatabaseContext, table: string) {
  return context.sqlite.prepare(`PRAGMA foreign_key_list(${quote(table)})`).all() as ForeignKey[];
}

/** Alle Spalten aller Tabellen (außer `users`), die auf einen Benutzer zeigen. */
export function findUserReferences(context: DatabaseContext): UserReference[] {
  const references: UserReference[] = [];
  for (const table of listTables(context)) {
    if (table === "users") continue;
    const columns = columnsOf(context, table);
    const notNull = new Map(columns.map((column) => [column.name, column.notnull === 1 || column.pk > 0]));
    const seen = new Set<string>();
    for (const fk of foreignKeysOf(context, table)) {
      if (fk.table !== "users" || (fk.to !== null && fk.to !== "id")) continue;
      const action = fk.on_delete.toUpperCase();
      references.push({
        table,
        column: fk.from,
        onDelete: action === "CASCADE" ? "CASCADE" : action === "SET NULL" ? "SET NULL" : "OTHER",
        foreignKey: true,
        notNull: notNull.get(fk.from) ?? false
      });
      seen.add(fk.from);
    }
    for (const column of columns) {
      if (seen.has(column.name) || !USER_COLUMN_NAME.test(column.name)) continue;
      references.push({
        table,
        column: column.name,
        onDelete: "OTHER",
        foreignKey: false,
        notNull: notNull.get(column.name) ?? false
      });
    }
  }
  return references;
}

/** Kennungen anderer Benutzer schwärzen, Geheimnisse weglassen. */
function sanitizeRow(table: string, row: Record<string, unknown>, userColumns: Set<string>, userId: string) {
  const out: Record<string, unknown> = {};
  const only = EXPORT_COLUMNS[table];
  for (const [key, value] of Object.entries(row)) {
    if (only && !only.includes(key)) continue;
    if (SECRET_COLUMN.test(key)) continue;
    if (userColumns.has(key) && value !== null && value !== userId) {
      out[key] = "andere-person";
      continue;
    }
    out[key] = value;
  }
  return out;
}

export type AccountExport = {
  format: "matchdesk-account-export";
  version: 1;
  exportedAt: string;
  note: string;
  account: Record<string, unknown>;
  /** Je Tabelle die eigenen Zeilen; Modultabellen tragen das Modul als Präfix (z. B. `pizza_orders`). */
  tables: Record<string, Array<Record<string, unknown>>>;
};

const MAX_CHILD_DEPTH = 3;

/**
 * Alle Daten eines Benutzers als JSON. Liest nur; Geheimnisse (Hashes, Tokens, Codes) fehlen.
 */
export function buildAccountExport(context: DatabaseContext, user: UserRow): AccountExport {
  const references = findUserReferences(context);
  const userColumnsByTable = new Map<string, Set<string>>();
  for (const reference of references) {
    const set = userColumnsByTable.get(reference.table) ?? new Set<string>();
    set.add(reference.column);
    userColumnsByTable.set(reference.table, set);
  }

  const tables: Record<string, Array<Record<string, unknown>>> = {};
  /** Roh-Zeilen je Tabelle (mit rowid) für den Abstieg in Unterzeilen. */
  const owned = new Map<string, Array<Record<string, unknown>>>();

  const ownerColumns = new Map<string, Set<string>>();
  for (const reference of references) {
    if (reference.onDelete !== "CASCADE") continue;
    const set = ownerColumns.get(reference.table) ?? new Set<string>();
    set.add(reference.column);
    ownerColumns.set(reference.table, set);
  }

  for (const [table, columns] of userColumnsByTable) {
    if (EXPORT_SKIPPED_TABLES.has(table)) continue;
    const conditions = Array.from(columns).map((column) => `${quote(column)} = ?`).join(" OR ");
    const rows = context.sqlite
      .prepare(`SELECT * FROM ${quote(table)} WHERE ${conditions}`)
      .all(...Array.from(columns).map(() => user.id)) as Array<Record<string, unknown>>;
    if (rows.length === 0) continue;
    tables[table] = rows.map((row) => sanitizeRow(table, row, columns, user.id));
    // Unterzeilen nur von Zeilen, die dem Benutzer gehören (CASCADE-Spalte), nicht von Zeilen, in
    // denen er nur erwähnt ist (z. B. als Helfer oder Ersteller einer fremden Sache).
    const owners = ownerColumns.get(table);
    const ownedRows = owners ? rows.filter((row) => Array.from(owners).some((column) => row[column] === user.id)) : [];
    if (ownedRows.length > 0) owned.set(table, ownedRows);
  }

  // Unterzeilen ohne eigene Benutzerspalte (z. B. pizza_order_lines → pizza_orders). Tabellen mit
  // eigener Benutzerspalte werden nicht über den Elternteil eingesammelt: deren Zeilen gehören
  // dem jeweils eingetragenen Benutzer, nicht dem Besitzer des Elternteils.
  const allTables = listTables(context).filter(
    (table) => table !== "users" && !userColumnsByTable.has(table) && !EXPORT_SKIPPED_TABLES.has(table)
  );
  const childLinks = allTables.flatMap((child) =>
    foreignKeysOf(context, child)
      .filter((fk) => fk.table !== "users")
      .map((fk) => ({ child, parent: fk.table, from: fk.from, to: fk.to }))
  );
  let frontier = new Map(owned);
  for (let depth = 0; depth < MAX_CHILD_DEPTH && frontier.size > 0; depth += 1) {
    const next = new Map<string, Array<Record<string, unknown>>>();
    for (const link of childLinks) {
      const parentRows = frontier.get(link.parent);
      if (!parentRows) continue;
      const parentKey = link.to ?? primaryKeyOf(context, link.parent);
      if (!parentKey) continue;
      const keys = Array.from(new Set(parentRows.map((row) => row[parentKey]).filter((value) => value != null)));
      if (keys.length === 0) continue;
      const rows: Array<Record<string, unknown>> = [];
      for (let index = 0; index < keys.length; index += 500) {
        const chunk = keys.slice(index, index + 500);
        rows.push(
          ...(context.sqlite
            .prepare(
              `SELECT * FROM ${quote(link.child)} WHERE ${quote(link.from)} IN (${chunk.map(() => "?").join(", ")})`
            )
            .all(...chunk) as Array<Record<string, unknown>>)
        );
      }
      if (rows.length === 0) continue;
      const existing = tables[link.child] ?? [];
      tables[link.child] = existing.concat(rows.map((row) => sanitizeRow(link.child, row, new Set(), user.id)));
      next.set(link.child, (next.get(link.child) ?? []).concat(rows));
    }
    frontier = next;
  }

  return {
    format: "matchdesk-account-export",
    version: 1,
    exportedAt: new Date().toISOString(),
    note:
      "Alle Daten, die zu deinem Konto gespeichert sind, auch die der installierten Module. " +
      "Kennungen anderer Personen sind als „andere-person“ geschwärzt, Sicherheitswerte (Hashes, Tokens, Codes) fehlen.",
    account: {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      email: user.email,
      phoneNumber: user.phoneNumber.startsWith("user:") ? null : user.phoneNumber,
      role: user.role,
      locale: user.locale,
      notificationsEnabled: user.notificationsEnabled,
      registeredViaMainEventName: user.registeredViaMainEventName,
      eventInfoUnsubscribedAt: user.eventInfoUnsubscribedAt,
      deletionScheduledAt: user.deletionScheduledAt,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt
    },
    tables
  };
}

function primaryKeyOf(context: DatabaseContext, table: string) {
  const pk = columnsOf(context, table).filter((column) => column.pk > 0);
  return pk.length === 1 ? pk[0].name : null;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Ersetzt einen Namen nur als ganzes Wort (kein Treffer mitten in anderen Namen). */
function replaceWord(text: string, word: string, replacement: string) {
  if (!word) return text;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_.@-])${escapeRegExp(word)}(?![\\p{L}\\p{N}_@-])`, "gu");
  return text.replace(pattern, replacement);
}

function collectStrings(metadata: string | null, keys: string[]) {
  if (!metadata) return [];
  try {
    const parsed = JSON.parse(metadata) as Record<string, unknown>;
    return keys.map((key) => parsed[key]).filter((value): value is string => typeof value === "string");
  } catch {
    return [];
  }
}

/**
 * Namen und Mailadressen des Benutzers aus dem Audit-Log entfernen.
 *
 * - Einträge über den Benutzer oder von ihm (actor/entity): auch frühere Namen und Adressen
 *   ersetzen, Metadaten ganz verwerfen (dort stehen z. B. alte Anzeigenamen).
 * - Alle übrigen Einträge: nur die Mailadressen (eindeutig). Namen dort nicht, weil ein kurzer
 *   Name wie „Max“ sonst auch Einträge über „Max Power“ verfälschen würde.
 */
function anonymizeAuditLogs(context: DatabaseContext, user: UserRow) {
  const tied = context.db
    .select({
      id: auditLogs.id,
      summary: auditLogs.summary,
      metadata: auditLogs.metadata,
      actorUserId: auditLogs.actorUserId,
      actorUsername: auditLogs.actorUsername
    })
    .from(auditLogs)
    .where(or(eq(auditLogs.actorUserId, user.id), eq(auditLogs.entityId, user.id)))
    .all();

  const names = new Set<string>([user.username, user.displayName ?? ""]);
  const emails = new Set<string>([user.email]);
  for (const row of tied) {
    if (row.actorUserId === user.id && row.actorUsername) names.add(row.actorUsername);
    for (const value of collectStrings(row.metadata, ["username", "displayName", "previousUsername"])) names.add(value);
    for (const value of collectStrings(row.metadata, ["email", "previousEmail", "newEmail"])) emails.add(value);
  }
  const cleanNames = Array.from(names).map((value) => value.trim()).filter((value) => value.length >= 2);
  const cleanEmails = Array.from(emails).map((value) => value.trim()).filter((value) => value.includes("@"));
  // Längere Werte zuerst, damit „Hans Müller“ vor „Hans“ ersetzt wird.
  cleanNames.sort((a, b) => b.length - a.length);

  for (const row of tied) {
    let summary = row.summary;
    for (const needle of [...cleanEmails, ...cleanNames]) {
      summary = replaceWord(summary, needle, DELETED_USER_LABEL);
    }
    context.db
      .update(auditLogs)
      .set({
        summary,
        metadata: null,
        ...(row.actorUserId === user.id ? { actorUsername: DELETED_USER_LABEL } : {})
      })
      .where(eq(auditLogs.id, row.id))
      .run();
  }

  for (const email of cleanEmails) {
    const rows = context.db
      .select({ id: auditLogs.id, summary: auditLogs.summary, metadata: auditLogs.metadata })
      .from(auditLogs)
      .where(or(sql`instr(${auditLogs.summary}, ${email}) > 0`, sql`instr(${auditLogs.metadata}, ${email}) > 0`))
      .all();
    for (const row of rows) {
      context.db
        .update(auditLogs)
        .set({
          summary: row.summary.split(email).join(DELETED_USER_LABEL),
          metadata: row.metadata ? row.metadata.split(email).join(DELETED_USER_LABEL) : null
        })
        .where(eq(auditLogs.id, row.id))
        .run();
    }
  }
}

/**
 * Entfernt alle persönlichen Daten eines Benutzers endgültig und lässt einen anonymen Platzhalter
 * stehen. Läuft in einer Transaktion. Danach bekommen Module `user.deleted`, um Daten ohne
 * Fremdschlüssel aufzuräumen (Daten mit Fremdschlüssel auf users sind dann schon entfernt).
 */
export function purgeUserData(context: DatabaseContext, user: UserRow, timestamp = new Date().toISOString()) {
  const references = findUserReferences(context).filter((reference) => reference.foreignKey);
  context.sqlite.transaction(() => {
    anonymizeAuditLogs(context, user);
    context.db
      .delete(loginChallenges)
      .where(or(eq(loginChallenges.username, user.username), eq(loginChallenges.email, user.email)))
      .run();

    for (const reference of references) {
      if (reference.onDelete === "CASCADE") {
        context.sqlite.prepare(`DELETE FROM ${quote(reference.table)} WHERE ${quote(reference.column)} = ?`).run(user.id);
      } else if (reference.onDelete === "SET NULL" && !reference.notNull) {
        context.sqlite
          .prepare(`UPDATE ${quote(reference.table)} SET ${quote(reference.column)} = NULL WHERE ${quote(reference.column)} = ?`)
          .run(user.id);
      }
      // RESTRICT/NO ACTION: Verweis bleibt und zeigt künftig auf den anonymen Platzhalter.
    }

    context.db
      .update(users)
      .set({
        phoneNumber: `deleted:${user.id}`,
        username: `deleted-${user.id.slice(0, 8)}`,
        displayName: null,
        email: `deleted-${user.id}@deleted.matchdesk.local`,
        role: "user",
        notificationsEnabled: false,
        locale: null,
        registeredViaMainEventId: null,
        registeredViaMainEventName: null,
        registeredViaInviteCodeId: null,
        eventInfoUnsubscribedAt: null,
        currentMainEventId: null,
        deletionRequestedAt: null,
        deletionScheduledAt: null,
        deletedAt: timestamp,
        updatedAt: timestamp
      })
      .where(eq(users.id, user.id))
      .run();
  })();

  emitCoreEvent("user.deleted", { userId: user.id });
}
