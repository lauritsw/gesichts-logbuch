// Bei jedem Update zusammen mit VERSION in sw.js erhöhen.
export const APP_VERSION = '3.9.8';

// Neuerungen je Version – nach einem Update einmal angezeigt (neueste zuerst eintragen).
// Sachlich und knapp formulieren, ohne persönliche Anrede.
export const CHANGES = [
  {
    v: '3.9.8',
    items: [
      'Die von 3.9.6 wieder eingeblendeten Pickelmale werden vollständig wieder ausgeblendet. Das geschieht, sobald alle Karten neu berechnet sind (die App misst die Male dort nach).',
      'Pickelmale behalten ihre Farbe, solange die Karten neu berechnet werden.',
    ],
  },
  {
    v: '3.9.7',
    items: [
      'Gesichtskarte wird wieder wie vor 3.9.6 zusammengesetzt (3.9.6 nahm teils das falsche Foto – z. B. Stücke der Augenbraue an der Schläfe). Alle Karten werden im Hintergrund neu berechnet.',
      'Obere Stirn: kleineres Stück und nicht mehr gestreckt; wo kein Foto die Stelle zeigt, weiß statt schwarz.',
      'Die von 3.9.6 wieder eingeblendeten Pickelmale sind wieder ausgeblendet. Ab jetzt blendet die App aber keine Male mehr selbst aus – nur über „Mal ist verschwunden“.',
    ],
  },
  {
    v: '3.9.6',
    items: [
      'Pickelmale bleiben auf der Karte, bis „Mal ist verschwunden“ gewählt wird. Vorher hat die App Male ausgeblendet, wenn ihre Messung keinen Farbunterschied mehr fand – auch wenn sie noch zu sehen waren. So ausgeblendete Male sind wieder da.',
      'Gesichtskarte reicht weiter die Stirn hinauf.',
      'Gesichtskarte schärfer: Für jede Stelle wird das Foto mit den meisten Einzelheiten genommen (Seitenfotos sind oft unschärfer), und die Fotos werden genauer umgerechnet. Alle Karten werden dafür im Hintergrund neu berechnet.',
      'Einflüsse: Benutzte Produkte, die noch nicht ausgewertet werden können, stehen jetzt unter „Noch nicht auswertbar“ – vorher fehlten sie dort teilweise.',
      'Reizung: kürzer, ohne Produktlisten.',
    ],
  },
  {
    v: '3.9.5',
    items: [
      'Selbst markiertes Pickelmal antippen → „Doch noch ein Pickel“: Es wird wieder zum aktiven Pickel. Wurde an derselben Stelle in den letzten 30 Tagen ein Pickel als abgeheilt markiert, fragt die App, ob es derselbe ist.',
    ],
  },
  {
    v: '3.9.4',
    items: [
      'Antippen einer Markierung auf der Karte ändert nichts mehr von selbst – vorher konnte der Fingertipp im neuen Fenster z. B. „Pickelmal braun“, „Mal ist verschwunden“ oder einen Vorschlag auswählen.',
      'Messwerte bei der Aufnahme sind standardmäßig aus (einschalten im Entwicklermenü).',
      'Pickel an der Stelle eines in den letzten 30 Tagen abgeheilten: Abfrage „Derselbe – doch nicht abgeheilt“ oder „Neuer Pickel“. Derselbe wird wieder aktiv und zählt nicht als neuer Pickel.',
    ],
  },
  {
    v: '3.9.3',
    items: [
      'Gesichtskarte beim Zoomen schärfer: Sie wird jetzt aus der vollen Auflösung gezeichnet statt aus einem Bild in Bildschirmgröße hochgerechnet.',
      'Beim Ausrichten der Karte geht weniger Schärfe verloren (genauere Umrechnung). Gilt für neue Karten; ältere werden über „Gesichtskarten neu berechnen“ im Entwicklermenü ebenfalls schärfer.',
      'Keine Quellenangaben mehr in der App.',
    ],
  },
  {
    v: '3.9.2',
    items: [
      'Auswertung in vier Bereiche gegliedert: Pickel, Einflüsse, Rötung, Reizung – kürzere Texte, Einzelheiten zum Aufklappen, ohne Quellenangaben.',
      '„Davor“ statt „Kurz vorher“ mit Zeitangabe: Beim Morgenfoto zählen nur Vorabend und Vortag, denn Waschen, Rasur und Morgenpflege kommen erst nach dem Foto.',
    ],
  },
  {
    v: '3.9.1',
    items: [
      'Gesichtskarte: keine roten Rechtecke mehr. Gerötete Flächen zählen nur, wenn eine Stelle deutlich röter ist als der Rest des Gesichts; ist das ganze Gesicht gleichmäßig röter (meist Lampenlicht), wird das herausgerechnet und genannt.',
      'Pickelsuche zusätzlich in 4 Ausschnitten des Fotos – findet kleinere Pickel (abschaltbar unter Automatische Erkennung).',
      'Gesichtserkennung der Aufnahme rechnet auf dem iPhone auf dem Prozessor statt auf der Grafik; dauert das Laden ungewöhnlich lange, erscheint ein Hinweis (Auslösen geht trotzdem).',
      'Auswertung: Sport und Zucker zählen für den Tag (Morgenfoto bis Abendfoto) statt für die Nacht.',
      'Auswertung: Fotoserien mit offenen Vorschlägen zählen erst nach dem Prüfen; die beim Start eingetragenen Pickel gelten als Ausgangsstand, nicht als neu.',
      'Mehr neue Pickel als üblich: je Fotoserie statt je Tag; Rasur und Morgenpflege zählen für das Abendfoto desselben Tages.',
      'Rötung: Rasur zählt erst ab dem Abendfoto; Änderungen ohne deutlichen Unterschied werden so benannt; der Unsicherheitsbereich berücksichtigt, dass aufeinanderfolgende Tage sich ähneln.',
      'Morgenkarte zeigt keine Pickel mehr, die erst am Abend desselben Tages markiert wurden.',
      'Milch- und Salicylsäure in kleiner Menge (z. B. am Ende der Liste) gelten nicht mehr als Peeling-Wirkstoff.',
      'Updates laden weniger Daten (Gesichtserkennung wird behalten).',
    ],
  },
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
