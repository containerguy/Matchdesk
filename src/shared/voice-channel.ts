/**
 * Sprachkanal-Links (Discord, TeamSpeak, Mumble) an Runden und Events.
 * Server (Validierung) und Client (Anzeige) nutzen dieselbe Regel, damit nie ein
 * `javascript:`- oder `data:`-Link als Knopf in der Oberfläche landet.
 */

export type VoiceChannelKind = "discord" | "teamspeak" | "mumble" | "link";

export const VOICE_URL_MAX_LENGTH = 500;

/** Erlaubte Schemata: Web-Links und die App-Links der drei Programme. */
const ALLOWED_PROTOCOLS = new Set(["https:", "discord:", "ts3server:", "mumble:"]);

const DISCORD_HOSTS = ["discord.gg", "discord.com", "discordapp.com"];

function hostMatches(hostname: string, domains: string[]) {
  const host = hostname.toLowerCase();
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/** Gibt die URL zurück, wenn sie als Sprachkanal-Link erlaubt ist, sonst null. */
export function parseVoiceUrl(value: string): URL | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > VOICE_URL_MAX_LENGTH) return null;
  // Keine Leer- oder Steuerzeichen (auch nicht mitten im Link).
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) return null;
  // https, ts3server und mumble brauchen einen Host; discord:// darf ohne auskommen (discord://-/channels/…).
  if (url.protocol !== "discord:" && !url.hostname) return null;
  return url;
}

export function isValidVoiceUrl(value: string) {
  return parseVoiceUrl(value) !== null;
}

/** Programm hinter dem Link, für Beschriftung und Symbol. */
export function voiceChannelKind(value: string): VoiceChannelKind {
  const url = parseVoiceUrl(value);
  if (!url) return "link";
  if (url.protocol === "discord:") return "discord";
  if (url.protocol === "ts3server:") return "teamspeak";
  if (url.protocol === "mumble:") return "mumble";
  if (hostMatches(url.hostname, DISCORD_HOSTS)) return "discord";
  return "link";
}

/** Normalisiert eine Eingabe: leer wird null, sonst getrimmt. */
export function normalizeVoiceUrl(value: string | null | undefined) {
  return value?.trim() ? value.trim() : null;
}
