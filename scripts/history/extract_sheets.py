#!/usr/bin/env python3
"""
Season-master workbook -> per-event lineup JSON.

    python3 -I scripts/history/extract_sheets.py <dir-with-YYYY.xlsx> <out-dir> [year ...]

Reads each season workbook (exported from Google Sheets as .xlsx, VALUES not
formulas) and writes <out-dir>/<year>.json holding, for every event tab, the
lineup each team STARTED and whatever the sheet itself reported for it.

WHY THE LINEUPS ARE THE POINT
-----------------------------
Several seasons lost their results: the per-event numbers were live IMPORTHTML
pulls from pgatour.com that were never pasted as values, and they now read
#N/A. The *names* did not break. Every event tab still lists, per team, the
players who started, so the lineup is recoverable and the money is rebuilt from
public tour results (scripts/history/fetch-espn.mjs + reconstruct.mjs).

The sheet's own numbers are kept too — as `sheet` on each player — because in
the seasons that did NOT break they are the answer key the rebuild is validated
against. A rebuild that cannot reproduce 2021 does not get to speak for 2023.

This file only reads the workbook. It decides nothing about golfers: no name
matching, no scoring. Both live in Node (reconstruct.mjs) so they go through
api/_playerNames.js and api/_rules.js like everything else in this repo.
"""
import json, re, sys, unicodedata
from pathlib import Path
import openpyxl

# Manager <- every label a franchise ever used (confirmed with the league).
MANAGERS = {
    "TJ Crawforth":      ["detroit rock city", "drc"],
    "Josh Fano":         ["youll fing see", "you'll f***ing see", "yfs", "nubs", "twhooo", "twistface",
                          "gbd", "better fing hold on", "choke city",
                          "im baaaaccckk", "i'm baaaaccckk", "im waaaaay baaaaccckk",
                          "i'm waaaaay baaaaccckk", "baaaaccckk", "iwb", "ss express", "hip happens"],
    "Michael Hershfield": ["dirty birdies", "dirty bird(ies)", "dirty birds", "db"],
    "Aaron Jensen":      ["air jordan", "the big cats back", "the big cat's back", "big cat",
                          "world #1", "world 1", "w#1", "w1"],
    "Dave Lutz":         ["mac12", "texas bulldozers", "tbdzr", "national champs", "natl champs",
                          "wtf point", "wtfp", "cttp", "nc", "pops llc", "pops, llc", "pops"],
}


def norm_label(s):
    if s is None:
        return ""
    s = str(s).lower().replace("(m)", " ").replace("*", " ")
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    s = re.sub(r"[^a-z0-9#, ]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


LABEL2MGR = {norm_label(l): m for m, ls in MANAGERS.items() for l in ls}


def cell(v):
    """Workbook value -> JSON-safe. Error cells (#N/A, #REF!) become {"err": ...}."""
    if v is None or v == "":
        return None
    if isinstance(v, str) and v.startswith("#") and v.rstrip("!?").upper() in (
            "#N/A", "#REF", "#VALUE", "#NAME", "#DIV/0", "#NUM", "#NULL", "#ERROR"):
        return {"err": v}
    if isinstance(v, str) and v.strip().lower() == "loading...":
        return {"err": "loading"}
    if isinstance(v, float) and v.is_integer():
        return int(v)
    if isinstance(v, (int, float, str)):
        return v
    return str(v)


def is_event_tab(ws):
    """An event tab has a 'Round 1' header in B1 or B2 and a 'Total' row in col A."""
    hdr = any(str(ws.cell(r, 2).value or "").strip().lower() == "round 1" for r in (1, 2))
    if not hdr:
        return False
    for r in range(1, min(ws.max_row, 80) + 1):
        if str(ws.cell(r, 1).value or "").strip().lower() == "total":
            return True
    return False


def parse_event_tab(ws):
    """-> list of team blocks [{label, manager, players:[...], sheetTotal}]."""
    blocks, cur = [], None
    for r in range(1, min(ws.max_row, 120) + 1):
        a = ws.cell(r, 1).value
        a_txt = str(a).strip() if a not in (None, "") else ""
        low = norm_label(a_txt)
        if not a_txt:
            continue
        if low in LABEL2MGR:
            cur = {"label": a_txt, "manager": LABEL2MGR[low], "row": r, "players": [], "sheetTotal": None}
            blocks.append(cur)
        elif low == "total":
            if cur is not None:
                cur["sheetTotal"] = cell(ws.cell(r, 7).value)
            cur = None
        elif cur is not None:
            cur["players"].append({
                "name": a_txt,
                # sheet-reported: round-leader bonus cells, place, earnings, row total
                "sheet": {"b1": cell(ws.cell(r, 2).value), "b2": cell(ws.cell(r, 3).value),
                          "b3": cell(ws.cell(r, 4).value), "place": cell(ws.cell(r, 5).value),
                          "earnings": cell(ws.cell(r, 6).value), "total": cell(ws.cell(r, 7).value)},
                "submitted": cell(ws.cell(r, 8).value),
            })
    return blocks


def extract_year(path):
    wb = openpyxl.load_workbook(path, data_only=True)
    events = []
    for idx, ws in enumerate(wb.worksheets):
        if not is_event_tab(ws):
            continue
        blocks = parse_event_tab(ws)
        if not blocks:
            continue
        events.append({
            "tab": ws.title, "tabIndex": idx,
            "a1": cell(ws.cell(1, 1).value) if not str(ws.cell(1, 1).value or "").strip().lower() == "round 1" else None,
            "teams": blocks,
        })
    return {"tabs": len(wb.sheetnames), "events": events}


def main():
    src, out = Path(sys.argv[1]), Path(sys.argv[2])
    years = sys.argv[3:] or sorted(p.stem for p in src.glob("[0-9][0-9][0-9][0-9].xlsx"))
    out.mkdir(parents=True, exist_ok=True)
    for y in years:
        data = extract_year(src / f"{y}.xlsx")
        data["season"] = int(y)
        (out / f"{y}.json").write_text(json.dumps(data, indent=1))
        n_teams = sum(len(e["teams"]) for e in data["events"])
        n_pl = sum(len(t["players"]) for e in data["events"] for t in e["teams"])
        unk = {t["label"] for e in data["events"] for t in e["teams"] if t["manager"] is None}
        print(f"{y}: {len(data['events'])} event tabs, {n_teams} team-blocks, {n_pl} lineup rows")


if __name__ == "__main__":
    main()
