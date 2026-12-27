import React, { useState } from "react";
import type { User } from "../types/core";
import { requestJson } from "../api/request";
import { clearCsrfToken } from "../api/csrf";
import { getErrorMessage } from "../errors/errors";
import { useI18n } from "../i18n/I18nContext";
import { downloadAccountExport } from "../lib/account-export";

/**
 * Ersetzt die App, solange das eigene Konto zur Löschung vorgemerkt ist: Der Server sperrt alles
 * außer Abbrechen, Datenexport und Abmelden.
 */
export function PendingDeletionScreen({
  currentUser,
  onUserUpdated,
  onLoggedOut
}: {
  currentUser: User;
  onUserUpdated: (user: User) => void;
  onLoggedOut: () => void;
}) {
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const date = new Date(currentUser.deletionScheduledAt ?? "").toLocaleString(locale === "en" ? "en-GB" : "de-DE", {
    dateStyle: "long",
    timeStyle: "short"
  });

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (caught) {
      setError(getErrorMessage(caught, locale));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="page-shell">
      <section className="login-panel" role="region" aria-label={t("account.pending.title")}>
        <header className="login-panel-intro">
          <p className="eyebrow">{t("account.pending.eyebrow")}</p>
          <h2>{t("account.pending.title")}</h2>
          <p>{t("account.pending.body", { date })}</p>
        </header>
        {error ? <p className="error">{error}</p> : null}
        <div className="field-action-row">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const result = await requestJson<{ user: User }>("/api/auth/account/delete/cancel", {
                  method: "POST",
                  body: "{}"
                });
                onUserUpdated(result.user);
              })
            }
          >
            {t("account.pending.cancel")}
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => void run(downloadAccountExport)}>
            {t("account.export.button")}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await requestJson<void>("/api/auth/logout", { method: "POST" }).catch(() => undefined);
                clearCsrfToken();
                onLoggedOut();
              })
            }
          >
            {t("loginProfile.logout")}
          </button>
        </div>
      </section>
    </main>
  );
}
