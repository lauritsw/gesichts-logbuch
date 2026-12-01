# Gesichts-Logbuch („Skincare“) – Version 3

Web-App fürs iPhone: Gesichtsfotos morgens und abends, Pflege, Hautgefühl, Zucker, Sport, Rasur und Produkte mit Inhaltsstoffen. Alles bleibt auf dem iPhone.

Version 2: Gesichtskarte aus allen Winkeln, Belichtungsausgleich, Rötung (Grundton, gereizte Haut, größere Flächen), Pickel antippen, Pickelmale, Hautgefühl-Einordnung, Inhaltsstoff-Verdacht und Auswertung (Tendenz/belastbar). Die automatische Pickelerkennung kommt mit Version 3.

2.1: Fotos in voller Kameraauflösung (Safari liefert ohne Größenangabe nur die kleinste Fotogröße), Zuschnitt aufs Gesicht, Schärfe- und Bewegungsprüfung am fertigen Foto, Bildschirmlicht im Dunkeln, wahlweise Rückkamera, Gesichtskarte 1024 statt 640 Bildpunkte, Foto-Vergrößerung. Neu: Pickel nach Reizung (starke Wirkstoffe, Rasur) – zeigt die Haut Reizzeichen, werden neue Pickel der Reizung zugeordnet statt der übrigen Pflege.

2.2: Fotos aus dem Videobild in voller Sensorgröße 3024×4032 (12 MP). Safari auf dem iPhone liefert echte Fotos nur in 1440×1920, jede größere Fotogröße schlägt fehl. Neuer Karten-Editor: Symbole aus der Leiste auf die Karte ziehen, Lupe beim Ziehen, Markierungen gedrückt halten zum Verschieben, Zoom nur auf der Karte, Erklärung der Pickel-Arten (MSD Manual, AAD), Pickelmale rot/braun selbst markieren.

2.2.1: Markieren nur noch als Pickel, Pickelmal rot oder Pickelmal braun (ohne Pickel-Arten). Kamera nimmt immer das Größte, was das Handy anbietet: Video in Höchstgröße; bietet die Kamera größere echte Fotos an (z. B. 48 MP), wird das zuerst probiert – scheitert es oder stürzt die Seite dabei ab, merkt sich die App das bis zum nächsten iOS-Update und nimmt das Videobild.

3.0: Automatische Erkennung. Nach jeder Fotoserie sucht ein eigenes Startmodell (YOLO26s, trainiert auf öffentlichen Roboflow-Daten, Klassen Pickel und Pickelmal) auf jedem Foto. Funde werden über das Gesichtsnetz auf die Karte übertragen, aus mehreren Winkeln zusammengelegt und als Vorschläge gezeigt; gezählt wird nur, was bestätigt wird. Das Modell rechnet auf dem iPhone (ONNX Runtime Web im Hintergrund), wird beim ersten Mal geladen (ca. 38 MB + 15 MB) und dann gespeichert.

3.1: Inhaltsstoffliste per Foto (Texterkennung Tesseract.js auf dem Gerät, Liste wird automatisch gefunden und eingesetzt, Zeilen an-/abwählbar). Wird ein Barcode nicht gefunden, Suche in Open Beauty Facts über Marke und Namen – auch per Foto von der Vorderseite.

3.2: Produktsuche auf dem Gerät über eine Namensliste aus Open Beauty Facts (Marken, Wortteile, Tippfehler, deutsch/englische Wirkstoffnamen); die Liste baut die GitHub Action „Produktliste aktualisieren“ jede Woche neu (`tools/build_obf_index.py` → `data/obf-index.json`, ODbL). Drei Knöpfe bei Produkte, Rückfragen erscheinen über Foto- und Kartenansicht.

## Ordner

| Pfad | Inhalt |
|---|---|
| `index.html`, `css/`, `js/` | die App |
| `sw.js` | Service Worker (Offline, Update-Hinweis) |
| `manifest.webmanifest`, `icons/` | App-Modus, Name, Icon |
| `vendor/mediapipe/` | Gesichtspunkte (Apache-2.0), Nutzungsstatistik deaktiviert |
| `vendor/zbar/` | Barcode-Scanner (LGPL-2.1) |
| `js/facemesh-data.js` | UV-Koordinaten und Dreiecke des MediaPipe-Standardgesichts (Apache-2.0) |
| `models/` | `face_landmarker.task` (siehe unten) und `pickel-v1.onnx` (Erkennungsmodell, Version 3) |
| `vendor/ort/` | ONNX Runtime Web 1.31.1 (MIT), nur WebAssembly |
| `data/`, `tools/`, `.github/workflows/` | Produktliste aus Open Beauty Facts (ODbL) und wöchentlicher Ablauf, der sie baut |
| `vendor/tesseract/` | Tesseract.js 7.0.0 mit Core und englischen Sprachdaten (Apache-2.0) |

## Gesichtsmodell

`models/face_landmarker.task` von
https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task
herunterladen und in den Ordner `models` legen, bevor alles zu GitHub hochgeladen wird. Fehlt die Datei, lädt die App sie beim ersten Foto einmalig direkt von Google und speichert sie dann auf dem iPhone.

## Updates einspielen

1. Geänderte Dateien zu GitHub hochladen.
2. `VERSION` in `sw.js` und `APP_VERSION` in `js/version.js` gleich erhöhen. Sonst merkt das iPhone das Update nicht.
3. Ändert sich der Aufbau der gespeicherten Daten: `DB_VERSION` in `js/db.js` erhöhen und dort eine Migration ergänzen. Migrationen bauen Daten um, sie löschen nichts.

Repository-Name und GitHub-Name nie ändern, sonst ändert sich die Adresse und die App startet mit leerem Speicher.
