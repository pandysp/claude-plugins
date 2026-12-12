---
name: hammerspoon-alert
description: Show a one-time banner at the bottom of a Mac screen using Hammerspoon when the user asks for an on-screen alert or a Mac completion notification. Supports a second Mac over SSH and an optional Notification Center action to open a finished file.
---
<!-- Codex, 2026-12-12 21:46 UTC -->
<!-- Codex, 2026-12-12 22:52 UTC · 0.1.1 receipts -->

# Hammerspoon Alert

Send one alert to the Mac the user requested. If more than one destination is plausible, resolve it before sending. For a completion notice, verify the result on the destination first. Use a short line that names the result and where to find it. Leave private details off screen.

Run the helper relative to the directory containing this file. It needs Python 3.8+ on the sending machine. The destination needs a running Hammerspoon session with `hs.ipc` loaded and the `hs` command available.

## Choose the destination

Use `--target local` on the intended Mac. For another Mac, use its existing SSH alias. The helper checks the destination's short hostname against the alias by default. When they differ, supply the known hostname with `--expect-host`. Keep the destination explicit and never fall back to another machine.

```sh
python3 scripts/alert.py --target local '✓   Export complete  ·  The PDF is in Downloads.'
```

The mint banner fades in, stays for nine seconds and fades out. Use `--seconds 6` to change the duration. Add `--check` to test the destination, text fit and any file silently. Stop after that check if the user requested a preview only.

## Add a native notification

Use `--title` for a separate macOS notification. Only the native notification can open a file. Use a verified destination path, quoting a literal `~/` so it expands on the correct Mac. Add `--sound` only if a sound is wanted.

```sh
python3 scripts/alert.py --target laptop \
  '♫   Export complete  ·  The video is in Downloads.' \
  --title 'Video ready' --detail 'Click to play the export.' \
  --file '~/Downloads/export.mp4' --action Play
```

## Read the result

- `preflight` means a silent check. A locked Mac can receive the native notice only. With `--title` the helper still checks any file and skips the display checks while locked.
- `frame_fits` describes the measured banner on screen. If false, the helper removed the clipped banner. Check the native receipt separately.
- `banner_active` means Hammerspoon registered the timed banner at bottom center. It cannot confirm that a person saw it.
- `delivered`, `in_center`, `presented` and `activated` describe the native notification separately. A delivered notice may appear only in Notification Center.
- Report partial success precisely. A timeout after sending can leave the outcome unknown. Avoid sending a duplicate.

The file action lasts up to one hour in the same Hammerspoon session. No background service or change to the user's configuration is needed.
