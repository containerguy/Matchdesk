/* @vitest-environment jsdom */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { KioskModulePanels } from "./runtime";
import type { KioskModulePanel } from "./types";

/** Baut eine eindeutige `data:`-URL für client.mjs, damit der Modul-Cache in `runtime.ts` Tests nicht mischt. */
function clientModuleUrl(body: string, nonce: string) {
  const src = `// ${nonce}\n${body}`;
  return `data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`;
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function render(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  await act(async () => {
    root.render(element);
    await flush();
  });
  return {
    container,
    rerender: async (next: React.ReactElement) => {
      await act(async () => {
        root.render(next);
        await flush();
      });
    },
    cleanup: async () => {
      await act(async () => {
        root.unmount();
        await flush();
      });
      container.remove();
    }
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

function panel(clientUrl: string, data: unknown): KioskModulePanel {
  return { id: "demo", version: "1.0.0", name: "Demo", clientUrl, i18n: { de: { "k.title": "Turnier {name}" }, en: {} }, data };
}

describe("KioskModulePanels", () => {
  it("rendert die Kiosk-Tafel mit den Daten vom Server und den Texten des Moduls", async () => {
    const url = clientModuleUrl(
      `export default (host) => ({
        Kiosk: (props) => host.React.createElement("p", { className: "kiosk-demo" },
          host.t("k.title", { name: props.data.name }) + " / " + (props.mainEvent ? props.mainEvent.name : "alle"))
      });`,
      "kiosk-props"
    );
    const rendered = await render(<KioskModulePanels panels={[panel(url, { name: "Cup" })]} locale="de" mainEvent={{ id: "m-1", name: "LAN" }} />);
    expect(rendered.container.querySelector(".kiosk-demo")?.textContent).toBe("Turnier Cup / LAN");
    expect(rendered.container.querySelector("section.kiosk-module-panel")?.getAttribute("aria-label")).toBe("Demo");
    await rendered.cleanup();
  });

  it("blendet eine abstürzende Tafel ohne Fehlerblock aus", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const url = clientModuleUrl(
      `export default () => ({ Kiosk: () => { throw new Error("kaputt"); } });`,
      "kiosk-absturz"
    );
    const rendered = await render(<KioskModulePanels panels={[panel(url, {})]} locale="de" mainEvent={null} />);
    expect(rendered.container.querySelector('[role="alert"]')).toBeNull();
    expect(rendered.container.querySelector("section.kiosk-module-panel")?.textContent).toBe("");
    expect(consoleError).toHaveBeenCalled();
    await rendered.cleanup();
  });
});
