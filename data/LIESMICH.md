# Daten

`obf-index.json` – Namensliste der Produkte aus **Open Beauty Facts** (Barcode, Name, Marke, ob eine
Inhaltsstoffliste vorhanden ist) für die Produktsuche der App. Wird wöchentlich von der GitHub Action
„Produktliste aktualisieren“ aus dem öffentlichen CSV-Export erzeugt.

Enthält Daten von Open Beauty Facts (https://world.openbeautyfacts.org), verfügbar unter der
Open Database License (ODbL 1.0, https://opendatacommons.org/licenses/odbl/1-0/). Einzelne Inhalte
stehen unter der Database Contents License. Diese abgeleitete Liste steht ebenfalls unter der ODbL.

`produkte.json` – **gemeinsame Produktliste** (selbst eingetragene Produkte mit Barcode und
Inhaltsstoffen, 3.6). Die App sucht beim Scannen zuerst hier und zeigt die Einträge auch in der
Namenssuche. Neue Einträge entstehen über „Für gemeinsame Liste kopieren“ in der App.
Felder: `name`, `marke`, `barcode`, `art` (Reinigung, Toner, Serum, Creme, Sonnenschutz, Sonstiges),
`inhaltsstoffe`, optional `groesse`, `konzentrationen` (Stoffname → Prozent), `quelle`.
