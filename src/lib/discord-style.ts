// Qué muestra la tarjeta de Discord (Configuración → Extras → Compartir → Discord). Se guarda en localStorage y
// viaja con cada actualización de lo que suena (ver scrobbler.ts); el armado de la tarjeta es de discord.rs.

export type DiscordStatus = "name" | "state" | "details";

export interface DiscordStyle {
  showAlbum: boolean;
  showProgress: boolean;
  status: DiscordStatus;
  /** Buscar la portada en internet para mostrarla (apagado por defecto: envía artista y título). */
  showCover: boolean;
  button: boolean;
}

const KEY = "sonora:discordStyle";
export const DEFAULT_DISCORD_STYLE: DiscordStyle = { showAlbum: true, showProgress: true, status: "name", showCover: false, button: false };

export function getDiscordStyle(): DiscordStyle {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<DiscordStyle>;
    return {
      showAlbum: raw.showAlbum ?? DEFAULT_DISCORD_STYLE.showAlbum,
      showProgress: raw.showProgress ?? DEFAULT_DISCORD_STYLE.showProgress,
      status: raw.status === "state" || raw.status === "details" ? raw.status : "name",
      showCover: raw.showCover ?? DEFAULT_DISCORD_STYLE.showCover,
      button: raw.button ?? DEFAULT_DISCORD_STYLE.button,
    };
  } catch {
    return { ...DEFAULT_DISCORD_STYLE };
  }
}

export function setDiscordStyle(patch: Partial<DiscordStyle>): void {
  localStorage.setItem(KEY, JSON.stringify({ ...getDiscordStyle(), ...patch }));
}
