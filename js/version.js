// Bei jedem Update zusammen mit VERSION in sw.js erhöhen.
export const APP_VERSION = '3.7.1';

// Neuerungen je Version – nach einem Update einmal angezeigt (neueste zuerst eintragen)
export const CHANGES = [
  {
    v: '3.7.1',
    items: [
      'Kein „Update bereit“-Balken mehr: Updates werden übernommen, sobald gerade nichts offen ist.',
      'Keine Backup-Erinnerung mehr. Backups machst du, wann du willst, unten in den Einstellungen.',
      'Dieses Fenster hat nur noch einen Knopf zum Schließen.',
    ],
  },
  {
    v: '3.7.0',
    items: [
      'Fotos: Die App wertet die Fotos jetzt mit derselben Gesichtserkennung aus wie das Live-Bild, statt eine zweite zu starten. Genau an dieser Stelle ist sie mehrmals mit schwarzem Bild eingefroren.',
      'Karten und Pickelsuche im Hintergrund pausieren, solange die Aufnahme offen ist.',
      'Karten-Editor: Nach dem Antippen einer Markierung (z. B. „ist jetzt ein Pickelmal“) zoomte die Karte beim Verschieben – behoben.',
      'Karten-Editor: Die Kreise bleiben beim Zoomen um die Stelle herum (wachsen mit der Karte mit), die Linie bleibt dünn.',
      'Protokoll: Die App vermerkt, wenn sie eine Weile nicht reagiert hat oder zuletzt hängen geblieben ist – und bei welchem Teilschritt eines Fotos.',
    ],
  },
  {
    v: '3.6.2',
    items: [
      'Fotos: Nach dem Bild in voller Auflösung wartet die App jetzt, bis die Kamera wieder auf Vorschau zurückgeschaltet hat, bevor sie das Gesicht sucht. Beides gleichzeitig hat wahrscheinlich das Einfrieren mit schwarzem Bild ausgelöst.',
    ],
  },
  {
    v: '3.6.1',
    items: [
      'Fotos: Die App vermerkt jeden Schritt eines Fotos. Bleibt sie hängen, steht beim nächsten Öffnen im Protokoll, bei welchem Schritt. Speichern bricht nach 25 s mit Meldung ab, statt zu hängen.',
      'Das Protokoll zeigt beim Kamerastart jetzt auch Zoom und Kamera, und bei jedem Foto die Dauer.',
      'Gemeinsame Produktliste: jetzt 7 Produkte, darunter deine – mit korrigierten Lesefehlern.',
    ],
  },
  {
    v: '3.6.0',
    items: [
      'Updates kommen jetzt von selbst: Die App lädt neue Versionen im Hintergrund und startet neu, sobald nichts offen ist. Danach siehst du hier, was neu ist.',
      'Gemeinsame Produktliste: Beim Scannen und in der Namenssuche findet die App auch Produkte aus unserer eigenen Liste – zum Start Zero Feel SPF 50, Theramid Ceramide Treatment und Adapazit.',
      '„Für gemeinsame Liste kopieren“ im Produkt, und unten in den Einstellungen alle eigenen Produkte auf einmal – einfach in den Chat schicken.',
      'Mehr Wirkstoffe erkannt, u. a. Adapalen-Ester (Adapinoid), Ectoin, Centella-Stoffe, Bisabolol, Vitamin E, Peptide, Hyaluron-Formen und chemische UV-Filter. Deine Produkte wurden neu eingeordnet.',
      'Inhaltsstoffe mit der Texterkennung vom iPhone („Text scannen“) einlesen – mit Anleitung im Produkt.',
      'Angefangene Produkte bleiben erhalten, auch wenn iOS die App im Hintergrund neu lädt (z. B. beim Wechsel in die Kamera-App). Die App gibt im Hintergrund außerdem Speicher frei, damit iOS sie seltener beendet.',
    ],
  },
];
