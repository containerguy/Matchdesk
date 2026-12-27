/* @vitest-environment jsdom */
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { I18nProvider } from "../i18n/I18nContext";
import { VoiceChannelLink } from "./VoiceChannel";

let container: HTMLDivElement;
let root: Root;

function render(node: React.ReactNode) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(<I18nProvider locale="de">{node}</I18nProvider>);
  });
}

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("VoiceChannelLink", () => {
  it("öffnet Discord-Webeinladungen in neuem Tab ohne Referrer", () => {
    render(<VoiceChannelLink url="https://discord.gg/lan" kind="discord" />);
    const link = container.querySelector("a")!;
    expect(link.getAttribute("href")).toBe("https://discord.gg/lan");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.textContent).toContain("Discord");
  });

  it("lässt App-Links vom Betriebssystem öffnen", () => {
    render(<VoiceChannelLink url="ts3server://ts.example.org" kind="teamspeak" />);
    const link = container.querySelector("a")!;
    expect(link.getAttribute("target")).toBeNull();
    expect(link.textContent).toContain("TeamSpeak");
  });

  it("zeigt bei unbekannten Web-Links den Host", () => {
    render(<VoiceChannelLink url="https://meet.example.org/raum" kind="link" />);
    expect(container.querySelector("a")!.textContent).toContain("Sprachkanal (meet.example.org)");
  });

  it("rendert nichts für unsichere Links", () => {
    render(<VoiceChannelLink url="javascript:alert(1)" kind="link" />);
    expect(container.querySelector("a")).toBeNull();
  });
});
