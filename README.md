<p align="center">
  <img src="docs/banner.png" alt="Sonora" width="100%">
</p>

> **Looking for the app?** Download it from **[Amariless/Sonora](https://github.com/Amariless/Sonora/releases/latest)**. This repository holds the source code.

<p>
  <img src="https://img.shields.io/badge/license-GPL--3.0-e8a33d" alt="GPL-3.0 license">
  <img src="https://img.shields.io/badge/Tauri-2-3d444d" alt="Tauri 2">
  <img src="https://img.shields.io/badge/Rust-audio_engine-3d444d" alt="Rust">
  <img src="https://img.shields.io/badge/TypeScript-no_framework-3d444d" alt="TypeScript">
</p>

Sonora is a desktop music player for local files, for Windows and Linux. The backend is Rust on Tauri 2: audio engine, library database, tags, lyrics and playlists. The interface is TypeScript with no framework: every component is a function that builds its own DOM.

## Guide

How to use Sonora, and how to make your own themes and skins: **[GUIDE](GUIDE/README.md)**.

## How it works

```mermaid
flowchart LR
  UI["src/<br/>TypeScript interface<br/>(components, pages, store)"]
  CMD["commands.rs<br/>Tauri commands"]
  ENG["audio/<br/>engine, decoder, EQ,<br/>WASAPI exclusive"]
  DB["db/<br/>SQLite library,<br/>incremental scan"]
  LIB["library/<br/>tags, covers (lofty)"]
  LY["lyrics/<br/>.lrc and LRCLIB"]
  PL["playlist/<br/>.m3u8 .pls .mbp"]
  TH["themes/<br/>theme schema,<br/>.wsz importer"]
  UI -- "invoke / events" --> CMD
  CMD --> ENG & DB & LIB & LY & PL & TH
  DB --> LIB
```

- **Audio engine.** A dedicated audio thread owns the output stream (`cpal`). A decoder thread (`symphonia`) pushes `f32` samples into a lock-free ring buffer that the audio callback reads without locks or I/O. Everything the rest of the app touches (volume, pause, position) is atomic. Seeks reposition the decoder and tell the callback to drop the old buffer.
- **Resampling** with `rubato` only when the device can't take the file's sample rate.
- **Bit-perfect output on Windows.** A second output path opens WASAPI in exclusive mode directly, for 16- and 24-bit lossless files. EQ and software volume are off while it is active, and it falls back to shared mode for a song the device can't take as is.
- **Library.** SQLite (`rusqlite`, bundled) with an incremental scan by modification time and size, so unchanged files are not read again.
- **Windows extras.** System media controls (SMTC), buttons on the taskbar preview and a native fullscreen, all behind `#[cfg(windows)]`.
- **Visualizer.** Cinema mode uses Butterchurn, the WebGL port of MilkDrop, with its community presets.

## Build it

You need Node.js, a stable Rust toolchain and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/). On Ubuntu or Debian:

```bash
sudo apt install libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev \
  patchelf libasound2-dev libssl-dev libgtk-3-dev libxdo-dev
```

Then:

```bash
npm install
npm run tauri dev      # run with hot reload of the interface
npm run tauri build    # release build: NSIS installer on Windows; AppImage, .deb and .rpm on Linux
```

The first Rust build takes several minutes. There are no automated tests; before a change, check the types:

```bash
npx tsc --noEmit                  # interface
cd src-tauri && cargo check       # Rust
```

`npm run compilar` builds only the program, without installers, and cleans up the build folder afterwards. Release AppImages also go through `scripts/fix-appimage.sh`, which removes the bundled `libwayland-client` so the window doesn't open black with other Mesa versions.

## Project layout

```
src/                     TypeScript interface
├── components/          UI pieces, each a createXxx(): HTMLElement
├── pages/               top-level views (settings, equalizer, …)
├── lib/                 state (store.ts), invoke wrappers, saved settings
├── locales/             translations: en, es, pt, fr, it, de
└── styles/              CSS
src-tauri/               Rust backend
├── src/audio/           engine, decoder, resampler, EQ, WASAPI exclusive, device profiles
├── src/db/              SQLite and library scan
├── src/library/         tags, covers, embedded lyrics
├── src/lyrics/          .lrc files and LRCLIB
├── src/playlist/        .m3u8, .pls and MusicBee .mbp
├── src/themes/          theme schema and the Winamp .wsz importer
├── src/updater.rs       signed updates from the downloads repository
└── eq_profiles/         EQ presets and AutoEq headphone profiles
scripts/                 release, publishing, licenses and translation checks
tools/                   fetch_autoeq_profiles.py, to refresh the headphone profiles
.github/workflows/       CI and release builds for Windows and Linux
```

## Releases

`scripts/release.sh <version>` bumps the version in `package.json`, `Cargo.toml` and `tauri.conf.json`, tags it and pushes the tag. GitHub Actions builds Windows and Linux, and `scripts/publish-release.py` signs the files on your own machine (the key never goes to GitHub) and uploads them to [Amariless/Sonora](https://github.com/Amariless/Sonora) under fixed names, with a signed `latest.json` for the updater.

## License

Sonora, Copyright (c) 2026 Amariless, is free software under the [GNU GPL, version 3 or later](LICENSE), without any warranty. Versions up to 0.3.0 were released under the MIT license and remain so.

The CRT screen of the console mode is a port of [cool-retro-term](https://github.com/Swordfish90/cool-retro-term) by Filippo Scognamiglio (GPL-3.0-or-later); the ported files in `src/lib/crt/` keep its copyright notice and say what changed. Libraries, fonts, icons, the MilkDrop presets and the AutoEq profiles keep their own licenses. `python3 scripts/gen-licenses.py` gathers every notice into `src/assets/licenses.txt`, which the app shows in *Settings → Credits*.

Four of the console-mode fonts (Pet Me, Pet Me 64 and Print Char 21 by Kreative Korporation, and Atari Classic by Mark Simonson) may be redistributed with the app but are not under a free-software license. If you package Sonora for a distribution that only takes free software, delete `pet-me.ttf`, `pet-me-64.ttf`, `print-char-21.ttf` and `atari-classic.ttf` from `src/assets/crt/fonts/` before building: the themes that use them fall back to Terminess.
