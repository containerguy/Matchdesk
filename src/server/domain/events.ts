import { z } from "zod";
import { isValidVoiceUrl, voiceChannelKind, VOICE_URL_MAX_LENGTH } from "../../shared/voice-channel";

export const eventStatusSchema = z.enum(["open", "ready", "running", "cancelled", "archived"]);
export const startModeSchema = z.enum(["now", "scheduled"]);
export const participationStatusSchema = z.enum(["joined", "declined"]);

export type EventStatus = z.infer<typeof eventStatusSchema>;
export type StartMode = z.infer<typeof startModeSchema>;
export type ParticipationStatus = z.infer<typeof participationStatusSchema>;

/** 0042: Sprachkanal-Link (https, discord://, ts3server://, mumble://); "" = keiner. */
export const voiceUrlSchema = z
  .string()
  .trim()
  .max(VOICE_URL_MAX_LENGTH)
  .refine((value) => value === "" || isValidVoiceUrl(value), { message: "invalid voice url" });

export const eventInputSchema = z
  .object({
    gameTitle: z.string().trim().min(1).max(120),
    startMode: startModeSchema,
    startsAt: z.string().datetime().optional(),
    minPlayers: z.number().int().min(1).max(256),
    maxPlayers: z.number().int().min(1).max(256),
    details: z.string().trim().max(4000).optional(),
    /** 0042: eigener Sprachkanal; fehlt der Key oder ist er null/leer, gilt die Vorgabe des Events. */
    voiceUrl: voiceUrlSchema.nullable().optional(),
    /** Phase 15: explizite Bindung (null = bewusst keine); fehlt der Key, wird per Titel zugeordnet. */
    serverBindingId: z.string().min(1).max(64).nullable().optional(),
    /** 0025: Event der Runde (null = keinem Event); fehlt der Key, gilt das laufende Event (bei mehreren: das, bei dem der Anleger dabei ist). */
    mainEventId: z.string().min(1).max(64).nullable().optional(),
    /** Runde ohne Event: trotzdem alle per Push benachrichtigen (Standard: nein). */
    notifyAll: z.boolean().optional()
  })
  .superRefine((value, context) => {
    if (value.maxPlayers < value.minPlayers) {
      context.addIssue({
        code: "custom",
        message: "maxPlayers must be greater than or equal to minPlayers",
        path: ["maxPlayers"]
      });
    }

    if (value.startMode === "scheduled" && !value.startsAt) {
      context.addIssue({
        code: "custom",
        message: "startsAt is required for scheduled events",
        path: ["startsAt"]
      });
    }
  });

export type EventInput = z.infer<typeof eventInputSchema>;

type StatusInput = {
  status: EventStatus;
  startsAt: Date;
  joinedCount: number;
  minPlayers: number;
  now?: Date;
};

export function deriveEventStatus(input: StatusInput): EventStatus {
  if (input.status === "cancelled" || input.status === "archived") {
    return input.status;
  }

  const now = input.now ?? new Date();

  if (input.startsAt.getTime() <= now.getTime()) {
    return "running";
  }

  return input.joinedCount >= input.minPlayers ? "ready" : "open";
}

export function shouldAutoArchive(startsAt: Date, now = new Date(), archiveAfterHours = 8) {
  return now.getTime() >= startsAt.getTime() + archiveAfterHours * 60 * 60 * 1000;
}

/**
 * Audit-Metadaten ohne Sprachkanal-Link: TeamSpeak- und Mumble-Links können ein Passwort enthalten.
 * Im Protokoll steht nur, welches Programm gesetzt (oder dass der Link entfernt) wurde.
 */
export function redactVoiceUrl<T extends { voiceUrl?: string | null }>(data: T) {
  if (data.voiceUrl === undefined) return data;
  const value = data.voiceUrl?.trim();
  return { ...data, voiceUrl: value ? `[${voiceChannelKind(value)}]` : null };
}

/** Eigener Fehlercode, wenn nur der Sprachkanal-Link ungültig ist, damit die Oberfläche es sagen kann. */
export function invalidInputCode(error: z.ZodError, fallback: string) {
  return error.issues.length > 0 && error.issues.every((issue) => issue.path[0] === "voiceUrl")
    ? "ungueltiger_sprachkanal"
    : fallback;
}
