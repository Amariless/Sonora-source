import { Emitter, integerToTime, num, toBool } from "../../utils";
import { sonora, Track } from "../AudioPlayer";
import { UIRoot } from "../../UIRoot";
import ConfigAttribute from "./ConfigAttribute";

// import * as jsmediatags from 'jsmediatags';

/**
 * Non GUI element.
 * Hold tracs.
 * It still exist (not interfered) when skin changed
 */
export class PlEdit {
  static GUID = "345beebc49210229b66cbe90d9799aa4";
  // taken from lib/pldir.mi
  static guid = "{345BEEBC-0229-4921-90BE-6CB6A49A79D9}";
  _uiRoot: UIRoot;
  _tracks: Track[] = [];
  _trackCounter: number = 1;
  _currentIndex: number = -1;
  _selection: number[] = [];
  _shuffleAttrib: ConfigAttribute;
  _repeatAttrib: ConfigAttribute;
  _shuffle: boolean;
  _repeat: number = 0; // 0=off | 1=all | -1=track
  _eventListener: Emitter = new Emitter();

  constructor(uiRoot: UIRoot) {
    this._uiRoot = uiRoot;
    this._listenShuffleRepeat();
  }

  init() {
    this._shuffleChanged(); //trigger to get value from cache storage
    this._repeatChanged(); //trigger to get value from cache storage
  }

  // shortcut of this.Emitter
  on(event: string, callback: Function): Function {
    return this._eventListener.on(event, callback);
  }
  trigger(event: string, ...args: any[]) {
    this._eventListener.trigger(event, ...args);
  }
  off(event: string, callback: Function) {
    this._eventListener.off(event, callback);
  }

  //? ======= shuffle & Repeat Changes =======
  _listenShuffleRepeat() {
    // const [guid, attrib] = cfgattrib.split(";");
    const guid = "{45F3F7C1-A6F3-4EE6-A15E-125E92FC3F8D}"; // pl
    const configItem = this._uiRoot.CONFIG.getitem(guid);
    this._shuffleAttrib = configItem.getattribute("shuffle");
    this._repeatAttrib = configItem.getattribute("repeat");
    //TODO: dispose it
    this._shuffleAttrib.on(
      "datachanged",
      this._shuffleChanged
      // ()=>{
      // const sshuffle = shuffleAttrib.getdata()
      // this._shuffle = toBool(sshuffle)
      // console.log('shuffle:',this._shuffle)
      // }
    );
    this._repeatAttrib.on(
      "datachanged",
      this._repeatChanged
      // ()=>{
      // const srepeat = repeatAttrib.getdata()
      // this._repeat = num(srepeat)
      // console.log('repeat:',this._repeat)
      // }
    );
  }
  _shuffleChanged = () => {
    const sshuffle = this._shuffleAttrib.getdata();
    this._shuffle = toBool(sshuffle);
    sonora()?.setShuffle(this._shuffle);
  };
  _repeatChanged = () => {
    const srepeat = this._repeatAttrib.getdata();
    this._repeat = num(srepeat);
    sonora()?.setRepeat(this._repeat);
  };

  //? ======= General PlEdit Information =======
  getnumtracks(): number {
    return this._tracks.length;
  }

  getcurrentindex(): number {
    return this._currentIndex;
  }

  getnumselectedtracks(): number {
    return this._selection.length;
  }

  getnextselectedtrack(i: number): number {
    const current = this._selection.indexOf(i);
    const next = this._selection[current + 1];
    return next;
  }

  //? ======= Manipulate PlEdit View =======
  // Scrolls the PL to the currently playling
  // item (mostly used with onKeyDown: space)
  showcurrentlyplayingtrack(): void {
    // return unimplementedWarning("showcurrentlyplayingtrack");
  }

  showtrack(item: number): void {
    // return unimplementedWarning("showtrack");
  }

  _version: unknown = null;

  /** Copia la cola de Sonora (lo llama la página en cada cambio). */
  sync() {
    const host = sonora();
    if (!host) return;
    const version = host.tracksVersion();
    const current = host.current();
    if (version === this._version && current === this._currentIndex) return;
    if (version !== this._version) {
      this._version = version;
      this._tracks = host.tracks().map((t: any, id: number) => ({ id, filename: t.title, metadata: { artist: t.artist, title: t.title }, duration: t.duration }));
      this._selection = [];
    }
    this._currentIndex = current;
    this.trigger("trackchange");
  }

  addTrack(_track: Track) {}

  enqueuefile(_file: string): void {}

  clear(): void {}

  removetrack(item: number): void {
    // return unimplementedWarning("removetrack");
  }

  swaptracks(item1: number, item2: number): void {
    // return unimplementedWarning("swaptracks");
  }

  moveup(item: number): void {
    // return unimplementedWarning("moveup");
  }

  movedown(item: number): void {
    // return unimplementedWarning("movedown");
  }

  moveto(item: number, pos: number): void {
    // return unimplementedWarning("moveto");
  }

  currentTrack(): Track | null {
    if (this._currentIndex < 0) {
      return null;
    }
    return this._tracks[this._currentIndex];
  }

  playtrack(item: number): void {
    sonora()?.playIndex(item);
  }

  getCurrentTrackTitle(): string {
    if (this._currentIndex < 0) {
      return "";
    }
    return this.gettitle(this._currentIndex);
  }

  getrating(item: number): number {
    return this._tracks[item].rating ?? 0;
  }

  setrating(item: number, rating: number): void {
    this._tracks[item].rating = rating;
  }

  gettitle(item: number): string {
    const track = this._tracks[item];
    if (track.metadata) {
      return [track.metadata.artist, track.metadata.title].filter(Boolean).join(" - ");
    }
    return this._tracks[item].filename.split("/").pop();
  }

  getlength(item: number): string {
    return integerToTime(this._tracks[item].duration || 0);
    // return unimplementedWarning("getlength");
  }

  // getmetadata(item: number, metadatastring: string): string {
  //   // return unimplementedWarning("getmetadata");
  // }

  // getfilename(item: number): string {
  //   // return unimplementedWarning("getfilename");
  // }

  onpleditmodified(): void {
    // return unimplementedWarning("onpleditmodified");
  }

}

/**
 * The PlaylistDirectory object is simply a list with all the saved playlist from the media library.
 * Please remember that this object is always on top of other objects,
 * so you'll have to hide it via maki if you dont want it to be visible.
 * This object was introduced in Winamp 5.5(skinversion 1.3)
 */
// http://wiki.winamp.com/wiki/XML_GUI_Objects#.3CPlaylistDirectory.2F.3E
export class PlDir {
  static GUID = "61a7abad41f67d7980e1d0b1f4a40386";
  // taken from lib/pldir.mi

  showcurrentlyplayingentry(): void {
    // return unimplementedWarning("showcurrentlyplayingentry");
  }

  // getnumitems(): number {
  //   // return unimplementedWarning("getnumitems");
  // }

  // getitemname(item: number): string {
  //   // return unimplementedWarning("getitemname");
  // }

  refresh(): void {
    // return unimplementedWarning("refresh");
  }

  renameitem(item: number, name: string): void {
    // return unimplementedWarning("renameitem");
  }

  enqueueitem(item: number): void {
    // return unimplementedWarning("enqueueitem");
  }

  playitem(item: number): void {
    // return unimplementedWarning("playitem");
  }
}
