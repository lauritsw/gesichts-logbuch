"""Baut data/obf-index.json: Namensliste der Produkte aus Open Beauty Facts mit
Inhaltsstoffliste (Barcode, Name, Marke, Verweis aufs Foto der Vorderseite) für die Suche
in der App. Produkte ohne Inhaltsstoffliste werden weggelassen.

Quelle: täglicher CSV-Export von Open Beauty Facts (Open Database License).
Läuft wöchentlich als GitHub Action (.github/workflows/obf-index.yml).
"""
import csv, gzip, io, json, os, sys, time, urllib.request

IMG_PREFIX = 'https://images.openbeautyfacts.org/images/products/'
SRC = os.environ.get('OBF_CSV', 'https://static.openbeautyfacts.org/data/en.openbeautyfacts.org.products.csv.gz')
OUT = os.environ.get('OBF_OUT', os.path.join(os.path.dirname(__file__), '..', 'data', 'obf-index.json'))

csv.field_size_limit(sys.maxsize)


def clean(s, n=90):
    s = ' '.join((s or '').replace(' ', ' ').split())
    return s[:n]


def marke(r):
    # „brands“ ist im Export von Open Beauty Facts oft leer – dann die Marken-Tags oder den Markeninhaber nehmen
    b = (r.get('brands') or '').split(',')[0].strip()
    if not b:
        tag = (r.get('brands_tags') or '').split(',')[0].strip()
        tag = tag.split(':', 1)[-1] if ':' in tag else tag
        b = ' '.join(w[:1].upper() + w[1:] for w in tag.replace('-', ' ').split())
    if not b:
        b = (r.get('brand_owner') or '').split(',')[0].strip()
    return clean(b, 40)


def main():
    req = urllib.request.Request(SRC, headers={'User-Agent': 'Skincare-Logbuch/1 (github.com/lauritsw/gesichts-logbuch)'})
    rows, seen = [], set()
    with urllib.request.urlopen(req, timeout=600) as res:
        raw = gzip.GzipFile(fileobj=res) if SRC.endswith('.gz') else res
        text = io.TextIOWrapper(raw, encoding='utf-8', errors='replace', newline='')
        reader = csv.DictReader(text, delimiter='\t', quoting=csv.QUOTE_NONE)
        fields = reader.fieldnames or []
        print('Spalten mit Marke/Name/Bild:', [f for f in fields if 'brand' in f or 'name' in f or 'image' in f])
        no_ing = 0
        shown = 0
        for r in reader:
            code = (r.get('code') or '').strip()
            if not code or code in seen:
                continue
            name = clean(r.get('product_name') or r.get('generic_name'))
            brand = marke(r)
            if shown < 3 and (r.get('product_name') or '').strip():
                print('Beispiel:', {k: r.get(k) for k in ('code', 'product_name', 'brands', 'brands_tags', 'brand_owner', 'image_small_url', 'image_url') if k in r})
                shown += 1
            if not name and not brand:
                continue
            seen.add(code)
            if not (r.get('ingredients_text') or '').strip():
                no_ing += 1
                continue
            img = (r.get('image_small_url') or r.get('image_url') or '').strip()
            img = img[len(IMG_PREFIX):] if img.startswith(IMG_PREFIX) else ''
            img = img.replace('.400.jpg', '.200.jpg').replace('.full.jpg', '.200.jpg')
            rows.append([code, name, brand, 1, img])
    if len(rows) < 500 and not os.environ.get('OBF_TEST'):
        raise SystemExit(f'Nur {len(rows)} Produkte – Export vermutlich kaputt, Liste bleibt unverändert')
    with_brand = sum(1 for r in rows if r[2])
    with_img = sum(1 for r in rows if r[4])
    print(f'Ohne Inhaltsstoffe weggelassen: {no_ing}; behalten: {len(rows)}, davon mit Marke {with_brand}, mit Foto {with_img}')
    rows.sort(key=lambda r: (r[2].lower(), r[1].lower()))
    out = {
        'v': 2, 'at': time.strftime('%Y-%m-%d'), 'n': len(rows),
        'quelle': 'Open Beauty Facts – https://world.openbeautyfacts.org',
        'lizenz': 'Open Database License (ODbL) 1.0 – https://opendatacommons.org/licenses/odbl/1-0/',
        'felder': ['code', 'name', 'marke', 'inhaltsstoffe', 'foto'],
        'foto_basis': IMG_PREFIX,
        'foto_lizenz': 'Fotos: Open Beauty Facts, CC BY-SA 3.0 – https://creativecommons.org/licenses/by-sa/3.0/',
        'p': rows,
    }
    os.makedirs(os.path.dirname(os.path.abspath(OUT)), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    print(f'{len(rows)} Produkte, {os.path.getsize(OUT) / 1e6:.1f} MB → {OUT}')


if __name__ == '__main__':
    main()
