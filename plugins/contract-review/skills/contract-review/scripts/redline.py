# /// script
# requires-python = ">=3.9"
# dependencies = ["lxml>=4.9"]
# ///
"""Tracked changes in someone else's Word file, and its text with all changes accepted.

    uv run redline.py apply ORIGINAL.docx EDITS.json OUT.docx
    uv run redline.py text DOCUMENT.docx

EDITS.json:

    {
      "author": "Jane Doe",
      "date": "2026-01-31T12:00:00Z",        optional, defaults to now (UTC)
      "track_further_changes": true,          optional, default true
      "edits": [
        {"old": "up to EUR 10,000", "new": "up to EUR 5,000"},
        {"old": "ACME/____", "new": "ACME/Doe", "all": true},
        {"old": "a sentence to delete. ", "new": ""},
        {"old": "the anchor sentence.", "new": "the anchor sentence. A new sentence."}
      ]
    }

To insert, repeat a unique anchor in "old" and "new" and add the new text in
"new": only the added words are marked. Every "old" text must occur exactly
once in the document body, headers and footers, unless the edit says
"all": true (for example a footer repeated on the first page); otherwise
nothing is written and the script lists every edit that failed. A match may span several runs (Word splits text for spelling
marks and formatting), line breaks (write "\n" in the JSON) and tabs ("\t"),
but not a paragraph end, a field or an existing tracked change. Only the
changed words are marked: a shared start and end of "old" and "new" stays as it
is. The original file is never modified.
"""
import argparse
import copy
import datetime as dt
import json
import re
import sys
import tempfile
import zipfile
from pathlib import Path

from lxml import etree

NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
W = "{%s}" % NS
XML_SPACE = "{http://www.w3.org/XML/1998/namespace}space"
STOP = "\x00"  # stands for a break, tab or anything else a match must not cross
PARTS = re.compile(r"^word/(document|header\d*|footer\d*)\.xml$")
# CT_Settings elements that come before w:trackRevisions (ECMA-376 schema order).
BEFORE_TRACK_REVISIONS = [
    "writeProtection", "view", "zoom", "removePersonalInformation", "removeDateAndTime",
    "doNotDisplayPageBoundaries", "displayBackgroundShape", "printPostScriptOverText",
    "printFractionalCharacterWidth", "printFormsData", "embedTrueTypeFonts",
    "embedSystemFonts", "saveSubsetFonts", "saveFormsData", "mirrorMargins",
    "alignBordersAndEdges", "bordersDoNotSurroundHeader", "bordersDoNotSurroundFooter",
    "gutterAtTop", "hideSpellingErrors", "hideGrammaticalErrors", "activeWritingStyle",
    "proofState", "formsDesign", "attachedTemplate", "linkStyles",
    "stylePaneFormatFilter", "stylePaneSortMethod", "documentType", "mailMerge",
    "revisionView",
]


class EditError(Exception):
    pass


def w(tag, **attrs):
    el = etree.Element(W + tag)
    for key, value in attrs.items():
        el.set(W + key, value)
    return el


def text_el(tag, value):
    el = w(tag)
    el.text = value
    el.set(XML_SPACE, "preserve")
    return el


def inside_revision(el):
    return any(a.tag in (W + "ins", W + "del", W + "moveFrom", W + "moveTo") for a in el.iterancestors())


def segments(paragraph):
    """[run, child, text] in reading order. Line breaks read as "\\n" and tabs
    as "\\t"; fields, drawings and text inside existing revisions read as STOP,
    which no match can cross."""
    out = []
    for run in paragraph.iter(W + "r"):
        if inside_revision(run):
            out.append([run, None, STOP])
            continue
        for child in run:
            if child.tag == W + "t":
                out.append([run, child, child.text or ""])
            elif child.tag in (W + "br", W + "cr"):
                out.append([run, child, "\n"])
            elif child.tag == W + "tab":
                out.append([run, child, "\t"])
            elif child.tag != W + "rPr":
                out.append([run, child, STOP])
    return out


def shrink(old, new):
    """Common start and end of old and new, cut back to whole words."""
    start = 0
    while start < min(len(old), len(new)) and old[start] == new[start]:
        start += 1
    if start < len(old):  # keep a whole old text as a prefix: that is a pure insertion
        while start > 0 and not old[start - 1].isspace():
            start -= 1
    end = 0
    limit = min(len(old), len(new)) - start
    while end < limit and old[len(old) - 1 - end] == new[len(new) - 1 - end]:
        end += 1
    if start + end < len(old):
        while end > 0 and not old[len(old) - end].isspace():
            end -= 1
    return start, end


class Document:
    def __init__(self, folder):
        self.folder = Path(folder)
        self.trees = {}
        for path in sorted(self.folder.rglob("*.xml")):
            rel = path.relative_to(self.folder).as_posix()
            if PARTS.match(rel):
                self.trees[rel] = etree.parse(str(path))
        self.next_id = 90000

    def paragraphs(self):
        for rel, tree in self.trees.items():
            for p in tree.getroot().iter(W + "p"):
                yield rel, p

    def find(self, needle):
        hits = []
        for rel, p in self.paragraphs():
            segs = segments(p)
            joined = "".join(s[2] for s in segs)
            pos = joined.find(needle)
            while pos != -1:
                hits.append((rel, p, segs, pos))
                pos = joined.find(needle, pos + 1)
        return hits

    def revision(self, tag, run, author, date):
        self.next_id += 1
        wrapper = w(tag, id=str(self.next_id), author=author, date=date)
        wrapper.append(run)
        return wrapper

    @staticmethod
    def cut_run(run, child_index, head_text=None, tail_text=None):
        """Split a run into two at its child_index. With head_text/tail_text the
        child at child_index is a w:t that is itself split between the two."""
        parent = run.getparent()
        rpr = run.find(W + "rPr")
        children = [c for c in run if c is not rpr]
        first, second = w("r"), w("r")
        for r in (first, second):
            if rpr is not None:
                r.append(copy.deepcopy(rpr))
        if head_text is None:
            for c in children[:child_index]:
                first.append(c)
            for c in children[child_index:]:
                second.append(c)
        else:
            for c in children[:child_index]:
                first.append(c)
            first.append(text_el("t", head_text))
            second.append(text_el("t", tail_text))
            for c in children[child_index + 1:]:
                second.append(c)
        idx = parent.index(run)
        parent.remove(run)
        parent.insert(idx, second)
        parent.insert(idx, first)
        return first, second

    def split(self, segs, at):
        """Make offset `at` of the joined paragraph text a run boundary and
        return the index of the first segment at or after it."""
        offset = 0
        for i, seg in enumerate(segs):
            run, child, text = seg
            if offset == at:
                if i > 0 and segs[i - 1][0] is run:
                    rpr = run.find(W + "rPr")
                    k = [c for c in run if c is not rpr].index(child)
                    first, second = self.cut_run(run, k)
                    for s2 in segs:
                        if s2[0] is run:
                            s2[0] = first if s2[1] in list(first) else second
                return i
            if child is not None and child.tag == W + "t" and offset < at < offset + len(text):
                cut = at - offset
                rpr = run.find(W + "rPr")
                k = [c for c in run if c is not rpr].index(child)
                first, second = self.cut_run(run, k, text[:cut], text[cut:])
                head = [first, first[-1], text[:cut]]
                tail = [second, second.find(W + "t"), text[cut:]]
                for s2 in segs:
                    if s2[0] is run:
                        s2[0] = first if s2[1] in list(first) else second
                segs[i:i + 1] = [head, tail]
                return i + 1
            offset += len(text)
        return len(segs)

    def isolate(self, segs, start, end):
        """Split runs so that [start, end) is made of whole runs; return them."""
        a = self.split(segs, start)
        b = self.split(segs, end)
        runs = []
        for run, _, _ in segs[a:b]:
            if run not in runs:
                runs.append(run)
        return runs

    def new_run(self, style_run, value, author, date):
        r = w("r")
        rpr = style_run.find(W + "rPr") if style_run is not None else None
        if rpr is not None:
            r.append(copy.deepcopy(rpr))
        for piece in re.split(r"(\n|\t)", value):
            if piece == "\n":
                r.append(w("br"))
            elif piece == "\t":
                r.append(w("tab"))
            elif piece:
                r.append(text_el("t", piece))
        return self.revision("ins", r, author, date)

    def replace(self, old, new, author, date, every=False):
        hits = self.find(old)
        if not hits or (len(hits) > 1 and not every):
            raise EditError(f"{len(hits)} matches for {old!r}" + ("" if every or not hits else ' (add "all": true to change every one)'))
        # Later matches first, so earlier offsets in the same paragraph stay valid.
        for _, p, _, pos in sorted(hits, key=lambda h: h[3], reverse=True):
            self.replace_at(segments(p), pos, old, new, author, date)

    def replace_at(self, segs, pos, old, new, author, date):
        head, tail = shrink(old, new)
        start, end = pos + head, pos + len(old) - tail
        mid_new = new[head:len(new) - tail]
        if end > start:
            runs = self.isolate(segs, start, end)
            anchor = None
            for run in runs:
                for t in run.findall(W + "t"):
                    t.tag = W + "delText"
                parent = run.getparent()
                i = parent.index(run)
                parent.remove(run)
                anchor = self.revision("del", run, author, date)
                parent.insert(i, anchor)
            if mid_new:
                anchor.addnext(self.new_run(runs[0], mid_new, author, date))
        elif mid_new:
            idx = self.split(segs, start)
            if idx > 0:
                segs[idx - 1][0].addnext(self.new_run(segs[idx - 1][0], mid_new, author, date))
            else:
                segs[0][0].addprevious(self.new_run(segs[0][0], mid_new, author, date))

    def track_further_changes(self):
        path = self.folder / "word" / "settings.xml"
        if not path.exists():
            return
        tree = etree.parse(str(path))
        root = tree.getroot()
        if root.find(W + "trackRevisions") is not None:
            return
        pos = 0
        for i, child in enumerate(root):
            if etree.QName(child).localname in BEFORE_TRACK_REVISIONS:
                pos = i + 1
        root.insert(pos, w("trackRevisions"))
        tree.write(str(path), xml_declaration=True, encoding="UTF-8", standalone=True)

    def save(self):
        for rel, tree in self.trees.items():
            tree.write(str(self.folder / rel), xml_declaration=True, encoding="UTF-8", standalone=True)


def unpack(docx, folder):
    with zipfile.ZipFile(docx) as z:
        z.extractall(folder)
        return [i.filename for i in z.infolist()]


def pack(folder, names, out):
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for name in names:
            path = Path(folder) / name
            if path.is_file():
                z.write(path, name)


def apply(original, edits_path, out):
    spec = json.loads(Path(edits_path).read_text(encoding="utf-8"))
    author = spec.get("author")
    if not author:
        raise EditError("EDITS.json needs an \"author\"")
    date = spec.get("date") or dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    if Path(out).resolve() == Path(original).resolve():
        raise EditError("OUT must differ from ORIGINAL")
    with tempfile.TemporaryDirectory() as tmp:
        names = unpack(original, tmp)
        doc = Document(tmp)
        failures = []
        for n, edit in enumerate(spec.get("edits", []), 1):
            try:
                if not isinstance(edit.get("old"), str) or not isinstance(edit.get("new"), str) or not edit["old"]:
                    raise EditError(f"needs a non-empty \"old\" and a \"new\": {edit}")
                doc.replace(edit["old"], edit["new"], author, date, every=bool(edit.get("all")))
            except EditError as e:
                failures.append(f"edit {n}: {e}")
        if failures:
            raise EditError("nothing written:\n  " + "\n  ".join(failures))
        doc.save()
        if spec.get("track_further_changes", True):
            doc.track_further_changes()
        pack(tmp, names, out)
    print(f"wrote {out}: {len(spec.get('edits', []))} edits by {author}")


def accepted_text(docx):
    with zipfile.ZipFile(docx) as z:
        root = etree.fromstring(z.read("word/document.xml"))
    lines = []
    for p in root.iter(W + "p"):
        parts = []
        for el in p.iter():
            if any(a.tag in (W + "del", W + "moveFrom") for a in el.iterancestors()):
                continue
            if el.tag == W + "t":
                parts.append(el.text or "")
            elif el.tag in (W + "br", W + "cr"):
                parts.append("\n")
            elif el.tag == W + "tab" and el.getparent().tag == W + "r":
                parts.append("\t")
        lines.append("".join(parts))
    return "\n".join(lines)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("apply", help="write tracked changes into a copy")
    a.add_argument("original")
    a.add_argument("edits")
    a.add_argument("out")
    t = sub.add_parser("text", help="print the text with all changes accepted")
    t.add_argument("docx")
    args = parser.parse_args(argv)
    try:
        if args.cmd == "apply":
            apply(args.original, args.edits, args.out)
        else:
            sys.stdout.write(accepted_text(args.docx) + "\n")
    except EditError as e:
        sys.exit(f"redline: {e}")


if __name__ == "__main__":
    main()
