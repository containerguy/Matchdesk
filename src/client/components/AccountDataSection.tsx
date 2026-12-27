import React, { FormEvent, useState } from "react";
import type { User } from "../types/core";
import { requestJson } from "../api/request";
import { getErrorMessage } from "../errors/errors";
import { useI18n } from "../i18n/I18nContext";
import { downloadAccountExport } from "../lib/account-export";

/** Profil › Konto: eigene Daten herunterladen und Konto löschen (DSGVO). */
export function AccountDataSection({
  currentUser,
  onUserUpdated
}: {
  currentUser: User;
  onUserUpdated: (user: User) => void;
}) {
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState(false);
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (caught) {
      setError(getErrorMessage(caught, locale));
    } finally {
      setBusy(false);
    }
  }

  function exportData() {
    void run(async () => {
      await downloadAccountExport();
      setMessage(t("account.export.done"));
    });
  }

  function requestCode() {
    void run(async () => {
      await requestJson("/api/auth/account/delete/request", { method: "POST", body: "{}" });
      setCodeSent(true);
      setMessage(t("account.delete.codeSent"));
    });
  }

  function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const result = await requestJson<{ user: User }>("/api/auth/account/delete/confirm", {
        method: "POST",
        body: JSON.stringify({ code: code.trim() })
      });
      setCode("");
      setCodeSent(false);
      onUserUpdated(result.user);
    });
  }

  return (
    <section className="device-panel" aria-label={t("account.data.title")}>
      <div className="section-title-row">
        <div>
          <p className="eyebrow">{t("account.data.eyebrow")}</p>
          <h3>{t("account.data.title")}</h3>
          <p className="muted">{t("account.data.help")}</p>
        </div>
      </div>

      <p className="muted">{t("account.export.help")}</p>
      <button type="button" className="secondary" onClick={exportData} disabled={busy}>
        {t("account.export.button")}
      </button>

      <h4 className="profile-subhead">{t("account.delete.title")}</h4>
      <p className="muted">{t("account.delete.help", { email: currentUser.email })}</p>
      <p className="muted">{t("account.delete.whatHappens")}</p>
      <button type="button" className="secondary danger" onClick={requestCode} disabled={busy}>
        {t("account.delete.requestCode")}
      </button>

      {message ? <p className="notice" role="status">{message}</p> : null}
      {error ? <p className="error" role="alert">{error}</p> : null}

      {codeSent ? (
        <form onSubmit={confirm} className="admin-form field-action-row">
          <label>
            {t("account.delete.code")}
            <input
              autoComplete="one-time-code"
              inputMode="numeric"
              maxLength={6}
              pattern="[0-9]{6}"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              required
            />
          </label>
          <button type="submit" className="secondary danger" disabled={busy}>
            {t("account.delete.confirm")}
          </button>
        </form>
      ) : null}
    </section>
  );
}
