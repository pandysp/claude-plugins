# Codex, 2026-12-12 21:47 UTC
# Codex, 2026-12-12 22:50 UTC | Timeout handling
"""Exercise the sender without a network or desktop session."""
import base64
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import shlex
import subprocess
import unittest
from unittest.mock import patch

script = Path(__file__).resolve().parents[1] / "skills/hammerspoon-alert/scripts/alert.py"
spec = importlib.util.spec_from_file_location("alert", script)
alert = importlib.util.module_from_spec(spec)
spec.loader.exec_module(alert)


class AlertTest(unittest.TestCase):
    def setUp(self):
        capture = contextlib.redirect_stdout(io.StringIO())
        self.out = capture.__enter__()
        self.addCleanup(capture.__exit__, None, None, None)

    def test_explicit_destination(self):
        local = alert.destination("local", "office")
        self.assertEqual(local[0], "/bin/zsh")
        self.assertEqual(local[-1], "office")
        remote = alert.destination("laptop", "office")
        self.assertEqual(remote[0], "/usr/bin/ssh")
        self.assertIn("BatchMode=yes", remote)
        self.assertEqual(remote[-2], "laptop")
        self.assertEqual(shlex.split(remote[-1]), local)
        self.assertEqual(shlex.split(alert.destination("studio.local", None)[-1])[-1], "studio")

    def test_invalid_requests_never_reach_the_desktop(self):
        cases = [
            [], ["--target", "-bad"], ["--target", "two words"], ["--target", "user@host"],
            ["--target", "local", "--expect-host", "x/y"], ["--target", "local", "--seconds", "nan"],
            ["--target", "local", "--seconds", "31"], ["--target", "local", "--sound"],
            ["--target", "local", "--action", "Play", "--title", "Done"],
            ["--target", "local", "--title", "Done", "--file", "relative.pdf"],
            ["--target", "local", "--title", "line\nbreak"],
        ]
        with patch.object(alert, "invoke") as send, contextlib.redirect_stderr(io.StringIO()):
            for case in cases:
                with self.subTest(case=case), self.assertRaises(SystemExit) as exc:
                    alert.main([*case, "Ready"])
                self.assertEqual(exc.exception.code, 2)
            send.assert_not_called()

    def test_quotes_unicode_and_file_travel_as_data(self):
        message = "♫  It's here · [mix] $HOME"
        file = "~/Downloads/First 'mix' (2).mp4"
        result = {"preflight": True, "native": True, "file_checked": True}
        response = subprocess.CompletedProcess([], 0, "ALERT_RECEIPT " + json.dumps(result), "")
        with patch.object(subprocess, "run", return_value=response) as run:
            alert.main(["--target", "laptop", "--title", "Ready", "--file", file, "--check", message])
        run.assert_called_once()
        cmd = run.call_args.args[0]
        code = run.call_args.kwargs["input"]
        for text in (file, message):
            self.assertNotIn(text, " ".join(cmd) + code + self.out.getvalue())
        payload = json.loads(base64.b64decode(code.split("'")[1]))
        self.assertEqual(payload["message"], message)
        self.assertEqual(payload["file"], file)
        self.assertTrue(payload["check"])
        self.assertEqual(json.loads(self.out.getvalue()), result)

    def test_lookup_retries_never_post_again(self):
        first = dict(preflight=False, native=True, locked=False, banner_active=True, tag="hs_alert_1")
        waiting = dict(delivered=False, activated=False, in_center=False)
        success = dict(waiting, in_center=True)
        for replies in ([waiting, success], [waiting] * 3):
            with patch.object(alert, "invoke", side_effect=[dict(first), *replies]) as send, \
                    patch.object(alert.time, "sleep"):
                with self.assertRaisesRegex(RuntimeError, "unconfirmed") if success not in replies else contextlib.nullcontext():
                    alert.main(["--target", "local", "--title", "Ready", "Finished"])
                requests = [item.args[1] for item in send.call_args_list]
                self.assertEqual(requests[0]["message"], "Finished")
                self.assertEqual(requests[1:], [{"status": first["tag"]}] * len(replies))
                self.assertNotIn(first["tag"], self.out.getvalue())

    def test_send_and_preflight_timeouts_omit_the_command_and_never_repeat(self):
        private = alert.destination("private-alias", "private-host")
        for flags, expected in [(["--check"], "Preflight timed out"), ([], "Do not resend")]:
            with self.subTest(flags=flags), patch.object(
                subprocess, "run", side_effect=subprocess.TimeoutExpired(private, 16)
            ) as run, self.assertRaisesRegex(RuntimeError, expected) as caught:
                alert.main(["--target", "private-alias", "--expect-host", "private-host", *flags, "Ready"])
            run.assert_called_once()
            for value in ("private-alias", "private-host", "ClearAllForwardings", "Hammerspoon is not running"):
                self.assertNotIn(value, str(caught.exception))

    def test_only_status_lookups_can_retry_after_timeout(self):
        def result(**fields):
            return subprocess.CompletedProcess([], 0, "ALERT_RECEIPT " + json.dumps(fields), "")

        first = result(preflight=False, native=True, locked=False, banner_active=True, tag="hs_alert_1")
        timeout = subprocess.TimeoutExpired(["private-host"], 6)
        ssh_timeout = subprocess.CompletedProcess([], 255, "", "ssh: connect to host private-host: Operation timed out")
        ipc_timeout = subprocess.CompletedProcess([], 1, "", "receive timeout")
        success = result(delivered=True, activated=False, in_center=True)
        for replies in ([timeout, success], [ssh_timeout, ipc_timeout, success], [timeout] * 3):
            with patch.object(subprocess, "run", side_effect=[first, *replies]) as run, \
                    patch.object(alert.time, "sleep"):
                if success in replies:
                    alert.main(["--target", "local", "--title", "Done", "Ready"])
                else:
                    with self.assertRaisesRegex(RuntimeError, "timed out.*Do not resend"):
                        alert.main(["--target", "local", "--title", "Done", "Ready"])
                sent = [json.loads(base64.b64decode(c.kwargs["input"].split("'")[1])) for c in run.call_args_list]
                self.assertEqual(sent[0]["message"], "Ready")
                self.assertEqual(sent[1:], [{"status": "hs_alert_1"}] * len(replies))
                self.assertLessEqual(sum(c.kwargs["timeout"] for c in run.call_args_list[1:]), 18)
                self.assertNotIn("private-host", self.out.getvalue())

    def test_diagnostics_do_not_repeat_untrusted_output(self):
        reply = subprocess.CompletedProcess([], 255, "", "connection closed for example-private-profile")
        with patch.object(subprocess, "run", return_value=reply), self.assertRaises(RuntimeError) as error:
            alert.invoke(["example"], {})
        self.assertNotIn("example-private-profile", str(error.exception))
        self.assertIn("255", str(error.exception))

    def test_delivery_needs_one_matching_receipt(self):
        for code, text in [(0, ""), (0, "ALERT_RECEIPT {}\n" * 2), (4, "Desktop unavailable"),
                           (0, 'ALERT_RECEIPT {"error":"Locked"}')]:
            reply = subprocess.CompletedProcess([], code, text, "")
            with patch.object(subprocess, "run", return_value=reply), self.assertRaises(RuntimeError):
                alert.invoke(["example"], {})


if __name__ == "__main__":
    unittest.main()
