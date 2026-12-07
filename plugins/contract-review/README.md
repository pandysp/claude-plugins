# contract-review

Review a contract you were sent against the contracts you have already signed, decide one point at a time, and send back the other side's own Word file with tracked changes.

## Why

Contract reviews by an agent tend to fail quietly. A judgement rests on a summary instead of the clause. A clause is called "normal" without anything to compare it with. And the user ends up agreeing to points they never really decided. This skill compares the new contract with your signed precedents, checks every number at its source, brings one decision at a time with a recommendation grounded in what you already signed, asks two other models for a blind review, and writes the agreed changes into the other side's own file so they can accept them one by one.

It is not legal advice. The skill says so, and recommends a lawyer where the stakes are high.

## Usage

- Claude Code: `/contract-review`
- Codex: `$contract-review`
- Pi: `/skill:contract-review`

Or hand over a contract and ask whether it is fair, how it compares with your other contracts, or what to change.

Keep your own positions (your usual clauses, what you accept, your signed contracts and where they are) in a note of your own. The skill looks for it first and only brings you the points that differ.

## Requirements

- [`uv`](https://docs.astral.sh/uv/) for the redline script, which installs `lxml` on first run.
- Optional: a docx-to-PDF converter that shows tracked changes, to look at the result before it is sent.

## The redline script

```bash
uv run skills/contract-review/scripts/redline.py apply ORIGINAL.docx edits.json OUT.docx
uv run skills/contract-review/scripts/redline.py text OUT.docx
```

The first writes tracked changes into a copy; the second prints the text with all changes accepted. The format of `edits.json` is in the script's header.

## Privacy

Contracts are confidential. Work on copies in a private folder, keep personal positions in your own notes, and send a contract to another model provider only if you agree to it and that service does not train on your input.

## Development

```bash
uv run --with lxml python -m unittest discover -s plugins/contract-review/test -v
```

The tests build small Word files and run offline.
