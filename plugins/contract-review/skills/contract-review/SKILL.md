---
name: contract-review
description: Review a contract the user was sent and negotiate it point by point against the contracts they have already signed, then hand the other side a tracked-changes copy of their own Word file. Use when the user asks to review, check, compare, comment on, negotiate or redline a contract, framework agreement, NDA, freelance or consulting agreement, statement of work or terms, asks "should I sign this", "is this fair", "is this one-sided", "how does this compare to my other contracts", or wants changes sent back as tracked changes. Works in any language and jurisdiction. Not legal advice.
---

# Contract review

A contract review fails in three quiet ways: a judgement rests on a summary instead of the clause, a "normal" clause is only normal in the agent's head, and the user agrees to points they never really decided. This method guards against all three. It compares the new contract with what the user has already signed, brings one decision at a time, and sends back the other side's own file with tracked changes.

Say early and plainly that this is not legal advice. Where much money is at stake, an hour with a lawyer on the one or two clauses that matter is worth recommending.

## 0. Start from what the user already decided

Look for the user's own record of contract positions before anything else: a note on their standard clauses, a table of signed contracts, earlier reviews. Search their notes for words like "contract positions", "Vertragspositionen", "signed contracts", or ask where they keep it. If it exists, treat it as the baseline, and only bring the user the points where the new contract differs from it. If it does not exist, offer to create it at the end (step 8). Keep personal positions and precedents there, not in this skill.

## 1. Read the contract itself

- Get the original file and keep it unchanged. Work on copies in a private folder; contracts are confidential.
- Read the whole contract, not a summary. Quote clauses by section and paragraph from now on.
- Note the obvious: blanks to fill, wrong numbering or cross-references, typos. These are fixed in step 6 without asking each time.
- Where it is from matters only if the user asks. The file's metadata (author, application, dates) gives a hint; say how sure you are.

## 2. Find every contract the user signed

The comparison is only as good as this list. Search wide:

- Document folders on every machine the user works on, and every mailbox: attachments, e-signature notices ("completed", "signed"), and mails that carry a signed scan ("Scan", "unterzeichnet", "signed"). A signed contract is often only in such a mail.
- Label each one: **signed by the user**, **draft**, **status unknown** (say why), or **not the user's** (another company is the party). Only signed ones are precedents. Tell the user which places you could not search.
- Read the precedents in full where they matter, not just the clause names. A clause that looks similar may differ in the one word that counts (with or without fault, per case or in total).

## 3. Check every fact at its source

Before a number or a clause reaches the user, check it in the original: the contract, the precedent, the insurance policy. Notes, summaries and earlier agent sessions are leads, not sources. If something cannot be checked, say "unchecked" next to it. Typical traps:

- Insurance: the cover per case and per year, whether the policy is active, and whether it pays contract penalties. The policy terms decide, not the product page.
- Caps: "per case" is not "in total". A cap on liability may not cover indemnities.
- Conditions: "at fault" versus no condition at all; "justified claims" versus any claim.

## 4. Compare in one table

One table: rows are the clauses that matter, columns are the new contract and each precedent, plus a verdict per row against what the user signed: 🟢 better, 🟡 within what they signed, 🔴 stricter than anything they signed. Add a plain line of what each 🔴 means in practice. The user may not be a lawyer, so the verdict is the point of the table.

Compare by effect, not by topic: 🟡 needs a signed clause that leaves the user just as well off in the same situation; a clause on the same subject with a different effect does not count. Every sentence that gives the user a duty, a risk or a cost gets a row; if no signed contract has anything like it, it is 🔴 and new, not left out.

Clauses that usually matter in service contracts: scope and type of service, pay (including whether short calls and mails are paid), start date and anything that applies backwards, confidentiality and its exceptions, penalties, rights to work results and the user's own know-how, use of tools (including AI tools), liability and its caps, indemnities, insurance, duties beyond the work ordered, non-compete, termination, and which side's liability is limited.

## 5. One decision at a time

For each point that differs from the baseline:

1. What the clause says, quoted.
2. Why it matters, with one concrete example of what could go wrong.
3. At most two options, with what each gains and costs.
4. A recommendation, grounded in a precedent where there is one ("you signed exactly this with …"), with how sure you are.
5. One question. Then wait.

Record each decision with the user's own words. Do not move to the next point until the current one is closed; if a point turns out to depend on another (a backdated start makes every duty apply backwards), say so and settle them together. If the user's answer is ambiguous, write down how you read it and say so, rather than guessing silently. Admit and correct a wrong claim as soon as you find it.

Before the user decides what to concede, rank the points by what they are worth to them. Points with little practical value make good concessions.

## 6. Hand back their file with tracked changes

Send back the other side's own Word file with the changes tracked, so they can accept each one. Include, listed separately: the decided changes, the filled blanks, and clear errors fixed. Use the same terms as the contract and keep new wording short; one sentence often does what a paragraph would.

The script `scripts/redline.py` writes the changes (it needs `uv`, which installs `lxml` on first run):

```bash
uv run scripts/redline.py apply ORIGINAL.docx edits.json OUT.docx
uv run scripts/redline.py text OUT.docx > accepted.txt
```

`edits.json` holds the author and a list of `{"old": ..., "new": ...}` pairs; the script's header explains the format. Every `old` must occur exactly once, or the script writes nothing and lists what failed. Then render the result and look at the pages (for example with a docx-to-PDF converter that shows tracked changes) before anyone sends it.

## 7. Get an independent review

Ask two reviewers from different model providers than the one that did the work. Give them only the text with all changes accepted (`redline.py text`), the user's role ("advise the contractor"), and a neutral request: overall balance, remaining risks ranked, clauses that may be invalid under the governing law, inconsistencies, and what is fine to accept. Tell them nothing about the history, the precedents or who drafted what. Check their logs that they did not read other files.

Sending the contract to another provider shares it: check first that the user agrees and that those services do not train on the input, especially if the contract itself restricts AI tools.

Triage what comes back: new and material, already decided, or noise. Bring the user one short table with a verdict and a fix for each item worth acting on.

## 8. Before it goes out, and after

- List every default the user has not explicitly confirmed. Get a yes.
- Do not change a draft or attachment while the user is reviewing it. If a fix is needed, say so first, then replace it and say which version is current.
- After sending, check the sent copy: recipients, attachment, text.
- Update the user's record of positions with the new decisions and add the contract to their precedents, labelled as a draft until it is signed.

## Jurisdiction notes

Add what holds where the contract is governed. Examples for German law, to check rather than rely on:

- Pre-written terms (AGB, §§ 305 ff. BGB) are tested for fairness even between businesses (§ 307). Liability for key duties ("Kardinalpflichten") can only be limited to foreseeable damage typical for the contract; liability for intent can never be limited in advance (§ 276 Abs. 3). Terms that were genuinely negotiated are not AGB. Whoever proposes a clause can count as its user.
- A court venue agreed in advance only binds merchants (§ 38 ZPO).
- Text form (§ 126b BGB) means e-mail is enough; "schriftlich" can mean a wet signature (§ 126).
