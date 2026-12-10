// Bei jedem Update zusammen mit VERSION in sw.js erhöhen.
export const APP_VERSION = '3.9.0';

// Neuerungen je Version – nach einem Update einmal angezeigt (neueste zuerst eintragen).
// Sachlich und knapp formulieren, ohne persönliche Anrede.
export const CHANGES = [
  {
    v: '3.9.0',
    items: [
      'Neue Auswertung „Was mit neuen Pickeln zusammenhängt“: alle Einträge gemeinsam – jedes Produkt, Reinigung mit Waschgel oder nur Wasser, Rasur, Sport, Zucker –, getrennt nach Tag und Nacht sowie 1–1½ Tage später. Fehlende Fotoserien und Einträge werden berücksichtigt, ein allgemeiner Trend wird herausgerechnet.',
      'Pflege: Option „Nur mit Wasser gewaschen“ (in den Einstellungen abschaltbar).',
      'Pflege: Produkte als Liste untereinander, ausgewählte oben in der Reihenfolge der Anwendung.',
      'Neue Produktart „Toner“.',
      'Einstellungen aufgeräumt; Test- und Technikfunktionen im Entwicklermenü.',
      'Updates werden beim Start sofort geladen; die App ist währenddessen kurz gesperrt.',
      'Gesichtskarte wird in kleinen Schritten berechnet – die App bleibt dabei bedienbar.',
      'Texte neutral formuliert; das Protokoll vermerkt das Beenden der Aufnahme ohne vollständige Serie.',
    ],
  },
  {
    v: '3.7.1',
    items: [
      'Kein Hinweisbalken für Updates mehr.',
      'Keine Backup-Erinnerung mehr; Backup weiterhin in den Einstellungen.',
      'Fenster „Neuerungen“ mit nur einem Schließen-Knopf.',
    ],
  },
  {
    v: '3.7.0',
    items: [
      'Fotos werden mit der Gesichtserkennung des Live-Bilds ausgewertet; keine zweite Instanz mehr während der Aufnahme.',
      'Kartenberechnung und Pickelsuche pausieren während der Aufnahme.',
      'Karten-Editor: Verschieben nach dem Antippen einer Markierung zoomt nicht mehr.',
      'Karten-Editor: Kreise bleiben beim Zoomen um die markierte Stelle, Linie bleibt dünn.',
      'Protokoll: längere Nicht-Reaktion und hängengebliebene Sitzungen werden vermerkt.',
    ],
  },
  {
    v: '3.6.2',
    items: ['Nach dem Foto in voller Auflösung wird das Zurückschalten der Kamera abgewartet.'],
  },
  {
    v: '3.6.1',
    items: [
      'Protokoll: jeder Schritt eines Fotos, Dauer je Foto sowie Zoom, Kamera und Bildrate beim Start.',
      'Speichern eines Fotos bricht nach 25 s mit Meldung ab.',
      'Gemeinsame Produktliste erweitert.',
    ],
  },
  {
    v: '3.6.0',
    items: [
      'Automatische Updates mit Übersicht der Neuerungen.',
      'Gemeinsame Produktliste: Scan und Namenssuche finden auch selbst eingetragene Produkte.',
      'Produkte für die gemeinsame Liste kopieren – im Produkt und in den Einstellungen.',
      'Mehr Wirkstoffe erkannt (u. a. Adapalen-Ester, Ectoin, Centella-Stoffe, Bisabolol, Vitamin E, Peptide, Hyaluron-Formen, chemische UV-Filter).',
      'Inhaltsstoffe per iPhone-Texterkennung („Text scannen“) einlesen.',
      'Angefangene Produkte bleiben nach einem Neustart der App erhalten.',
    ],
  },
];
