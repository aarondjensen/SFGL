#!/usr/bin/env python3
"""Extract the league's Records workbook (all-time tables, 2011-2026).

    python3 -I scripts/history/extract_records.py <records.xlsx> <out.json>

Records tab: champions (year, team, total, margin) plus three franchise x year
tables (event wins, non-start winners, final finish). Swings tab: each team's
earnings per swing per year (2013-2026). Franchise rows in the Records tables
are named by the original franchise slot, not the year's label, so they map to
managers directly.
"""
import json, os, sys
import openpyxl
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from extract_sheets import LABEL2MGR, norm_label  # noqa: E402

SLOT = {'detroit rock city': 'TJ Crawforth', 'twistface': 'Josh Fano', 'dirty birdies': 'Michael Hershfield',
        'air jordan': 'Aaron Jensen', 'national champs': 'Dave Lutz'}

def mgr_of_slot(name):
    return SLOT.get(norm_label(name)) if name else None

def table(ws, title_row, first, last):
    """Header row = title_row+1 ('Team', 2011.. ); data rows until a non-franchise label."""
    hdr = [c.value for c in ws[title_row + 1]]
    years = {j: int(v) for j, v in enumerate(hdr) if j >= 6 and isinstance(v, (int, float))}
    out = {}
    r = title_row + 2
    while True:
        row = [c.value for c in ws[r]]
        m = mgr_of_slot(row[5])  # column F
        if not m: break
        out[m] = {str(y): row[j] for j, y in years.items() if isinstance(row[j], (int, float))}
        r += 1
    return out

def main():
    wb = openpyxl.load_workbook(sys.argv[1], data_only=True)
    ws = wb['Records']
    champs = []
    for r in range(3, 40):
        y, team, total, margin = [ws.cell(r, c).value for c in (1, 2, 3, 4)]
        if not isinstance(y, (int, float)) or not team: continue
        label, _, person = str(team).rpartition(', ')
        name = {'David Lutz': 'Dave Lutz', 'Aaron Jenson': 'Aaron Jensen'}.get(person, person)
        champs.append({'season': int(y), 'label': label, 'manager': name, 'total': total,
                       'margin': margin if isinstance(margin, (int, float)) else None})
    out = {'champions': champs,
           'wins': table(ws, 2, 0, 0), 'nonStartWins': table(ws, 20, 0, 0), 'finish': table(ws, 29, 0, 0)}
    sw = wb['Swings']; swings = []
    for r in sw.iter_rows(min_row=2, values_only=True):
        n, y, team = r[0], r[1], r[2]
        if not isinstance(y, (int, float)) or not team: continue
        m = LABEL2MGR.get(norm_label(team))
        swings.append({'season': int(y), 'team': team, 'manager': m, 'tournaments': n,
                       'west': r[3], 'spring': r[4], 'summer': r[5], 'fall': r[6], 'total': r[7]})
    out['swings'] = swings
    json.dump(out, open(sys.argv[2], 'w'), indent=0)
    print('champions', len(champs), {k: len(v) for k, v in out.items() if isinstance(v, dict)}, 'swings', len(swings),
          'unmapped', [s['team'] for s in swings if not s['manager']])

main()
