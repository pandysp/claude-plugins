# Hammerspoon Alert
<!-- Codex, 2026-12-12 21:46 UTC -->
<!-- Codex, 2026-12-12 22:52 UTC · 0.1.1 delivery behavior -->

Get a quiet notice at the bottom of your Mac screen when a task finishes. Keep typing in the app you already have open. For a finished file, you can also get a macOS notification that opens it on click.

![An example export notice with a mint outline at the bottom of a dark desktop](preview.svg)

## Install

| Host | Command | Invoke |
| --- | --- | --- |
| Claude Code | `claude plugin install hammerspoon-alert@pandysp` | `/hammerspoon-alert:hammerspoon-alert` |
| Codex | `codex plugin add hammerspoon-alert@pandysp` | `$hammerspoon-alert:hammerspoon-alert` |
| Pi | `pi install git:github.com/pandysp/claude-plugins` | `/skill:hammerspoon-alert` |

For a first install, [add the marketplace for Claude Code or Codex](https://github.com/pandysp/claude-plugins#claude-code-installation). Pi installs the collection as one package. Open a fresh session after installing.

On the receiving Mac, start [Hammerspoon](https://www.hammerspoon.org/) and load [`hs.ipc`](https://www.hammerspoon.org/docs/hs.ipc.html) in your Hammerspoon configuration. If needed, add `require("hs.ipc")` to `~/.hammerspoon/init.lua` and reload the configuration. The helper looks for `hs` on the standard Homebrew paths and inside the application bundle. The sender needs Python 3.8 or later. No Python packages are required.

## Try it

> When the video export finishes, show a quiet banner on my laptop. Add a Play button for the finished file in Notification Center.

Or run the helper from this plugin directory. Leave `--check` in place for a silent trial. Remove it to show the banner.

```sh
python3 skills/hammerspoon-alert/scripts/alert.py --target local --check \
  '✓   Export complete  ·  The PDF is in Downloads.'
```

For another Mac, use a configured SSH destination with noninteractive access to the signed-in desktop account. For example, if the SSH alias is `laptop` and `hostname -s` there returns `work-mac`, run the following command.

```sh
python3 skills/hammerspoon-alert/scripts/alert.py --target laptop --expect-host work-mac \
  '♫   Export complete  ·  The video is in Downloads.' \
  --title 'Video ready' --subtitle 'Downloads' --detail 'Click to play the export.' \
  --file '~/Downloads/export.mp4' --action Play
```

## What appears

The [Hammerspoon banner](https://www.hammerspoon.org/docs/hs.alert.html) fades in over 120 ms and fades out over 300 ms. It stays for nine seconds by default. Set `--seconds` to a number from 2 to 30. The banner is silent and has no click action.

With `--title`, the helper also sends a [native notification](https://www.hammerspoon.org/docs/hs.notify.html). Allow Hammerspoon notifications in macOS. Your notification style and Focus settings determine whether a pop-up or a button appears. Use `--sound` for the default notification sound. On a locked Mac, the helper skips all banner checks and sends only the native notice. Without `--title`, it reports that the screen is locked and exits.

A file opens on the receiving Mac only after a click on the native notification or its action. The helper checks the device and inode again before opening it. The file action expires after an hour. Hammerspoon withdraws the notification when its timer runs. Sleep may delay removal. A reload ends the click handler immediately and may leave the old notice in Notification Center.

The command reports banner registration and native delivery separately. It checks the current notification by its unique identifier and never resends it while waiting. A timed-out send has an unknown outcome. Check the receiving Mac before trying again. Only delivery lookups are retried, with up to three six-second attempts.

The banner uses its own font and color, leaving the global text style alone. The helper checks the actual frame against the screen and removes a clipped banner. The placement check uses Hammerspoon's live alert list, tested with Hammerspoon 1.1.1.

See the [skill instructions](skills/hammerspoon-alert/SKILL.md) for the receipt fields. Run the offline tests with `python3 -m unittest discover -s test -v` and `lua test/banner.lua` from this directory.
