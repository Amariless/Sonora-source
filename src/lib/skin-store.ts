// Lo que el explorador de skins pide a la parte nativa (src-tauri/src/skin_store.rs) y qué skin de la lista
// corresponde a cada una de las ya importadas. Nada de esto se conecta a internet hasta que se abre el explorador.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { installedSkins } from "./mini-skin";

export type SkinKind = "winamp" | "wmp";

export interface StoreSkin {
  /** Ficha de archive.org (Winamp) o huella del archivo (Windows Media Player). */
  id: string;
  name: string;
  /** Con qué se pide la miniatura. */
  thumb: string;
  author?: string;
  downloads?: number;
}

export interface SkinPage {
  items: StoreSkin[];
  more: boolean;
}

export const openStore = () => invoke<void>("skin_store_open");

export async function searchWinamp(query: string, sort: "popular" | "name", page: number, hideAdult: boolean): Promise<SkinPage> {
  const found = await invoke<{ items: { id: string; name: string; author?: string; downloads: number }[]; more: boolean }>("skin_store_search", {
    query,
    sort,
    page,
    hideAdult,
  });
  return { more: found.more, items: found.items.map((s) => ({ ...s, thumb: s.id })) };
}

export async function wmpCatalog(): Promise<{ items: StoreSkin[]; stale: boolean }> {
  const list = await invoke<{ items: { name: string; sha1: string; preview: string | null }[]; stale: boolean }>("skin_store_wmp");
  return { stale: list.stale, items: list.items.map((s) => ({ id: s.sha1, name: s.name, thumb: s.preview ?? "" })) };
}

export const skinThumb = (kind: SkinKind, id: string) => invoke<string>("skin_store_thumb", { kind, id });
export const downloadSkin = (kind: SkinKind, id: string) => invoke<string>("skin_store_download", { kind, id });
export const discardDownload = (path: string) => invoke<void>("skin_store_discard", { path });

export const onSkinProgress = (cb: (key: string, received: number, total: number) => void) =>
  listen<{ key: string; received: number; total: number }>("skin-store-progress", (e) => cb(e.payload.key, e.payload.received, e.payload.total));

// ---- Cuáles ya están ----

const ADDED_KEY = "sonora:skinStore";

function added(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(ADDED_KEY) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

export function rememberAdded(kind: SkinKind, id: string, themeId: string) {
  localStorage.setItem(ADDED_KEY, JSON.stringify({ ...added(), [`${kind}:${id}`]: themeId }));
}

/** El id, en la lista de importadas, de esta skin del explorador; `null` si no está. */
export function addedSkin(kind: SkinKind, id: string): string | null {
  const themeId = added()[`${kind}:${id}`];
  return themeId && installedSkins().some((t) => t.id === themeId) ? themeId : null;
}
