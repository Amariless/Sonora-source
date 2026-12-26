// @ts-nocheck
// Sonora: `player.mediaCollection`, `player.playlistCollection` y las listas que arman los guiones de una skin
// (`newPlaylist`, `appendItem`). Con esto funcionan su buscador y su lista de playlists. La app manda solo
// títulos, artistas, álbumes y géneros: ni rutas ni direcciones. Cada canción se nombra por su posición.

/** [título, artista, álbum, género, artista del álbum, segundos] */
export type LibTrack = [string, string, string, string, string, number];
export type Library = { tracks: LibTrack[]; lists: { name: string; ids: number[] }[] };

const FIELDS: Record<string, number> = {
  title: 0, name: 0,
  author: 1, artist: 1,
  album: 2, "wm/albumtitle": 2,
  genre: 3, "wm/genre": 3,
  "wm/albumartist": 4, albumartist: 4,
};

/** `wrap` es `wmpObject` de runtime.ts; `library` se lee en cada llamada porque llega después. */
export function libraryObjects(library: () => Library, wrap: (name: string, members: object) => any) {
  const ownedLists = new WeakMap<object, { name: string; ids: number[] }>();
  const mediaIds = new WeakMap<object, number>();
  const medias = new Map<number, object>();

  const clockOf = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

  function info(id: number, attr: unknown): string {
    const track = library().tracks[id];
    if (!track) return "";
    const name = String(attr).toLowerCase();
    if (name in FIELDS) return track[FIELDS[name]];
    if (name === "duration") return String(track[5]);
    if (name === "mediatype") return "audio";
    return "";
  }

  function media(id: number) {
    let m = medias.get(id);
    if (!m) {
      m = wrap("media", {
        get name() { return info(id, "title"); },
        get duration() { return library().tracks[id]?.[5] ?? 0; },
        get durationstring() { return clockOf(library().tracks[id]?.[5] ?? 0); },
        sourceurl: "",
        getiteminfo: (attr: unknown) => info(id, attr),
        getiteminfobyatom: (atom: unknown) => info(id, atom),
        setiteminfo: () => {},
        isidentical: (other: unknown) => mediaIds.get(other as object) === id,
      });
      mediaIds.set(m, id);
      medias.set(id, m);
    }
    return m;
  }

  function playlist(name: string, ids: number[]) {
    const data = { name, ids };
    const self = wrap("playlist", {
      get name() { return data.name; },
      set name(v: unknown) { data.name = String(v); },
      get count() { return data.ids.length; },
      item: (i: unknown) => media(data.ids[Number(i)] ?? -1),
      appenditem: (m: object) => {
        const id = mediaIds.get(m);
        if (id !== undefined) data.ids.push(id);
      },
      removeitem: (m: object) => {
        const at = data.ids.indexOf(mediaIds.get(m) ?? -1);
        if (at >= 0) data.ids.splice(at, 1);
      },
      clear: () => void (data.ids = []),
      getiteminfo: (attr: unknown) => (/^(title|name)$/i.test(String(attr)) ? data.name : ""),
      setiteminfo: () => {},
      isidentical: (other: unknown) => other === self,
    });
    ownedLists.set(self, data);
    return self;
  }

  const all = () => library().tracks.map((_, id) => id);
  const where = (field: number, value: unknown) => {
    const wanted = String(value).toLowerCase();
    return playlist(String(value), all().filter((id) => library().tracks[id][field].toLowerCase() === wanted));
  };

  const mediacollection = wrap("player.mediaCollection", {
    getall: () => playlist("", all()),
    getbyattribute: (attr: unknown, value: unknown) => {
      const name = String(attr).toLowerCase();
      if (name === "mediatype") return playlist(String(value), String(value).toLowerCase() === "audio" ? all() : []);
      return name in FIELDS ? where(FIELDS[name], value) : playlist("", []);
    },
    getbyname: (v: unknown) => where(0, v),
    getbyauthor: (v: unknown) => where(1, v),
    getbyalbum: (v: unknown) => where(2, v),
    getbygenre: (v: unknown) => where(3, v),
    getmediaatom: (name: unknown) => String(name),
  });

  /** Los objetos de IWMPPlaylistArray: `count` e `item(i)`. */
  const array = (lists: { name: string; ids: number[] }[]) =>
    wrap("playlists", {
      get count() { return lists.length; },
      item: (i: unknown) => playlist(lists[Number(i)]?.name ?? "", [...(lists[Number(i)]?.ids ?? [])]),
    });
  const playlistcollection = wrap("player.playlistCollection", {
    getall: () => array(library().lists),
    getbyname: (name: unknown) => array(library().lists.filter((l) => l.name === String(name))),
  });

  return {
    mediacollection,
    playlistcollection,
    newplaylist: (name: unknown) => playlist(String(name ?? ""), []),
    /** Las canciones de una lista armada aquí, o null si es la cola de la app u otra cosa. */
    owned: (list: unknown) => (list && typeof list === "object" ? (ownedLists.get(list) ?? null) : null),
  };
}
