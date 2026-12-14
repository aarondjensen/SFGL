#!/usr/bin/env python3
"""Extract rosters, drafts and transactions from season workbooks.

    python3 -I scripts/history/extract_league.py <dir with YYYY.xlsx> <out dir> [years]

Writes <out>/<year>.league.json. Only reads cells it can place by header text,
so it never touches the 'Username/Password' cells that sit in row 1 of some
Rosters tabs. Name matching and ESPN ids happen later, in Node.
"""
import json, re, sys, os
import openpyxl
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from extract_sheets import LABEL2MGR, norm_label  # noqa: E402

def txt(v):
    if v is None: return None
    s = str(v).strip()
    return s or None

def num(v):
    try: return float(v)
    except (TypeError, ValueError): return None

def split_player(raw):
    """'**Rory McIlroy (12 of 12)' -> (name, keeper marks, starts 'x of y')."""
    s = txt(raw) or ''
    marks = len(s) - len(s.lstrip('*'))
    s = s.lstrip('*').strip()
    m = re.search(r'\((\d+)\s*of\s*(\d+)\)\s*$', s)
    starts = None
    if m:
        starts = [int(m.group(1)), int(m.group(2))]
        s = s[:m.start()].strip()
    return s, marks, starts

def parse_rosters(ws):
    rows = list(ws.iter_rows(values_only=True))
    hdr = None
    for i, r in enumerate(rows[:6]):
        hits = [(j, c) for j, c in enumerate(r) if txt(c) and norm_label(c) in LABEL2MGR]
        if len(hits) >= 4: hdr = (i, hits); break
    if not hdr: return []
    i, hits = hdr
    out = []
    for j, label in hits:
        players = []
        for r in rows[i + 1:]:
            v = r[j] if j < len(r) else None
            if txt(v) is None: break
            name, marks, starts = split_player(v)
            # 2023+ layout keeps keeper stars in the column to the left
            left = txt(r[j - 1]) if j > 0 and j - 1 < len(r) else None
            if left and set(left) == {'*'}: marks = max(marks, len(left))
            if re.fullmatch(r'[\d.]+', name): break  # a stray number, not a golfer
            players.append({'name': name, 'keeper': marks, 'starts': starts})
        out.append({'label': txt(label), 'manager': LABEL2MGR[norm_label(label)], 'players': players})
    return out

def parse_draft(ws):
    rows = list(ws.iter_rows(values_only=True))
    for i, r in enumerate(rows[:6]):
        cells = {str(c).strip().upper(): j for j, c in enumerate(r) if c is not None}
        if 'OVERALL' in cells and 'PLAYER NAME' in cells:
            col = {k: cells[k] for k in ('OVERALL', 'TEAMS', 'TP', 'PLAYER NAME', 'ROUND') if k in cells}
            break
    else:
        return parse_draft_grid(rows)
    picks = []
    for r in rows[i + 1:]:
        o = num(r[col['OVERALL']]) if col['OVERALL'] < len(r) else None
        if o is None: break
        name, marks, starts = split_player(r[col['PLAYER NAME']] if col['PLAYER NAME'] < len(r) else None)
        picks.append({'overall': int(o), 'team': txt(r[col['TEAMS']]), 'round': int(num(r[col['TP']]) or 0) or None,
                      'name': name, 'keeper': marks})
    return picks

def parse_draft_grid(rows):
    """2020: a Round x manager grid (no overall order) headed by surnames."""
    for i, r in enumerate(rows[:8]):
        cells = {str(c).strip(): j for j, c in enumerate(r) if c is not None}
        if 'Round' in cells and len(cells) >= 6:
            mgr_cols = {k: j for k, j in cells.items() if k != 'Round' and not k.lower().startswith('keeper')}
            break
    else:
        return None
    picks = []
    for r in rows[i + 1:]:
        rd = num(r[cells['Round']])
        if rd is None: break
        for team, j in mgr_cols.items():
            name, marks, _ = split_player(r[j] if j < len(r) else None)
            if name: picks.append({'overall': None, 'team': team, 'round': int(rd), 'name': name, 'keeper': marks})
    return picks

def parse_transactions(ws):
    rows = list(ws.iter_rows(values_only=True))
    ev = [(j, txt(c)) for j, c in enumerate(rows[0]) if j > 0 and txt(c)]
    out = []; team = None
    for r in rows[2:]:
        a = txt(r[0]) if r else None
        if a is None: continue
        if norm_label(a) in LABEL2MGR:
            team = a; continue
        if team is None or a.lower().startswith('number'): continue
        for j, ename in ev:
            add = txt(r[j]) if j < len(r) else None
            drop = txt(r[j + 1]) if j + 1 < len(r) else None
            fee = num(r[j + 2]) if j + 2 < len(r) else None
            if add or drop:
                out.append({'team': team, 'manager': LABEL2MGR[norm_label(team)], 'event': ename, 'n': int(num(a) or 0),
                            'add': add, 'drop': drop, 'fee': fee})
    return out

def main():
    src, dst = sys.argv[1], sys.argv[2]
    years = [int(y) for y in sys.argv[3:]] or list(range(2015, 2027))
    os.makedirs(dst, exist_ok=True)
    for y in years:
        wb = openpyxl.load_workbook(os.path.join(src, f'{y}.xlsx'), data_only=True)
        d = {'season': y}
        d['rosters'] = parse_rosters(wb['Rosters']) if 'Rosters' in wb.sheetnames else []
        d['draft'] = parse_draft(wb['DRAFT']) if 'DRAFT' in wb.sheetnames else None
        d['transactions'] = parse_transactions(wb['Transactions']) if 'Transactions' in wb.sheetnames else []
        json.dump(d, open(os.path.join(dst, f'{y}.league.json'), 'w'))
        codes = sorted({p['team'] for p in (d['draft'] or []) if p['team']})
        print(y, 'rosters', [(r['label'][:10], len(r['players'])) for r in d['rosters']],
              'draft', len(d['draft'] or []), codes, 'tx', len(d['transactions']))

main()
