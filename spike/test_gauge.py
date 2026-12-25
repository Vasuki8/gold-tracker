#!/usr/bin/env python3
"""
Do spike/changes.py and assets/app.js count a month the same way?

changes.py carries a Python port of the page's gauge (buildModel()/headline()) and of how it reads the
owner's trigger (triggerRule()/triggerRuns()), so that the alert job says "below your trigger" exactly
when the page does. Nothing enforces that the two stay in step except this test: it runs both on the
committed data and on a few edited copies of it (a late filer, a dropped month, a big purchase, a
holder gone stale, Turkey absent) with several triggers, and compares the results, the figures
without Turkey included. Then it checks what an alert says: a crossing is news, once, in both
directions, and the title names what happened.

    python spike/test_gauge.py            # exit 0 = every case agrees

Needs Node.js for the JavaScript side (spike/gauge_js.mjs). Standard library otherwise.
"""
import copy
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "spike"))
import changes  # noqa: E402

DATA = ROOT / "data" / "gold_tonnes.json"


# Triggers to compare, the committed one first: both bases, several months to count, a line the total
# has been below for years, and files a person could plausibly break by hand.
JOURNALS = [json.loads((ROOT / "data" / "journal.json").read_text(encoding="utf-8")), *(
    {"trigger": t} for t in (
        {"t": 160}, {"t": 349, "basis": "all holders", "months": 2}, {"t": 360.5, "basis": " Without turkey ", "months": 3},
        {"t": 5000, "basis": "without Turkey"}, {"t": -50, "months": 0}, {"t": 340, "months": "2"}, {"t": 340, "months": 2.0},
        {"t": "160"}, {"t": None}, {"t": True}, {})), {}, {"trigger": None}]


def js_gauge(node, path, journals):
    out = subprocess.run([node, str(ROOT / "spike" / "gauge_js.mjs"), str(path), str(journals)], capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


def py_gauge(raw):
    g = changes.gauge(raw)
    g["pending"] = {k: round(v, 3) for k, v in g["pending"].items()}
    rules = [changes.trigger_rule(j) for j in JOURNALS]
    g["lines"] = [changes.gauge(raw, r)["line"] if r else None for r in rules]
    return g


def alert_checks():
    """What the alert says when the total crosses the line, and when it doesn't. -> [(title, passed)]
    On made-up holders, so new IMF data can't change the answer: Poland +10 t and Kazakhstan +5 t a
    month (180 t over 12 months), Turkey going up and down by 2 t."""
    months = [changes.key(changes.idx("2023-01") + n) for n in range(42)]  # to June 2026
    raw = {"countries": {"POL": [[k, 200.0 + 10 * n] for n, k in enumerate(months)],
                         "KAZ": [[k, 100.0 + 5 * n] for n, k in enumerate(months)],
                         "TUR": [[k, 700.0 + 2 * (n % 2)] for n, k in enumerate(months)]}}
    low = copy.deepcopy(raw)
    low["countries"]["POL"][-1][1] -= 60  # the last month revised: 120 t over 12 months
    big = copy.deepcopy(raw)
    add_month(big, "TUR", "2026-07", raw["countries"]["TUR"][-1][1] - 66.5)

    def alert(old, new, **trigger):
        rule = changes.trigger_rule({"trigger": {"basis": "without Turkey", **trigger}})
        items = changes.diff(old, new)
        entry = {"counts": {kind: sum(x["kind"] == kind for x in items) for kind in ("new", "revised", "gone")},
                 "gauge": {"before": changes.gauge(old, rule), "after": changes.gauge(new, rule)}, "items": items}
        lines = changes.news(entry)
        return lines, *changes.issue_text(entry, lines, "https://example.test/")

    down, up, same = alert(raw, low, t=150), alert(low, raw, t=150), alert(raw, low, t=100)
    two, move, none = alert(raw, low, t=150, months=2), alert(raw, big, t=150), alert(raw, low, t="x")
    says = lambda a, text: any(x.startswith(text) for x in a[0])
    return [
        ("falling through the line is news, and the title leads with it", says(down, "Below your trigger") and "update: below your trigger" in down[1]),
        ("rising back over it is news too", says(up, "Back above your trigger") and "back above your trigger" in up[1]),
        ("a fall that stays above the line isn't a crossing", not says(same, "Below your trigger")),
        ("one month below doesn't count when the journal asks for two", not says(two, "Below your trigger")),
        ("a big move alone names the holder in the title", "Turkey −66.5 t" in move[1] and "trigger" not in move[1]),
        ("an unusable trigger is left out, not a crash", not says(none, "Below your trigger") and "your trigger" not in none[2]),
        ("no alert mentions a pace", not any(w in x for a in (down, up, same, two, move, none) for x in a[1:] for w in ("Speeding", "Slowing", "pace"))),
    ]


def drop_last(raw, code, n):
    """A holder that hasn't filed its last n months yet."""
    raw["countries"][code] = raw["countries"][code][:-n]


def drop_month(raw, code, key):
    """One month missing inside a series: the change must bridge the gap."""
    raw["countries"][code] = [r for r in raw["countries"][code] if r[0] != key]


def add_month(raw, code, key, value):
    raw["countries"][code] = sorted(raw["countries"][code] + [[key, value]])


def cases(raw):
    newest = max(r[0] for rows in raw["countries"].values() for r in rows)
    y, mo = map(int, newest.split("-"))
    nxt = f"{y + (mo == 12)}-{(mo % 12) + 1:02d}"
    big = sorted(raw["countries"], key=lambda c: -raw["countries"][c][-1][1])[:12]
    tur = "TUR" if "TUR" in raw["countries"] else big[0]
    yield "committed data", raw
    c = copy.deepcopy(raw); drop_last(c, tur, 2); yield f"{tur} two months late", c
    c = copy.deepcopy(raw); [drop_last(c, code, 1) for code in big]; yield "12 largest holders a month late", c
    c = copy.deepcopy(raw); drop_month(c, tur, raw["countries"][tur][-2][0]); yield f"{tur} missing a month inside its series", c
    c = copy.deepcopy(raw); add_month(c, "POL", nxt, raw["countries"]["POL"][-1][1] + 25); yield f"Poland files {nxt} with +25 t", c
    c = copy.deepcopy(raw); drop_last(c, "USA", 8); yield "US stale (no report for 8 months)", c
    c = copy.deepcopy(raw); c["countries"] = {k: v for k, v in c["countries"].items() if k in big}; yield "only the 12 largest holders", c
    c = copy.deepcopy(raw)
    for code in list(c["countries"])[:20]:
        add_month(c, code, nxt, c["countries"][code][-1][1] - 3)
    yield f"20 holders report {nxt} with sales", c
    c = copy.deepcopy(raw); c["countries"].pop("TUR", None); yield "Turkey absent (the without-Turkey figures equal the rest)", c


def main():
    node = shutil.which("node")
    if not node:
        print("FAIL Node.js is needed to run the page's model (spike/gauge_js.mjs)")
        return 1
    raw = json.loads(DATA.read_text(encoding="utf-8"))
    failed = 0
    with tempfile.TemporaryDirectory() as tmp:
        journals = Path(tmp) / "journals.json"
        journals.write_text(json.dumps(JOURNALS), encoding="utf-8")
        for n, (title, data) in enumerate(cases(raw)):
            path = Path(tmp) / f"case{n}.json"
            path.write_text(json.dumps(data), encoding="utf-8")
            js, py = js_gauge(node, path, journals), py_gauge(data)
            ok = js == py
            failed += not ok
            print(f"  {'PASS' if ok else 'FAIL'}  {title}: {py['complete']} {py['r12']:+} t ({py['r12x']:+} t without Turkey)")
            if not ok:
                for k in sorted(set(js) | set(py)):
                    if js.get(k) != py.get(k):
                        print(f"        {k}: page {js.get(k)!r} vs changes.py {py.get(k)!r}")
    print("changes.py and app.js agree on every case." if not failed else f"{failed} case(s) disagree: fix changes.py or app.js so the alert matches the page.")
    for title, ok in alert_checks():
        print(f"  {'PASS' if ok else 'FAIL'}  {title}")
        failed += not ok
    return 1 if failed else 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(main())
