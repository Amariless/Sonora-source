# Troubleshooting

## Look at the log first

**Settings → General → Open folder** shows `sonora.log`, where Sonora writes errors and the reason for an unexpected close. Attach it when you report a problem.

## Common problems

| Problem | Try this |
| --- | --- |
| A song is missing | **Settings → Library → Rescan**. Check its folder is in the list. |
| A song has no title | Sonora uses the file name. Fix it with right-click → **Edit song**. |
| No sound | Check **Settings → Sound → Output device**. |
| Sound stops when headphones disconnect | That is the default; change it in **Settings → Sound**. |
| Lyrics are early or late | Adjust the correction in **Settings → Playback**, or move all marks in the synchronizer. |
| A skin looks broken or freezes | Delete it in **Settings → Appearance**. A frozen `.wmz` skin restarts the window by itself and is not loaded again. |
| Black or empty window on Linux | Start it from a terminal with `SONORA_SAFE_RENDER=1` in front. |
| Sonora keeps running after closing | It stays in the tray. Use **Quit Sonora** from the tray icon. |

```bash
SONORA_SAFE_RENDER=1 sonora
```

## Start over with settings

**Settings** has **Reset tab** on every page. Your music files are never deleted by resetting.

## Report a problem

Open an issue at [github.com/Amariless/Sonora](https://github.com/Amariless/Sonora/issues) with your system, your Sonora version (**Settings → Credits**) and what you did.
