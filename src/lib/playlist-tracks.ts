import { api, type TrackRow } from "./invoke";
import { getAllTracksCached } from "./track-cache";

/** Las canciones de un archivo de playlist que están en la biblioteca (por ruta y, si no, por nombre de archivo). */
export async function playlistTracks(path: string): Promise<TrackRow[]> {
  const parsed = (await api.loadPlaylistFile(path)) as { entries: { path: string }[] };
  const all = await getAllTracksCached();
  const byPath = new Map(all.map((track) => [track.path, track]));
  const byName = new Map(all.map((track) => [track.path.split(/[\\/]/).pop()!.toLowerCase(), track]));
  return parsed.entries
    .map((e) => byPath.get(e.path) ?? byName.get(e.path.split(/[\\/]/).pop()!.toLowerCase()))
    .filter((track): track is TrackRow => track !== undefined);
}
