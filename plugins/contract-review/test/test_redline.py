"""Offline tests for redline.py on small Word files built here.

    uv run --with lxml python -m unittest discover -s plugins/contract-review/test -v
"""
import importlib.util
import io
import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from contextlib import redirect_stdout
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPT = HERE.parent / "skills/contract-review/scripts/redline.py"
spec = importlib.util.spec_from_file_location("redline", SCRIPT)
redline = importlib.util.module_from_spec(spec)
spec.loader.exec_module(redline)

NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
B = "<w:rPr><w:b/></w:rPr>"


def run(text, props=""):
    return f'<w:r>{props}<w:t xml:space="preserve">{text}</w:t></w:r>'


BODY = (
    # Word split "Vergütung" across runs with different formatting.
    f'<w:p>{run("§ 4 Die Ver", B)}<w:proofErr w:type="spellStart"/>{run("gütung beträgt 1.000 EUR im Monat.")}</w:p>'
    # A line break inside the same run as the text to change.
    '<w:p><w:r><w:t>Name:</w:t><w:br/><w:t>…………</w:t><w:br/><w:t>Ort</w:t></w:r></w:p>'
    f'<w:p>{run("Die Lieferung erfolgt nach Absprache.")}</w:p>'
    f'<w:p>{run("Kündigung mit 14 Tagen. Kündigung schriftlich.")}</w:p>'
    # A party block with identical blank lines, split by line breaks.
    '<w:p><w:r><w:t>Address:</w:t><w:br/><w:t>____</w:t><w:br/><w:t>____</w:t></w:r><w:r><w:br/><w:t>____</w:t><w:br/><w:t>End</w:t></w:r></w:p>'
)
FOOTER = f'<w:ftr {NS}><w:p>{run("Vertrag ACME/________")}</w:p></w:ftr>'
SETTINGS = f'<w:settings {NS}><w:zoom w:percent="100"/><w:defaultTabStop w:val="708"/></w:settings>'


def make_docx(path):
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr("word/document.xml", f"<w:document {NS}><w:body>{BODY}</w:body></w:document>")
        z.writestr("word/footer1.xml", FOOTER)
        z.writestr("word/footer2.xml", FOOTER)
        z.writestr("word/settings.xml", SETTINGS)


class Redline(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.orig = self.dir / "orig.docx"
        make_docx(self.orig)
        self.orig_bytes = self.orig.read_bytes()

    def tearDown(self):
        self.tmp.cleanup()

    def apply(self, edits, **extra):
        spec_ = {"author": "Test Author", "date": "2026-01-01T00:00:00Z", "edits": edits, **extra}
        path = self.dir / "edits.json"
        path.write_text(json.dumps(spec_), encoding="utf-8")
        out = self.dir / "out.docx"
        with redirect_stdout(io.StringIO()):
            redline.apply(self.orig, path, out)
        return out

    def part(self, docx, name):
        with zipfile.ZipFile(docx) as z:
            return z.read(name).decode("utf-8")

    def test_change_across_runs_marks_only_changed_words(self):
        out = self.apply([{"old": "Die Vergütung beträgt 1.000 EUR", "new": "Die Vergütung beträgt 1.200 EUR"}])
        xml = self.part(out, "word/document.xml")
        self.assertIn('<w:delText xml:space="preserve">1.000</w:delText>', xml)
        self.assertIn(">1.200<", xml)
        self.assertIn('w:author="Test Author"', xml)
        self.assertNotIn("delText xml:space=\"preserve\">gütung", xml)
        self.assertIn("Die Vergütung beträgt 1.200 EUR im Monat.", redline.accepted_text(out))

    def test_deleting_text_next_to_a_break_keeps_the_break(self):
        out = self.apply([{"old": "…………", "new": "Jane Doe"}])
        text = redline.accepted_text(out)
        self.assertIn("Name:\nJane Doe\nOrt", text)

    def test_repeated_footer_needs_all_and_then_changes_every_copy(self):
        with self.assertRaises(redline.EditError) as ctx:
            self.apply([{"old": "ACME/________", "new": "ACME/Doe"}])
        self.assertIn('"all": true', str(ctx.exception))
        out = self.apply([{"old": "ACME/________", "new": "ACME/Doe", "all": True}])
        for footer in ("word/footer1.xml", "word/footer2.xml"):
            self.assertIn("<w:ins", self.part(out, footer))

    def test_all_with_an_insertion_does_not_loop(self):
        out = self.apply([{"old": "Kündigung", "new": "Kündigung (fristgerecht)", "all": True}])
        self.assertIn("Kündigung (fristgerecht) mit 14 Tagen. Kündigung (fristgerecht) schriftlich.", redline.accepted_text(out))

    def test_pure_insertion_marks_only_the_added_text(self):
        out = self.apply([{"old": "nach Absprache.", "new": "nach Absprache. Versand per Post."}])
        xml = self.part(out, "word/document.xml")
        self.assertNotIn("<w:del ", xml)
        self.assertIn("> Versand per Post.<", xml)
        self.assertIn("nach Absprache. Versand per Post.", redline.accepted_text(out))

    def test_deletion(self):
        out = self.apply([{"old": " Kündigung schriftlich.", "new": ""}])
        self.assertNotIn("schriftlich", redline.accepted_text(out))
        self.assertNotIn("<w:ins", self.part(out, "word/document.xml"))

    def test_ambiguous_or_missing_text_writes_nothing(self):
        with self.assertRaises(redline.EditError) as ctx:
            self.apply([{"old": "Kündigung", "new": "Beendigung"}, {"old": "nicht im Text", "new": "x"}])
        self.assertIn("edit 1: 2 matches", str(ctx.exception))
        self.assertIn("edit 2: 0 matches", str(ctx.exception))
        self.assertFalse((self.dir / "out.docx").exists())

    def test_match_must_not_cross_a_paragraph(self):
        with self.assertRaises(redline.EditError):
            self.apply([{"old": "Absprache.Kündigung", "new": "x"}])

    def test_identical_blank_lines_are_filled_through_line_breaks(self):
        out = self.apply([{"old": "____\n____\n____", "new": "Jane Doe\nMain Street 1\n12345 Town"}])
        self.assertIn("Address:\nJane Doe\nMain Street 1\n12345 Town\nEnd", redline.accepted_text(out))
        self.assertIn("<w:br/>", self.part(out, "word/document.xml").split("<w:ins")[1])

    def test_track_revisions_lands_in_schema_order(self):
        out = self.apply([{"old": "nach Absprache", "new": "nach Vereinbarung"}])
        settings = self.part(out, "word/settings.xml")
        self.assertLess(settings.index("w:zoom"), settings.index("w:trackRevisions"))
        self.assertLess(settings.index("w:trackRevisions"), settings.index("w:defaultTabStop"))

    def test_original_is_never_changed(self):
        self.apply([{"old": "nach Absprache", "new": "nach Vereinbarung"}])
        self.assertEqual(self.orig.read_bytes(), self.orig_bytes)

    def test_cli_text_command(self):
        out = self.apply([{"old": "14 Tagen", "new": "4 Wochen"}])
        result = subprocess.run([sys.executable, str(SCRIPT), "text", str(out)], capture_output=True, text=True, check=True)
        self.assertIn("Kündigung mit 4 Wochen.", result.stdout)


if __name__ == "__main__":
    unittest.main()
