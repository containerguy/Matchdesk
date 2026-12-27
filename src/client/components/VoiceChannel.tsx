import React, { useState } from "react";
import { isValidVoiceUrl, parseVoiceUrl, type VoiceChannelKind } from "../../shared/voice-channel";
import { useI18n } from "../i18n/I18nContext";
import type { MessageKey } from "../i18n/catalog/index";

export function voiceKindLabelKey(kind: VoiceChannelKind): MessageKey {
  return `voice.kind.${kind}` as MessageKey;
}

/**
 * Knopf „Discord“/„TeamSpeak“/„Mumble“ zum Sprachkanal. Rendert nichts, wenn der Link nicht
 * den erlaubten Schemata entspricht (zweite Sicherung neben der Server-Validierung).
 */
export function VoiceChannelLink({
  url,
  kind,
  className = "secondary voice-channel-link"
}: {
  url: string;
  kind: VoiceChannelKind;
  className?: string;
}) {
  const { t } = useI18n();
  const parsed = parseVoiceUrl(url);
  if (!parsed) return null;
  // Unbekannte Web-Links tragen den Host in der Beschriftung, damit niemand blind auf eine fremde Seite klickt.
  const app = kind === "link" ? `${t(voiceKindLabelKey(kind))} (${parsed.hostname})` : t(voiceKindLabelKey(kind));
  // Web-Links in neuem Tab; App-Links (discord://, ts3server://, mumble://) öffnet das Betriebssystem.
  const external = url.trim().toLowerCase().startsWith("https:");

  return (
    <a
      className={`button-link ${className}`}
      href={url.trim()}
      aria-label={t("voice.join.aria", { app })}
      title={url.trim()}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : { rel: "noreferrer" })}
    >
      <span aria-hidden="true">🎧</span>
      {app}
    </a>
  );
}

/** Eingabe eines Sprachkanal-Links mit Speichern-Knopf (Runde oder Event-Vorgabe). */
export function VoiceChannelEditor({
  initial,
  label,
  help,
  saveLabel,
  busy,
  onSave
}: {
  initial: string;
  label: string;
  help: string;
  saveLabel: string;
  busy?: boolean;
  onSave: (voiceUrl: string | null) => void;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState(initial);
  const trimmed = value.trim();
  const invalid = trimmed !== "" && !isValidVoiceUrl(trimmed);

  return (
    <form
      className="form-grid voice-channel-editor"
      onSubmit={(event) => {
        event.preventDefault();
        if (invalid) return;
        onSave(trimmed || null);
      }}
    >
      <label>
        {label}
        <input
          type="url"
          inputMode="url"
          value={value}
          maxLength={500}
          placeholder={t("voice.input.placeholder")}
          aria-invalid={invalid || undefined}
          onChange={(ev) => setValue(ev.target.value)}
        />
      </label>
      <p className="muted">{help}</p>
      {invalid ? (
        <p className="error" role="alert">
          {t("voice.input.invalid")}
        </p>
      ) : null}
      <button type="submit" className="secondary" disabled={busy || invalid || trimmed === initial.trim()}>
        {saveLabel}
      </button>
    </form>
  );
}
