import { describe, expect, it } from "vitest";
import { isValidVoiceUrl, normalizeVoiceUrl, voiceChannelKind } from "./voice-channel";

describe("Sprachkanal-Links", () => {
  it("akzeptiert Discord, TeamSpeak, Mumble und https", () => {
    for (const url of [
      "https://discord.gg/abc123",
      "https://discord.com/channels/1/2",
      "discord://-/channels/1/2",
      "ts3server://ts.example.org?port=9987&channel=LAN",
      "mumble://mumble.example.org:64738/LAN",
      "https://meet.example.org/raum"
    ]) {
      expect(isValidVoiceUrl(url), url).toBe(true);
    }
  });

  it("lehnt gefährliche und kaputte Links ab", () => {
    for (const url of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "http://discord.gg/abc",
      "file:///etc/passwd",
      "https://",
      "ts3server://",
      "mumble:",
      "discord.gg/abc",
      "https://discord.gg/a b",
      "https://discord.gg/\nabc",
      `https://example.org/${"a".repeat(500)}`,
      ""
    ]) {
      expect(isValidVoiceUrl(url), url).toBe(false);
    }
  });

  it("erkennt das Programm", () => {
    expect(voiceChannelKind("https://discord.gg/abc")).toBe("discord");
    expect(voiceChannelKind("https://ptb.discord.com/channels/1/2")).toBe("discord");
    expect(voiceChannelKind("https://discord.gg.evil.example/abc")).toBe("link");
    expect(voiceChannelKind("https://notdiscord.com/abc")).toBe("link");
    expect(voiceChannelKind("discord://-/channels/1/2")).toBe("discord");
    expect(voiceChannelKind("ts3server://ts.example.org")).toBe("teamspeak");
    expect(voiceChannelKind("mumble://m.example.org")).toBe("mumble");
    expect(voiceChannelKind("javascript:alert(1)")).toBe("link");
  });

  it("normalisiert leere Eingaben zu null", () => {
    expect(normalizeVoiceUrl("  ")).toBeNull();
    expect(normalizeVoiceUrl(null)).toBeNull();
    expect(normalizeVoiceUrl(" https://discord.gg/x ")).toBe("https://discord.gg/x");
  });
});
