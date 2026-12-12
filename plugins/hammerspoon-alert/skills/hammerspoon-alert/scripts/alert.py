#!/usr/bin/env python3
# Codex, 2026-12-12 21:44 UTC
# Codex, 2026-12-12 22:51 UTC | Bound lookups and keep timeout diagnostics private.
"""Send one bottom banner to a Mac with a running Hammerspoon session."""
import argparse
import base64
import json
from pathlib import Path
import re
import shlex
import subprocess
import sys
import time


# Check the destination before connecting to the application's IPC endpoint.
# A remote alias and the Mac's short hostname need not be the same.
GATE = r"""
set -eu
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/Applications/Hammerspoon.app/Contents/Frameworks/hs
if [[ -n "$1" && "$(/bin/hostname -s)" != "$1" ]]; then
    echo "Target hostname mismatch" >&2
    exit 2
fi
test "$(/usr/bin/stat -f %Su /dev/console)" = "$(id -un)" || { echo "No foreground desktop for this account" >&2; exit 3; }
/usr/bin/pgrep -u "$(id -u)" -x Hammerspoon >/dev/null || { echo "Hammerspoon is not running" >&2; exit 4; }
exec hs -q -n -t 5 -s
"""
SCRIPT = Path(__file__).with_name("banner.lua")
PREFIX = "ALERT_RECEIPT "


def host_name(value):
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,252}", value):
        raise argparse.ArgumentTypeError("Use a hostname or SSH alias without a username or options")
    return value


def destination(target, expected):
    local = target == "local"
    name = expected or ("" if local else target.split(".")[0])
    command = ["/bin/zsh", "-fc", GATE, "banner", name]
    if local:
        return command
    return [
        "/usr/bin/ssh", "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=6",
        "-o", "ClearAllForwardings=yes", target, shlex.join(command),
    ]


def invoke(command, options):
    # Pass arbitrary Unicode text and paths as data over stdin, never as command text.
    payload = json.dumps(options, ensure_ascii=False).encode("utf-8")
    encoded = base64.b64encode(payload).decode("ascii")
    source = "local opts = hs.json.decode(hs.base64.decode('" + encoded + "'))\n"
    source += SCRIPT.read_text(encoding="utf-8")
    timeout = 6 if "status" in options else 16
    result = subprocess.run(command, input=source, capture_output=True, text=True, timeout=timeout)
    records = [line[len(PREFIX):] for line in result.stdout.splitlines() if line.startswith(PREFIX)]
    if result.returncode or len(records) != 1:
        # A shell error can contain local paths or parts of the payload.
        for reason in ("Target hostname mismatch", "No foreground desktop for this account",
                       "Hammerspoon is not running"):
            if reason in result.stderr.splitlines():
                raise RuntimeError(reason)
        # SSH and hs.ipc can time out before the subprocess deadline.
        if not records and re.search(r"\b(?:timed out|(?:send|receive) timeout)\b",
                                     result.stderr + "\n" + result.stdout, re.IGNORECASE):
            raise TimeoutError("Transport timed out")
        raise RuntimeError(f"No unique Hammerspoon receipt (exit {result.returncode}). Check SSH and hs.ipc.")
    receipt = json.loads(records[0])
    if not isinstance(receipt, dict):
        raise RuntimeError("Unexpected Hammerspoon response")
    if "error" in receipt:
        raise RuntimeError(receipt["error"])
    return receipt


def parse_args(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True, type=host_name, help="local or a configured SSH destination")
    parser.add_argument("--expect-host", type=host_name, help="Check this short hostname instead of the SSH alias")
    parser.add_argument("message", help="Short banner text on one line")
    parser.add_argument("--seconds", default=9, type=float, help="Banner duration in seconds (2–30)")
    parser.add_argument("--check", action="store_true", help="Check the destination, file and text fit without displaying anything")
    parser.add_argument("--title", help="Also send a notification to Notification Center with this title")
    parser.add_argument("--subtitle")
    parser.add_argument("--detail", help="Notification text, defaults to the banner")
    parser.add_argument("--file", help="Destination file to open on click, absolute or starting with ~/")
    parser.add_argument("--action", help="Button text, defaults to Open")
    parser.add_argument("--sound", action="store_true", help="Use the system notification sound")
    args = parser.parse_args(argv)
    if not 2 <= args.seconds <= 30:
        parser.error("--seconds must be 2–30")
    if any((args.subtitle, args.detail, args.file, args.action, args.sound)) and not args.title:
        parser.error("Use --title to enable a native notification")
    if args.action and not args.file:
        parser.error("--action requires --file")
    if args.file and not args.file.startswith(("~/", "/")):
        parser.error("--file must refer to a destination file by absolute path or ~/")
    for field, value in vars(args).items():
        if isinstance(value, str) and (not value.strip() or any(
                not ch.isprintable() and ch not in "\u200d\ufe0f" for ch in value)):
            parser.error(field + " must be nonempty, single-line text")
    return args


def confirm_delivery(command, tag):
    # Only look up the original notification. Allow at most three six-second calls.
    reason = "Native delivery unconfirmed."
    for delay in (0.25, 0.6, 1.2):
        time.sleep(delay)
        try:
            status = invoke(command, {"status": tag})
        except (TimeoutError, subprocess.TimeoutExpired):
            reason = "Native delivery unconfirmed. Status lookup timed out."
            continue
        if status["delivered"] or status["activated"] or status["in_center"]:
            return status
    raise RuntimeError(reason + " Do not resend.")


def main(argv=None):
    args = parse_args(argv)
    command = destination(args.target, args.expect_host)
    values = {k: v for k, v in vars(args).items() if v is not None and k not in ("target", "expect_host")}
    try:
        receipt = invoke(command, values)
    except (TimeoutError, subprocess.TimeoutExpired):
        # TimeoutExpired includes the full command, including both hostnames.
        if args.check:
            raise RuntimeError("Preflight timed out. No notification was requested.") from None
        raise RuntimeError("Send timed out. Delivery is unknown. Do not resend.") from None
    tag = receipt.pop("tag", None)
    print(json.dumps(receipt), flush=True)
    if receipt["preflight"] != args.check or receipt["native"] != bool(args.title):
        raise RuntimeError("Unexpected Hammerspoon receipt")
    if args.check:
        return
    if args.title:
        if not tag:
            raise RuntimeError("Missing notification identifier")
        print(json.dumps(confirm_delivery(command, tag)), flush=True)
    if not receipt["banner_active"] and not (receipt["locked"] and args.title):
        raise RuntimeError("Bottom banner unconfirmed. Check the first receipt before retrying.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, ValueError, KeyError) as error:
        sys.exit("Hammerspoon alert unconfirmed. " + str(error))
