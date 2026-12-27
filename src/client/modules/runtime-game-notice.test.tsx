/* @vitest-environment jsdom */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { ModuleGameNotices, ModuleRuntimeProvider } from "./runtime";
import type { RuntimeModuleInfo } from "./types";
import type { User } from "../types/core";

const user: User = {
  id: "u-1",
  phoneNumber: "+491700000000",
  username: "anna",
  displayName: "Anna",
  email: "anna@example.test",
  role: "user",
  notificationsEnabled: false,
  locale: "de",
  deletedAt: null
} as unknown as User;

/** Baut eine eindeutige `data:`-URL für client.mjs, damit der Modul-Cache in `runtime.ts` Tests nicht mischt. */
function clientModuleUrl(body: string, nonce: string) {
  const src = `// ${nonce}\n${body}`;
  return `data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`;
}

function moduleInfo(overrides: Partial<RuntimeModuleInfo> & { clientUrl: string }): RuntimeModuleInfo {
  return {
    id: "demo",
    version: "1.0.0",
    name: "Demo",
    adminPage: false,
    gameNotice: true,
    permissions: [],
    menu: [],
    i18n: { de: {}, en: {} },
    ...overrides
  };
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

function withRuntime(modules: RuntimeModuleInfo[], children: React.ReactNode, currentUser: User | null = user) {
  return (
    <ModuleRuntimeProvider modules={modules} user={currentUser} locale="de">
      {children}
    </ModuleRuntimeProvider>
  );
}

describe("ModuleGameNotices", () => {
  it("rendert nichts ohne Module oder ohne Anmeldung", async () => {
    const url = clientModuleUrl(
      `export default (host) => ({ GameNotice: () => host.React.createElement("span", { className: "game-notice-demo" }, "x") });`,
      "ohne-anmeldung"
    );
    const rendered = await render(
      <div className="row">
        {withRuntime([], <ModuleGameNotices gameTitle="Valheim" mainEventId={null} gameEventId="g-1" />)}
        {withRuntime([moduleInfo({ clientUrl: url })], <ModuleGameNotices gameTitle="Valheim" mainEventId={null} gameEventId="g-1" />, null)}
      </div>
    );
    expect(rendered.container.innerHTML).toBe('<div class="row"></div>');
    await rendered.cleanup();
  });

  it("gibt Spiel, Event und Runde an den Slot weiter", async () => {
    const url = clientModuleUrl(
      `export default (host) => ({
        GameNotice: (props) => host.React.createElement(
          "span",
          { className: "game-notice-demo" },
          props.gameTitle + "|" + props.mainEventId + "|" + props.gameEventId + "|" + props.user.username
        )
      });`,
      "game-props"
    );
    const rendered = await render(
      withRuntime(
        [moduleInfo({ clientUrl: url })],
        <>
          <ModuleGameNotices gameTitle="Valheim" mainEventId="m-1" gameEventId="g-1" />
          <ModuleGameNotices gameTitle="Counter-Strike 2" mainEventId={null} gameEventId={null} />
        </>
      )
    );
    const notices = Array.from(rendered.container.querySelectorAll(".game-notice-demo")).map((el) => el.textContent);
    expect(notices).toEqual(["Valheim|m-1|g-1|anna", "Counter-Strike 2|null|null|anna"]);
    await rendered.cleanup();
  });

  it("zeigt kein Modul ohne das Kennzeichen gameNotice", async () => {
    const url = clientModuleUrl(
      `export default (host) => ({ GameNotice: () => host.React.createElement("span", { className: "game-notice-demo" }, "x") });`,
      "game-ohne-kennzeichen"
    );
    const rendered = await render(
      withRuntime([moduleInfo({ clientUrl: url, gameNotice: false })], <ModuleGameNotices gameTitle="Valheim" mainEventId={null} gameEventId={null} />)
    );
    await flush();
    expect(rendered.container.querySelector(".game-notice-demo")).toBeNull();
    await rendered.cleanup();
  });

  it("host.GameNotices bettet die Hinweise anderer Module ein, aber nicht das eigene", async () => {
    const owner = clientModuleUrl(
      `export default (host) => ({
        GameNotice: (props) => host.React.createElement("span", { className: "game-notice-demo" }, "owner:" + props.gameTitle + ":" + props.mainEventId + ":" + props.gameEventId)
      });`,
      "host-owner"
    );
    const embedding = clientModuleUrl(
      `export default (host) => ({
        GameNotice: () => host.React.createElement("span", { className: "game-notice-demo" }, "selbst"),
        Notice: () => host.GameNotices
          ? host.React.createElement(host.GameNotices, { gameTitle: "Valheim", mainEventId: "m-9" })
          : null
      });`,
      "host-embedding"
    );
    const { ModuleNotices } = await import("./runtime");
    const modules = [
      moduleInfo({ id: "presence", clientUrl: owner }),
      moduleInfo({ id: "polls", clientUrl: embedding, startNotice: true })
    ];
    const rendered = await render(withRuntime(modules, <ModuleNotices modules={modules} locale="de" user={user} />));
    await act(async () => {
      await flush();
    });
    const notices = Array.from(rendered.container.querySelectorAll(".game-notice-demo")).map((el) => el.textContent);
    expect(notices).toEqual(["owner:Valheim:m-9:null"]);
    await rendered.cleanup();
  });

  it("lässt die Zeile stehen, wenn das Modul abstürzt", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const url = clientModuleUrl(`export default () => ({ GameNotice: () => { throw new Error("kaputt"); } });`, "game-abstuerzend");
    const rendered = await render(
      <div className="row">
        <span>Runde</span>
        {withRuntime([moduleInfo({ clientUrl: url })], <ModuleGameNotices gameTitle="Valheim" mainEventId={null} gameEventId="g-1" />)}
      </div>
    );
    expect(rendered.container.textContent).toBe("Runde");
    expect(rendered.container.querySelector('[role="alert"]')).toBeNull();
    expect(consoleError).toHaveBeenCalled();
    await rendered.cleanup();
  });
  it("verschachtelte host.GameNotices in einem GameNotice rendern nichts (keine Endlosschleife)", async () => {
    const a = clientModuleUrl(
      `export default (host) => ({
        GameNotice: () => host.React.createElement("span", { className: "game-notice-demo" }, "a",
          host.GameNotices ? host.React.createElement(host.GameNotices, { gameTitle: "Valheim" }) : null)
      });`,
      "nested-a"
    );
    const b = clientModuleUrl(
      `export default (host) => ({
        GameNotice: () => host.React.createElement("span", { className: "game-notice-demo" }, "b",
          host.GameNotices ? host.React.createElement(host.GameNotices, { gameTitle: "Valheim" }) : null)
      });`,
      "nested-b"
    );
    const modules = [moduleInfo({ id: "a", clientUrl: a }), moduleInfo({ id: "b", clientUrl: b })];
    const rendered = await render(withRuntime(modules, <ModuleGameNotices gameTitle="Valheim" mainEventId={null} gameEventId={null} />));
    await act(async () => {
      await flush();
    });
    const notices = Array.from(rendered.container.querySelectorAll(".game-notice-demo")).map((el) => el.textContent);
    expect(notices).toEqual(["a", "b"]);
    await rendered.cleanup();
  });
});
