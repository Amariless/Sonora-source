// Configuración → Compartir. Conectar y desconectar valen al momento: las claves se guardan del lado de Rust y nunca vuelven a la interfaz.

import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { escapeHtml } from "../lib/escape-html";
import { t } from "../lib/i18n";
import { getDiscordStyle, setDiscordStyle, type DiscordStatus } from "../lib/discord-style";
import { createStyledSelect } from "../lib/styled-select";

interface Status {
  listenbrainzUser: string | null;
  listenbrainzServer: string | null;
  lastfmUser: string | null;
  lastfmWaiting: boolean;
  discordOn: boolean;
  /** La app trae sus claves: al usuario no se le pide ninguna. */
  lastfmBuiltIn: boolean;
  discordBuiltIn: boolean;
}

const field = (id: string, label: string, secret: boolean) =>
  `<input type="${secret ? "password" : "text"}" id="${id}" class="sharing__input" placeholder="${label}" aria-label="${label}" autocomplete="off" spellcheck="false" />`;

// Distintivos de cada servicio: dibujos propios (no los logotipos oficiales), con el color de la marca.
const LOGOS: Record<string, string> = {
  discord: `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M7.2 6.6c1.5-.7 3.1-1.1 4.8-1.2 1.7.1 3.3.5 4.8 1.2 1.4 2.2 2.1 4.700 2 7.500-1.100.9-2.400 1.500-3.800 1.800l-.8-1.300c.5-.2 1-.4 1.400-.7-1.100.5-2.300.8-3.600.8s-2.500-.3-3.600-.8c.4.3.9.5 1.400.7l-.8 1.300c-1.400-.3-2.700-.9-3.800-1.800-.1-2.800.6-5.300 2-7.500z"/><circle cx="9.300" cy="11.600" r="1.300" fill="#5865f2"/><circle cx="14.700" cy="11.600" r="1.300" fill="#5865f2"/></svg>`,
  listenbrainz: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.500 15v-3a7.500 7.500 0 0 1 15 0v3"/><rect x="3.500" y="14" width="4" height="6" rx="1.500" fill="currentColor"/><rect x="16.500" y="14" width="4" height="6" rx="1.500" fill="currentColor"/></svg>`,
  lastfm: `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><text x="12" y="16.500" text-anchor="middle" font-family="Inter, sans-serif" font-size="12" font-weight="800" fill="currentColor" letter-spacing="-0.500">fm</text></svg>`,
};

interface ServiceCard {
  id: "discord" | "listenbrainz" | "lastfm";
  name: string;
  /** Una línea que dice qué hace. */
  about: string;
  /** Lo que muestra la pastilla de estado (vacío = sin conectar). */
  state: string;
  body: string;
  hint: string;
  /** Opciones extra que van dentro de la misma tarjeta. */
  extra?: string;
}

function service(card: ServiceCard): string {
  return `
    <section class="sharing__service${card.state ? " is-on" : ""}" data-service="${card.id}">
      <header class="sharing__head">
        <span class="sharing__logo sharing__logo--${card.id}">${LOGOS[card.id]}</span>
        <div class="sharing__title"><strong>${card.name}</strong><span class="sharing__about">${card.about}</span></div>
        ${card.state ? `<span class="sharing__state"><i aria-hidden="true"></i>${card.state}</span>` : ""}
      </header>
      <div class="sharing__row">${card.body}</div>
      ${card.hint ? `<div class="settings-desc sharing__hint">${card.hint}</div>` : ""}
      ${card.extra ?? ""}
    </section>`;
}

const connectedAs = (user: string) => escapeHtml(t("sharing.connectedAs", { user }));
const button = (action: string, label: string) => `<button type="button" class="btn-secondary" data-share="${action}">${label}</button>`;

export function mountSharingPanel(panel: HTMLElement) {
  panel.innerHTML = `
    <h2>Compartir lo que escuchas</h2>
    <div class="settings-desc" style="margin-bottom:6px;">Todo apagado hasta que conectes una cuenta tuya. Una canción se anota al escuchar la mitad o 4 minutos.</div>
    <div class="sharing"></div>
    <div class="sharing__error" role="alert"></div>`;
  const body = panel.querySelector<HTMLDivElement>(".sharing")!;
  const error = panel.querySelector<HTMLDivElement>(".sharing__error")!;

  const render = (status: Status) => {
    const listenbrainz = status.listenbrainzUser
      ? service({
          id: "listenbrainz",
          name: "ListenBrainz",
          about: "Tu historial de escucha, abierto y sin publicidad",
          state: connectedAs(status.listenbrainzUser),
          body: button("lb-off", "Desconectar"),
          hint: status.listenbrainzServer ? `<span>Servidor propio:</span> <code data-no-i18n>${escapeHtml(status.listenbrainzServer)}</code>` : "",
        })
      : service({
          id: "listenbrainz",
          name: "ListenBrainz",
          about: "Tu historial de escucha, abierto y sin publicidad",
          state: "",
          body: field("share-lb-token", "Token de usuario", true) + button("lb-on", "Conectar"),
          hint: "El token está en listenbrainz.org, en los ajustes de tu cuenta.",
          extra: `<details class="sharing__advanced">
            <summary>Usar un servidor propio</summary>
            <div class="sharing__row">${field("share-lb-server", "https://mi-servidor.ejemplo", false)}</div>
            <div class="settings-desc sharing__hint">Para servidores compatibles con ListenBrainz (por ejemplo uno que alojas tú). Déjalo vacío para usar listenbrainz.org. El token se envía a ese servidor.</div>
          </details>`,
        });
    // Last.fm pide una suscripción Pro para crear claves de API: sin claves propias de la app no se ofrece
    // (solo se ve si ya hay una sesión, o si la app trae sus claves en sharing-keys.json).
    const lastfmAbout = "Tu historial de escucha de siempre";
    const lastfm = status.lastfmUser
      ? service({ id: "lastfm", name: "Last.fm", about: lastfmAbout, state: connectedAs(status.lastfmUser), body: button("fm-off", "Desconectar"), hint: "" })
      : status.lastfmWaiting
        ? service({
            id: "lastfm",
            name: "Last.fm",
            about: lastfmAbout,
            state: "",
            body: button("fm-finish", "Ya autoricé") + button("fm-off", "Cancelar"),
            hint: "Aprueba el permiso en la página que se abrió en el navegador y vuelve aquí.",
          })
        : status.lastfmBuiltIn
          ? service({
              id: "lastfm",
              name: "Last.fm",
              about: lastfmAbout,
              state: "",
              body: button("fm-on", "Iniciar sesión"),
              hint: "Se abre Last.fm en tu navegador: inicias sesión, aceptas y listo.",
            })
          : "";
    const shownWhile = "Se ve mientras Discord esté abierto en este equipo.";
    const discordAbout = "Muestra lo que suena en tu perfil";
    const discord = status.discordOn
      ? service({ id: "discord", name: "Discord", about: discordAbout, state: "Activado", body: button("discord-off", "Desactivar"), hint: shownWhile })
      : status.discordBuiltIn
        ? service({ id: "discord", name: "Discord", about: discordAbout, state: "", body: button("discord-on", "Activar"), hint: shownWhile })
        : service({
            id: "discord",
            name: "Discord",
            about: discordAbout,
            state: "",
            body: field("share-discord-id", "Application ID", false) + button("discord-on", "Activar"),
            hint: "Crea una aplicación en discord.com/developers/applications y copia su Application ID. El nombre que le pongas es el que verán en tu perfil.",
          });
    body.innerHTML = discord + listenbrainz + lastfm;
    if (status.discordOn) mountDiscordOptions();
  };

  // Cómo se ve la tarjeta en Discord. Se guarda al tocarlo y se ve en el siguiente segundo (ver scrobbler.ts).
  function mountDiscordOptions() {
    const style = getDiscordStyle();
    const host = body.querySelector<HTMLElement>('[data-service="discord"]');
    if (!host) return;
    const options = document.createElement("div");
    options.className = "sharing__options";
    const toggle = (id: string, label: string, on: boolean) =>
      `<label class="sharing__option"><span>${label}</span><span class="switch"><input type="checkbox" id="${id}"${on ? " checked" : ""} /><span></span></span></label>`;
    options.innerHTML =
      `<div class="sharing__option"><span>Texto junto a tu nombre</span><div id="discord-status-slot"></div></div>` +
      toggle("discord-opt-album", "Mostrar el álbum", style.showAlbum) +
      toggle("discord-opt-progress", "Mostrar la barra de progreso", style.showProgress) +
      toggle("discord-opt-cover", "Mostrar la portada de la canción", style.showCover) +
      `<div class="settings-desc sharing__hint sharing__warn">La busca en internet (iTunes) con el artista y el título, así que esos datos salen de tu equipo. Puede no encontrarla en todas las canciones; en ese caso se ve el logo de Sonora.</div>` +
      toggle("discord-opt-button", "Botón «Descargar Sonora» (lo ven los demás)", style.button);
    host.appendChild(options);
    const select = createStyledSelect({
      options: [
        { value: "name", label: "Sonora" },
        { value: "state", label: "El artista" },
        { value: "details", label: "La canción" },
      ],
      value: style.status,
      onChange: (v) => setDiscordStyle({ status: v as DiscordStatus }),
    });
    options.querySelector("#discord-status-slot")!.appendChild(select.el);
    const bind = (id: string, key: "showAlbum" | "showProgress" | "showCover" | "button") =>
      options.querySelector<HTMLInputElement>(`#${id}`)!.addEventListener("change", (e) => setDiscordStyle({ [key]: (e.target as HTMLInputElement).checked }));
    bind("discord-opt-album", "showAlbum");
    bind("discord-opt-progress", "showProgress");
    bind("discord-opt-cover", "showCover");
    bind("discord-opt-button", "button");
  }

  let status: Status | null = null;
  let polling = 0;
  const refresh = async () => {
    status = await invoke<Status>("scrobble_status");
    render(status);
    waitForApproval(status.lastfmWaiting);
  };
  // Tras aprobar en el navegador no hace falta pulsar nada: se va preguntando hasta que Last.fm diga que sí.
  function waitForApproval(waiting: boolean) {
    window.clearInterval(polling);
    if (!waiting) return;
    let tries = 0;
    polling = window.setInterval(async () => {
      if (!panel.isConnected || ++tries > 60) return window.clearInterval(polling);
      try {
        await invoke("lastfm_finish");
      } catch {
        return; // todavía no la aprobó
      }
      window.clearInterval(polling);
      error.textContent = "";
      await refresh();
      void emit("sharing-changed");
    }, 3000);
  }
  const value = (id: string) => body.querySelector<HTMLInputElement>(`#${id}`)?.value.trim() ?? "";

  const actions: Record<string, () => Promise<unknown> | null> = {
    "lb-on": () =>
      value("share-lb-token") ? invoke("listenbrainz_connect", { token: value("share-lb-token"), server: value("share-lb-server") || null }) : null,
    "lb-off": () => invoke("listenbrainz_disconnect"),
    "fm-on": () =>
      status?.lastfmBuiltIn
        ? invoke("lastfm_start", { apiKey: null, secret: null })
        : value("share-fm-key") && value("share-fm-secret")
        ? invoke("lastfm_start", { apiKey: value("share-fm-key"), secret: value("share-fm-secret") })
        : null,
    "fm-finish": () => invoke("lastfm_finish"),
    "fm-off": () => invoke("lastfm_disconnect"),
    "discord-on": () =>
      status?.discordBuiltIn || value("share-discord-id")
        ? invoke("discord_set", { enabled: true, appId: value("share-discord-id") || null })
        : null,
    "discord-off": () => invoke("discord_set", { enabled: false, appId: null }),
  };

  body.addEventListener("click", async (e) => {
    const clicked = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-share]");
    if (!clicked) return;
    const request = actions[clicked.dataset.share!]?.();
    if (!request) return;
    error.textContent = "";
    clicked.disabled = true;
    try {
      await request;
      await refresh();
      void emit("sharing-changed");
    } catch (err) {
      error.textContent = String(err);
      clicked.disabled = false;
    }
  });
  body.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      e.target.closest(".sharing__service")?.querySelector<HTMLButtonElement>(".sharing__row [data-share]")?.click();
    }
  });

  void refresh().catch((err) => (error.textContent = String(err)));
}
