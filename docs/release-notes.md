## 1.5.1

- Mini player: it keeps moving while you drag it (it used to freeze until you let go).
- Windows Media Player skins: the right-click menu on a Sonora visualizer has the same actions as cinema mode (like, hide, next and previous, auto-switch and its interval, random, favorites and audio-reaction filters, blocklist), and shares the same saved lists. The menu key or Shift + F10 opens it.

## 1.5.0

- Browse skins: search Winamp and Windows Media Player skins, add, use and remove them without leaving Sonora.
- Themes: new 1-bit (light and dark) and Turbo. Native is now called Coral. Glass, Groove and Neon were removed.
- Console mode: screens for lyrics, search, genres and profile, volume, TV-style power on and off, four themes with their own shape (teletext, VHS, oscilloscope, handheld LCD), 12 cover filters you can pick per theme, draggable progress bar and more settings.
- Mini player: smoother dragging, Ctrl + wheel resizes around the pointer, and opening its menu can no longer freeze the window on Linux.
- Windows Media Player skins (.wmz) now work on Windows too, isolated from your files, from Sonora and from the internet. Search box, playlist list, cover and time counter work, many more skins look right, and they use much less processor. No longer marked as experimental.
- Fixed a hang when skipping songs many times in a row.
- Lower processor use while paused and while making thumbnails, and faster library scans.
- A user guide in `GUIDE/`, including how to make themes and skins.

## 1.4.1

- Lyrics sync editor: hold the arrows that move every marker to keep moving them (faster the longer you hold), or click the number and type the offset.

## 1.4.0

- Mini player: right-click opens a menu with your skins, its size, its position and its settings. Ctrl + wheel changes its size, and each skin remembers its own.
- You can choose whether Sonora opens in the normal window, the mini player or console mode.
- Windows Media Player skins (`.wmz`, Linux only): shuffle, repeat, star ratings, equalizer presets, drop-down menus and the cover in the video area now work, and more skins look right.
- Those skins can also show Sonora's own visualizers. It is off by default: turn it on in *Settings → Appearance*.
- Console mode: new screens with their own backdrop and sounds, and its options are also in *Settings*.

## 1.3.0

- Windows Media Player skins (.wmz, Linux only) can open their extra windows, such as the playlist and the equalizer. More skins open, playlists fill, the window stays where you put it and buttons show their names on hover.
- Skins use less memory: their windows share one copy of the file and only load what they draw.
- Sonora asks before replacing a skin or theme you already have.
- The welcome tour has an optional step to customize the player bar, the play button, the mini player and console mode.
- Console mode: the title bar icon moves on hover, and the exit button is part of the screen.

## 1.2.1

- Windows Media Player skins (.wmz) now move and sound: fades, animated size changes, animated GIFs and their own sounds. If you had already imported one, import it again to hear its sounds.
- Settings → Credits shows the version of Sonora.

## 1.2.0

- On Linux, the mini player also takes Windows Media Player skins (.wmz). This is experimental: many of them only work in part. Skins run isolated, without access to your files, to Sonora or to the internet.
- On Linux, the interface can no longer reach the internet by itself. Lyrics, scrobbling and updates work as before.
- A skin that cannot be opened no longer leaves the mini player empty.

## 1.1.0

- Winamp skins are now a choice for the mini player only. They never change the theme of the app, and each one shows a real preview. If you were using a skin as your theme, it stays on the mini player.
- Right-click the mini player to switch between your skins.
- Optional title bar buttons for the mini player and for console mode.
- Mini player settings moved to Appearance.
- Theme previews use covers from your own library.
- When one song is set to repeat, Sonora always shows it, even if you hid the repeat button.
- Console mode: color themes with several tones, a new Acid Orb theme, and softer Long Persistence and Worn Television. Click to pause.
- Console mode fixes: the wheel no longer skips buttons, sliders keep following the mouse, colors can be reset too, and short fades no longer flicker.
- Keyboard shortcuts for every mode, which you can change in Settings.
- Every window fits the screen it opens on, including settings and the mini players.
- The warning about processor use only appears on themes where the difference is large.

## 1.0.1

- Drop a Winamp skin (.wsz or .wal) on the window to add it to your themes.
- Themes has a link to the Winamp Skin Museum, where you can find skins.
- Importing the same skin again replaces it instead of adding a copy.
- The selected row is easier to read in console mode.

## 1.0.0

- Console mode: browse and play your music on a CRT screen, with 20 screens from cool-retro-term, each with its own font, and controls to adjust them. It needs a graphics card to run well.
- Winamp skins that work like Winamp, in the mini player. Classic skins (.wsz) have their windows, menus, equalizer, playlist, visualizer and shade mode. Modern skins (.wal) are experimental: some may not work well.
- Glass, a new theme for the whole window with glossy buttons and translucent panels.
- The theme list shows a real picture of each theme and says which ones use more processor or memory.
- Install themes from a folder or a .zip.
- Theme animations stop if your system asks to reduce motion.
- Sonora is now licensed under GPL-3.0-or-later. Versions up to 0.3.0 were MIT.
- The folder image is used as cover when a song has none.
- Opening no longer hangs while the sound system answers.

## 0.3.0

- New System theme that follows your desktop colors.
- Much faster library scanning, and album covers take far less disk space.
- Lighter on modest computers and virtual machines. Fits small screens.
- Songs on a network folder are kept while it is disconnected. Linked folders are now scanned.
- Favorites moved next to your Library.
- Choose your language automatically from the system.
- Fixes to the welcome screen, icons and player bar.
