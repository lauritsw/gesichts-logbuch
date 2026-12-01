"""Baut data/obf-index.json: Namensliste aller Produkte aus Open Beauty Facts
(Barcode, Name, Marke, ob eine Inhaltsstoffliste da ist) für die Suche in der App.

Quelle: täglicher CSV-Export von Open Beauty Facts (Open Database License).
Läuft wöchentlich als GitHub Action (.github/workflows/obf-index.yml).
"""
import csv, gzip, io, json, os, sys, time, urllib.request

SRC = os.environ.get('OBF_CSV', 'https://static.openbeautyfacts.org/data/en.openbeautyfacts.org.products.csv.gz')
OUT = os.environ.get('OBF_OUT', os.path.join(os.path.dirname(__file__), '..', 'data', 'obf-index.json'))

csv.field_size_limit(sys.maxsize)


def clean(s, n=90):
    s = ' '.join((s or '').replace(' ', ' ').split())
    return s[:n]


def main():
    req = urllib.request.Request(SRC, headers={'User-Agent': 'Skincare-Logbuch/1 (github.com/lauritsw/gesichts-logbuch)'})
    rows, seen = [], set()
    with urllib.request.urlopen(req, timeout=600) as res:
        raw = gzip.GzipFile(fileobj=res) if SRC.endswith('.gz') else res
        text = io.TextIOWrapper(raw, encoding='utf-8', errors='replace', newline='')
        reader = csv.DictReader(text, delimiter='\t', quoting=csv.QUOTE_NONE)
        for r in reader:
            code = (r.get('code') or '').strip()
            if not code or code in seen:
                continue
            name = clean(r.get('product_name') or r.get('generic_name'))
            brand = clean((r.get('brands') or '').split(',')[0], 40)
            if not name and not brand:
                continue
            seen.add(code)
            ing = 1 if (r.get('ingredients_text') or '').strip() else 0
            rows.append([code, name, brand, ing])
    if len(rows) < 1000 and not os.environ.get('OBF_TEST'):
        raise SystemExit(f'Nur {len(rows)} Produkte – Export vermutlich kaputt, Liste bleibt unverändert')
    rows.sort(key=lambda r: (r[2].lower(), r[1].lower()))
    out = {
        'v': 1, 'at': time.strftime('%Y-%m-%d'), 'n': len(rows),
        'quelle': 'Open Beauty Facts – https://world.openbeautyfacts.org',
        'lizenz': 'Open Database License (ODbL) 1.0 – https://opendatacommons.org/licenses/odbl/1-0/',
        'felder': ['code', 'name', 'marke', 'inhaltsstoffe'],
        'p': rows,
    }
    os.makedirs(os.path.dirname(os.path.abspath(OUT)), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    print(f'{len(rows)} Produkte, {os.path.getsize(OUT) / 1e6:.1f} MB → {OUT}')


if __name__ == '__main__':
    main()
