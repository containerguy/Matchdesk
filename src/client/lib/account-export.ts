import { ApiError } from "../errors/errors";

/** Lädt den Datenexport des eigenen Kontos und speichert ihn als Datei. */
export async function downloadAccountExport() {
  const response = await fetch("/api/auth/account/export", { credentials: "include" });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new ApiError({ code: body.error ?? "request_failed", status: response.status, body });
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") ?? "";
  const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? "matchdesk-meine-daten.json";
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
