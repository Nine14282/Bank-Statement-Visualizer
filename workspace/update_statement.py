#!/usr/bin/env python3
"""One-shot updater: every statement PDF in Statement/ -> ledger.csv -> dashboard.

Drop a new statement PDF into Statement/ and run this single script. It:
  1. reads every PDF in Statement/ (unlocking encrypted ones),
  2. merges them, dropping duplicates — a transaction is unique by its ID
     (txid.py: minute + signed amount + occurrence within one statement),
  3. writes the combined ledger.csv, and
  4. rebuilds the local, self-contained dashboard (web/dist/index.html).

Everything stays on your machine; nothing is uploaded. Open the resulting
web/dist/index.html in any browser (works offline).

Encrypted PDFs are unlocked on the fly. Each bank has its own password setting (BANKS in
banks/: KTB_PW, KBANK_PW). Each file tries no password, then its own bank's setting (by
file name; KBank files are named STM_..., Gmail downloads add an 8-character message-id prefix),
then every other bank's, then --password= / ones typed this run, then an interactive prompt
(asked once and reused for every encrypted file).

Usage:
    python update_statement.py [STATEMENT_DIR] [OUTPUT_CSV]
    KTB_PW=xxxx KBANK_PW=yyyy python update_statement.py
Defaults: Statement/ -> ledger.csv -> web/dist/index.html
"""

import contextlib
import csv
import functools
import getpass
import glob
import hashlib
import io
import json
import os
import re
import sys
from datetime import datetime, timedelta

import pdfplumber
from pdfminer.pdfdocument import PDFPasswordIncorrect
from pdfplumber.utils.exceptions import PdfminerException

import build_dashboard
import config  # loads the project's env settings (KTB_PW, KBANK_PW, ...) into os.environ
from banks import manual_bank, typed
from extract_ledger import BANKS, BY_ID, bank_from_name, extract, write_csv
from txid import differences, stamp_ids

# Absolute paths (config.py), so it runs from any working directory.
HERE = config.WORK  # workspace/
ROOT = config.ROOT  # project root

# Parsed rows per PDF, so an update only reads statements it hasn't read before (re-reading all 9 took ~40 s). An entry
# is keyed by the file's bytes plus everything else that shapes its rows: the parser code (extract_ledger.py + banks/),
# the pdfplumber version and the reference-number settings categorize() reads; change any and the file is read again.
# It holds transactions like ledger.csv: private (0600), git-ignored, deleted by clear.sh; entries no PDF uses any
# more go after each good run.
CACHE = os.path.join(HERE, ".cache")
USED: set[str] = set()  # entries this run used (the rest are pruned)
CACHE_SETTINGS = ("LEDGER_CASH_REF", "LEDGER_PEER_REF", "LEDGER_STOCK_REF")


def passwords(cache=[]):  # noqa: B006  # the mutable default is the cache, kept for the whole run
    """--password= and passwords typed during this run, reused for the next files."""
    if not cache:
        cache += [a.split("=", 1)[1] for a in sys.argv[1:] if a.startswith("--password=")]
    return cache


def candidates(path):
    """Passwords to try for one file: none, its own bank's settings first (by file name), then every other
    bank's (a file may be named unusually), then any typed this run. STATEMENT_PW is the old name of KTB_PW."""
    own = bank_from_name(path)
    keys = [*(own.passwords if own else ()), *(k for b in BANKS for k in b.passwords)]
    out = []
    for pw in (None, *(os.environ.get(k) for k in keys), *passwords()):  # None: the file may not be encrypted
        if pw not in out and (pw is None or pw):
            out.append(pw)
    return out


def why(e):
    """Error type plus any wrapped error types, e.g. 'PdfminerException: PDFPasswordIncorrect' (never contents)."""
    inner = [type(a).__name__ for a in getattr(e, "args", ()) if isinstance(a, BaseException)]
    return type(e).__name__ + (f": {', '.join(inner)}" if inner else "")


def wrong_password(e):
    """pdfplumber wraps every open failure in PdfminerException: only PDFPasswordIncorrect inside it means the password
    was wrong or missing. A truncated or non-PDF file (PDFSyntaxError) is not a reason to ask for one."""
    return isinstance(e, PdfminerException) and any(isinstance(a, PDFPasswordIncorrect) for a in e.args)


@functools.cache
def parser_code() -> tuple[bytes, ...]:
    """The parser code's hashes, for the cache key: its source files; in the PyInstaller build (no sources), the .exe,
    which holds all the code (so a new build reads every PDF again, once)."""
    if config.FROZEN:
        files = [sys.executable]
    else:
        files = [
            os.path.join(config.HERE, "extract_ledger.py"),
            *sorted(glob.glob(os.path.join(config.HERE, "banks", "*.py"))),
        ]
    out = []
    for f in files:
        with open(f, "rb") as fh:
            out.append(hashlib.sha256(fh.read()).digest())
    return tuple(out)


def cache_entry(path) -> str:
    with open(path, "rb") as f:
        pdf = f.read()
    parts = [pdf, pdfplumber.__version__.encode(), *(os.environ.get(k, "").encode() for k in CACHE_SETTINGS)]
    digests = [hashlib.sha256(p).digest() for p in parts]
    digests[1:1] = parser_code()  # after the PDF's: the same key as when the files were hashed here one by one
    key = hashlib.sha256(b"".join(digests)).hexdigest()[:40]
    USED.add(key)
    return os.path.join(CACHE, key + ".json")


def remember(path, rows, log=""):
    """Cache one PDF's rows and what reading it printed (its CHECK lines, shown again on every run)."""
    os.makedirs(CACHE, mode=0o700, exist_ok=True)
    fd = os.open(cache_entry(path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump({"rows": rows, "log": log}, f, ensure_ascii=False)


def cached(path):
    """This PDF's cached rows, or None if it hasn't been read yet (quiet, needs no password)."""
    try:
        with open(cache_entry(path), encoding="utf-8") as f:
            return json.load(f)["rows"]
    except (OSError, ValueError, KeyError):
        return None


def load(path):
    """Rows of one PDF: from the cache if this exact file was read before (same parser, same settings; no password
    needed then), else read and cached."""
    try:
        with open(cache_entry(path), encoding="utf-8") as f:
            hit = json.load(f)
        print(hit["log"], end="")
        return hit["rows"]
    except (OSError, ValueError, KeyError):
        pass  # not read before (or an unreadable entry): read the PDF
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        rows = read_pdf(path)
    print(buf.getvalue(), end="")
    remember(path, rows, buf.getvalue())
    return rows


def prune_cache():
    """Drop entries no PDF used this run (a deleted statement, an older parser or setting)."""
    for name in os.listdir(CACHE) if os.path.isdir(CACHE) else []:
        if name.endswith(".json") and name[:-5] not in USED:
            os.remove(os.path.join(CACHE, name))


def read_pdf(path):
    """Extract rows from a PDF: no password, then each known password, then ask (if someone can answer)."""
    errors = []
    for pw in candidates(path):
        try:
            return extract(path, pw)
        except PdfminerException as e:
            if not wrong_password(e):
                raise  # a corrupt or half-downloaded file: main() prints SKIP and goes on with the other statements
            errors.append(e)
    if (
        not sys.stdin.isatty()
    ):  # the Gmail listener / a script: nobody to ask. Stop rather than write a ledger missing this file.
        keys = " / ".join(b.passwords[0] for b in BANKS)
        sys.exit(
            f"No known password opens {os.path.basename(path)} ({why(errors[-1])}). Type it on the Passwords step "
            "(Add statements in the app) and tick Remember, so updates that run on their own can open it too "
            f"(it is saved as {keys} in the settings file). Ledger left unchanged."
        )
    named = bank_from_name(path)
    last = None
    for _ in range(3):
        pw = getpass.getpass(f"{named.name if named else 'PDF'} password for {os.path.basename(path)}: ")
        try:
            rows = extract(path, pw)
        except PdfminerException as e:
            if not wrong_password(e):
                raise
            last = e
            print(f"  that password doesn't open it ({why(e)})")
            continue
        passwords().append(pw)  # reuse for the next file
        return rows
    raise last


def by_minute(r):
    """Sort key. Date only: a stable sort keeps rows of one minute in statement order, which is the order their
    balances chain (sorting Balance as text put "70.00" after "160.00" and the dashboard read the wrong last row)."""
    return r["Date"]


def same_payment(r, s, window):
    """Could known row s be manual row r? Same bank and amount, and close in time: within the bank's notice_window, or
    for a row typed without a time, the same day (or posted late, early the next day)."""
    if s.get("Bank") != r["Bank"] or float(s["Amount"]) != float(r["Amount"]):
        return False
    hours, late = window(s)
    gap = datetime.fromisoformat(s["Date"]) - datetime.fromisoformat(r["Date"])
    if len(r["Date"]) > 10:
        return abs(gap) <= timedelta(hours=hours)
    return timedelta(0) <= gap < timedelta(days=1, hours=hours if late else 0)


# Krungthai prints a shop's QR payment as "004-BILLERID": the shop's bank, the same text for every shop of that bank.
NO_SHOP = re.compile(r"\b\d{3}-BILLERID\b")


def name_shop(row, email):
    """Keep the shop's name from the payment email on such a statement row, as " (email) SHOP": the form email rows
    have, which the page reads the payee from. It goes before the "~ Future Amount" tail, which the page cuts off."""
    shop = email["Description"].partition("(email)")[2].strip()
    if shop and email["Category"] == "Bill / purchase" and "(email)" not in row["Description"]:
        row["Description"] = NO_SHOP.sub(lambda m: f"{m[0]} (email) {shop}", row["Description"], count=1)


def fit(r, s):
    """How well statement row s fits email or typed row r (smaller = better)."""
    apart = datetime.fromisoformat(s["Date"]) - datetime.fromisoformat(r["Date"])
    return s["Category"] != r["Category"], abs(apart)


def own_transfers(rows):
    """Money moved between your own accounts (KTB <-> KBank) is neither income nor spending.

    A pair = same amount, opposite direction, different banks, within 2 minutes. Both rows become
    "Own transfer", which the dashboard leaves out of income, expenses and the spend rate.
    ponytail: greedy 1:1 scan; an unrelated same-amount pair inside 2 minutes would also match. If a real payment
    ever turns up as "Own transfer", also require the other bank's name or account in the description.
    """
    when = lambda r: datetime.fromisoformat(r["Date"])  # time is optional
    banks = [r for r in rows if r.get("Bank") not in (None, "", "Manual")]
    used = set()
    for a in banks:
        if float(a["Amount"]) >= 0 or a["ID"] in used:
            continue
        b = next(
            (
                b
                for b in banks
                if b["ID"] not in used
                and b["Bank"] != a["Bank"]
                and abs(float(b["Amount"]) + float(a["Amount"])) < 0.005
                and abs(when(b) - when(a)) <= timedelta(minutes=2)
            ),
            None,
        )
        if b:
            used |= {a["ID"], b["ID"]}
            a["Category"] = b["Category"] = "Own transfer"
            print(f"  own transfer: {a['Date']} {a['Bank']} -> {b['Bank']} {-float(a['Amount']):,.2f}")


def main(progress=None) -> int:
    """progress(stage, done=0, total=0), if given, hears each stage as it starts ("read" per file, "merge",
    "build"): the add page's loader shows it."""
    step = progress or (lambda *a: None)
    USED.clear()  # a long-running process (the app) calls main() again: prune from this run only
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    src_dir = args[0] if len(args) > 0 else os.path.join(ROOT, "Statement")
    dst = args[1] if len(args) > 1 else os.path.join(HERE, "ledger.csv")

    pdfs = sorted(glob.glob(os.path.join(src_dir, "*.pdf")))
    if not pdfs:
        print(f"No PDFs found in {src_dir}/", file=sys.stderr)
        return 1

    by_id, merged, skipped, conflicts = {}, [], [], []
    reworded = 0
    for i, path in enumerate(pdfs, 1):
        name = os.path.basename(path)
        step("read", i, len(pdfs))
        try:
            rows = load(path)
        except Exception as e:
            reason = (str(e).splitlines() or [type(e).__name__])[0][:60]
            skipped.append((name, reason))
            detail = f": {e}" if isinstance(e, ValueError) else ""  # our own parse checks explain themselves
            print(f"  SKIP {name}: could not read ({why(e)}{detail})")
            continue
        new = 0
        for r in stamp_ids(rows):
            old = by_id.get(r["ID"])
            if old is not None:  # same minute + same signed amount + same occurrence = same transaction
                diff = differences(old, r)
                if diff == ["description differs"]:
                    # Same money, new wording: the bank renamed the type in a later statement (e.g. จ่ายค่าสินค้า/บริการ
                    # (CGSWP) became หักบัญชีอัตโนมัติ (CGSWP)). Files load oldest first (Gmail ids grow over time), so
                    # take the newer wording; then one payee reads the same in every month and labels match all of it.
                    old["Description"], old["Category"] = r["Description"], r["Category"]
                    reworded += 1
                elif diff:
                    conflicts.append(f"{r['Date']}  {float(r['Amount']):+,.2f}  in {name}: {', '.join(diff)}")
                continue
            by_id[r["ID"]] = r
            merged.append(r)
            new += 1
        print(f"  {name}: {len(rows):>4} rows, {new:>4} new, {len(rows) - new:>4} duplicate")

    if reworded:
        print(f"  {reworded} row(s) took the newer statement's wording for the same transaction")

    if not merged:
        # Never overwrite a good ledger.csv with nothing. Checked on the statement rows, before the manual rows join:
        # a hand-entered row alone must not replace a ledger because every PDF was skipped.
        print("\nNo transactions were read — ledger and dashboard left unchanged.")
        if skipped:
            print(f"  {len(skipped)} file(s) skipped (wrong/no password): " + ", ".join(n for n, _ in skipped))
        print("(Check the password, or that Statement/ holds valid PDFs.)")
        return 1

    step("merge")
    # Payment emails and hand-entered rows (the add page's "Add one transaction") live in manual_entries.csv.
    manual = os.path.join(HERE, "manual_entries.csv")
    if os.path.exists(manual):
        with open(manual, newline="", encoding="utf-8-sig") as f:
            listed = list(csv.DictReader(f))
        extra = []
        for n, r in enumerate(listed, 2):  # line 1 is the header
            try:
                datetime.fromisoformat(r["Date"])
                float(r["Amount"])
            except (KeyError, TypeError, ValueError):
                print(
                    f"  manual_entries.csv line {n} skipped: needs a Date like 2026-01-31 or 2026-01-31 14:05 "
                    "and a numeric Amount"
                )
                continue
            extra.append(r)
        for r in extra:
            r["Bank"] = manual_bank(r)
        extra.sort(key=typed)  # emails first: a typed row then gives way to the email of the same payment
        extra = stamp_ids(extra)
        # Same-minute matches first (stable), so a looser match can't take the row another email fits exactly.
        extra.sort(key=lambda r: (typed(r), r["ID"] not in by_id))
        added = early = 0
        stmt = list(merged)  # statement rows only (before any manual row is added)
        known = list(merged)  # what a typed row is checked against: statement rows, plus the emails added below
        # Rows already matched, apart: one payment can be typed, emailed and in the statement.
        claimed, claimed_typed = set(), set()
        first = {}  # each bank's earliest statement row
        for s in stmt:
            first[s.get("Bank")] = min(first.get(s.get("Bank"), s["Date"]), s["Date"])
        for r in extra:
            by_hand = typed(r)
            taken = claimed_typed if by_hand else claimed
            if r["ID"] in by_id:  # the bank statement already has it
                taken.add(r["ID"])
                if not by_hand and by_id[r["ID"]].get("Bank") == r["Bank"]:
                    name_shop(by_id[r["ID"]], r)
                print(
                    f"  manual entry skipped, already in a statement: {r['Date']}  "
                    f"{float(r['Amount']):+,.2f}  {r['Description']}"
                )
                continue
            if r["Bank"] != "Manual":  # a payment email (fetch_gmail) or typed bank row: the bank's statement row wins
                if not by_hand and r["Date"] < first.get(r["Bank"], "9999"):
                    # Older than that bank's statements (K PLUS mail goes back years): no statement to check it
                    # against, no income beside it, and a transfer in from your other bank would count twice.
                    early += 1
                    continue
                # Payment emails carry the payment time, but the statement can post it later: same amount within the
                # bank's notice_window of a not-yet-matched statement row = same transaction.
                # ponytail: fixed windows, 1:1 greedy; widen/narrow per bank if payments post later/earlier than that
                window = BY_ID[r["Bank"]].notice_window if r["Bank"] in BY_ID else lambda s: (4, False)
                rows = known if by_hand else stmt
                near = [s for s in rows if s["ID"] not in taken and same_payment(r, s, window)]
                if near:  # the same kind of payment first, then the closest in time
                    hit = min(near, key=functools.partial(fit, r))
                    taken.add(hit["ID"])
                    if not by_hand:
                        name_shop(hit, r)
                    print(
                        f"  {'typed entry' if by_hand else 'notice'} matched to a known row, skipped: {r['Date']}  "
                        f"{float(r['Amount']):+,.2f}  (known row {hit['Date']})"
                    )
                    if window(hit)[1] and not by_hand:
                        # The statement prints when the bank posted it (e.g. ~01:48 next day); the email says when it
                        # was paid. Keep the paid time. Amount, balance and ID stay the statement's.
                        hit["Date"] = r["Date"]
                    continue
            by_id[r["ID"]] = r
            merged.append(r)
            if not by_hand:
                known.append(r)
            added += 1
        print(f"  manual entries: {added} added of {len(extra)}")
        if early:
            print(f"  {early} payment email(s) left out: older than that bank's first statement row")

    if conflicts:
        print(
            f"\n  CONFLICT: {len(conflicts)} transaction(s) appear in two statements with different details "
            "(the earlier copy was kept; check them):"
        )
        for c in conflicts:
            print(f"    {c}")
    if len({r["ID"] for r in merged}) != len(merged):  # not an assert: those vanish under python -O
        raise AssertionError("duplicate transaction IDs after merge")

    own_transfers(merged)
    merged.sort(key=by_minute)
    write_csv(merged, dst)
    prune_cache()

    print(f"\nMerged {len(pdfs) - len(skipped)} statement(s) -> {dst}")
    print(f"  {len(merged)} unique transactions")
    print(f"  {merged[0]['Date']}  ->  {merged[-1]['Date']}")
    if skipped:
        print(f"  {len(skipped)} file(s) skipped (wrong/no password): " + ", ".join(n for n, _ in skipped))

    # Rebuild the local dashboard from the freshly merged ledger.
    print()
    step("build")
    build_dashboard.build(csv_path=dst)
    print("\nDone. Open Dashboard.html (project folder) in your browser.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
