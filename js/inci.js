// Inhaltsstofflisten aufbereiten: in einzelne Stoffe trennen, Schreibweise
// vereinheitlichen (INCI-Namen) und bekannte Wirkstoffe sowie häufige
// Auslöser von Kontaktallergien (Duftstoffe, bestimmte Konservierer) markieren.

// Erhöhen, wenn sich die Erkennung ändert → gespeicherte Produkte werden neu eingeordnet
export const INCI_VERSION = 5; // 3.9.1: Säuren in kleiner Menge (minor); 3.9.12: auch Azelainsäure; 3.12.1: Zinkoxid nach Produktart, Glycerin u. a.

export const TAG_LABELS = {
  wirkstoff: 'Wirkstoff',
  duftstoff: 'Duftstoff',
  konservierer: 'Konservierer',
};

// Vergleichsschlüssel: klein, ohne Akzente/Umlaute-Varianten, nur Buchstaben und Ziffern
export function keyOf(s) {
  return String(s)
    .toLowerCase()
    .replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

// Kanonischer Name → Synonyme (deutsch, englisch, Handelsnamen)
const CANON = {
  'Aqua': ['water', 'eau', 'wasser', 'aquawater', 'wateraqua', 'aquaeau', 'aquawatereau', 'purifiedwater'],
  'Parfum': ['fragrance', 'perfume', 'duftstoff', 'duftstoffe', 'parfumfragrance', 'fragranceparfum', 'parfüm'],
  'Azelaic Acid': ['azelainsaure', 'azelainsaeure'],
  'Niacinamide': ['niacinamid', 'nicotinamide', 'nicotinamid', 'vitaminb3'],
  'Salicylic Acid': ['salicylsaure', 'salicylsaeure', 'salizylsaure'],
  'Benzoyl Peroxide': ['benzoylperoxid'],
  'Adapalene': ['adapalen'],
  'Oleyl Adapalenate': ['adapinoid'],
  'Retinol': [],
  'Retinal': ['retinaldehyde', 'retinaldehyd'],
  'Retinyl Palmitate': ['retinylpalmitat'],
  'Hydroxypinacolone Retinoate': [],
  'Tretinoin': [],
  'Glycolic Acid': ['glykolsaure', 'glycolsaure', 'glykolsaeure'],
  'Lactic Acid': ['milchsaure', 'milchsaeure'],
  'Mandelic Acid': ['mandelsaure', 'mandelsaeure'],
  'Gluconolactone': ['gluconolacton'],
  'Lactobionic Acid': ['lactobionsaure'],
  'Ascorbic Acid': ['ascorbinsaure', 'ascorbinsaeure', 'vitaminc'],
  'Sodium Ascorbyl Phosphate': [],
  'Magnesium Ascorbyl Phosphate': [],
  'Ascorbyl Glucoside': [],
  '3-O-Ethyl Ascorbic Acid': ['ethylascorbicacid', '3oethylascorbicacid'],
  'Ascorbyl Tetraisopalmitate': ['tetrahexyldecylascorbate'],
  'Tranexamic Acid': ['tranexamsaure', 'tranexamsaeure'],
  'Alpha-Arbutin': [],
  'Arbutin': [],
  'Kojic Acid': ['kojisaure'],
  'Zinc PCA': [],
  'Sulfur': ['schwefel'],
  'Bakuchiol': [],
  'Panthenol': ['dexpanthenol', 'provitaminb5'],
  'Allantoin': [],
  'Centella Asiatica Extract': ['centellaasiaticaleafextract', 'centellaasiatica', 'centellaasiaticaextract', 'centellaasiaticaleafwater', 'cica'],
  'Madecassoside': [],
  'Asiaticoside': [],
  'Madecassic Acid': [],
  'Asiatic Acid': [],
  'Ectoin': ['ectoine'],
  'Bisabolol': ['alphabisabolol', 'levomenol'],
  'Tocopherol': ['vitamine', 'tocopherole'],
  'Tocopheryl Acetate': ['tocopherylacetat', 'vitamineacetat'],
  'Beta-Glucan': ['betaglucan'],
  'Ferulic Acid': ['ferulasaure'],
  'Resveratrol': [],
  'Adenosine': ['adenosin'],
  'Caffeine': ['koffein', 'coffein'],
  'Potassium Azeloyl Diglycinate': ['azeloglycine', 'azeloglicina'],
  'Capryloyl Salicylic Acid': ['lha'],
  'Betaine Salicylate': [],
  'Salix Alba Bark Extract': ['weidenrindenextrakt', 'willowbarkextract'],
  'Hexylresorcinol': [],
  'Isobutylamido Thiazolyl Resorcinol': ['thiamidol'],
  'Acetyl Glucosamine': [],
  'Glycyrrhiza Glabra Root Extract': ['licoriceextract', 'sussholzwurzelextrakt'],
  'Licochalcone A': [],
  'Zinc Gluconate': ['zinkgluconat'],
  'Avena Sativa Kernel Extract': ['oatkernelextract'],
  'Colloidal Oatmeal': ['avenasativakernelflour'],
  // chemische UV-Filter (INCI und Handelsnamen)
  'Diethylamino Hydroxybenzoyl Hexyl Benzoate': ['uvinulaplus', 'dhhb'],
  'Ethylhexyl Triazone': ['uvinult150', 'octyltriazone'],
  'Bis-Ethylhexyloxyphenol Methoxyphenyl Triazine': ['tinosorbs', 'bemotrizinol', 'bisethylhexyloxphenolmethoxyphenyltriazine'],
  'Methylene Bis-Benzotriazolyl Tetramethylbutylphenol': ['tinosorbm', 'bisoctrizole', 'methylenebisbenzotriazolyltetramethylbutylphenolnano'],
  'Phenylbenzimidazole Sulfonic Acid': ['ensulizole'],
  'Disodium Phenyl Dibenzimidazole Tetrasulfonate': ['neoheliopanap', 'bisdisulizoledisodium'],
  'Butyl Methoxydibenzoylmethane': ['avobenzone'],
  'Octocrylene': ['octocrilene'],
  'Homosalate': [],
  'Ethylhexyl Salicylate': ['octisalate', 'octylsalicylate'],
  'Ethylhexyl Methoxycinnamate': ['octinoxate', 'octylmethoxycinnamate'],
  'Isoamyl P-Methoxycinnamate': ['amiloxate'],
  'Drometrizole Trisiloxane': ['mexoryl xl', 'mexorylxl'],
  'Terephthalylidene Dicamphor Sulfonic Acid': ['mexorylsx', 'ecamsule'],
  'Diethylhexyl Butamido Triazone': ['iscotrizinol', 'uvasorbheb'],
  'Phenylene Bis-Diphenyltriazine': ['triasorb'],
  'Tris-Biphenyl Triazine': ['tinosorba2b'],
  'Methoxypropylamino Cyclohexenylidene Ethoxyethylcyanoacetate': ['mexoryl400'],
  'Benzophenone-3': ['oxybenzone'],
  'Benzophenone-4': ['sulisobenzone'],
  '4-Methylbenzylidene Camphor': ['enzacamene'],
  'Polysilicone-15': [],
  'Ethylhexyl Dimethyl PABA': ['padimateo'],
  'Sodium Hyaluronate': ['natriumhyaluronat'],
  'Hyaluronic Acid': ['hyaluronsaure', 'hyaluronsaeure'],
  'Urea': ['harnstoff'],
  'Melaleuca Alternifolia Leaf Oil': ['teatreeoil', 'teebaumol', 'melaleucaalternifoliateatreeleafoil'],
  'Zinc Oxide': ['zinkoxid', 'zincoxidenano', 'zincoxide', 'ci77947'],
  'Glycerin': ['glycerol', 'glycerine', 'glyzerin', 'glycerinum'],
  'Sodium PCA': ['natriumpca'],
  'Squalane': ['squalan'],
  'Cholesterol': ['cholesterin'],
  'Phytosphingosine': ['phytosphingosin'],
  'Aloe Barbadensis Leaf Extract': ['aloebarbadensisleafjuice', 'aloebarbadensisleafjuicepowder', 'aloebarbadensis', 'aloevera', 'aloeverajuice', 'aloebarbadensisgel', 'aloebarbadensisleafwater'],
  'Glycyrrhetinic Acid': ['18betaglycyrrhetinicacid', 'glycyrrhetinsaure', 'enoxolone'],
  'Dipotassium Glycyrrhizate': ['dikaliumglycyrrhizinat'],
  'Titanium Dioxide': ['titandioxid'],
  'Limonene': ['dlimonene'],
};

// Wirkstoffe mit Gruppe (für spätere Auswertungen)
const ACTIVES = {
  'Azelaic Acid': 'Azelainsäure',
  'Niacinamide': 'Niacinamid',
  'Salicylic Acid': 'Säure (BHA)',
  'Benzoyl Peroxide': 'Benzoylperoxid',
  'Adapalene': 'Retinoid',
  'Oleyl Adapalenate': 'Retinoid',
  'Retinol': 'Retinoid',
  'Retinal': 'Retinoid',
  'Retinyl Palmitate': 'Retinoid',
  'Hydroxypinacolone Retinoate': 'Retinoid',
  'Tretinoin': 'Retinoid',
  'Glycolic Acid': 'Fruchtsäure (AHA)',
  'Lactic Acid': 'Fruchtsäure (AHA)',
  'Mandelic Acid': 'Fruchtsäure (AHA)',
  'Gluconolactone': 'PHA',
  'Lactobionic Acid': 'PHA',
  'Ascorbic Acid': 'Vitamin C',
  'Sodium Ascorbyl Phosphate': 'Vitamin C',
  'Magnesium Ascorbyl Phosphate': 'Vitamin C',
  'Ascorbyl Glucoside': 'Vitamin C',
  '3-O-Ethyl Ascorbic Acid': 'Vitamin C',
  'Ascorbyl Tetraisopalmitate': 'Vitamin C',
  'Tranexamic Acid': 'Tranexamsäure',
  'Alpha-Arbutin': 'Aufheller',
  'Arbutin': 'Aufheller',
  'Kojic Acid': 'Aufheller',
  'Zinc PCA': 'Zink',
  'Sulfur': 'Schwefel',
  'Bakuchiol': 'Bakuchiol',
  'Panthenol': 'Panthenol',
  'Allantoin': 'Allantoin',
  'Centella Asiatica Extract': 'Centella',
  'Madecassoside': 'Centella',
  'Asiaticoside': 'Centella',
  'Madecassic Acid': 'Centella',
  'Asiatic Acid': 'Centella',
  'Ectoin': 'Ectoin',
  'Bisabolol': 'Bisabolol',
  'Tocopherol': 'Vitamin E',
  'Tocopheryl Acetate': 'Vitamin E',
  'Beta-Glucan': 'Beta-Glucan',
  'Ferulic Acid': 'Antioxidans',
  'Resveratrol': 'Antioxidans',
  'Adenosine': 'Adenosin',
  'Caffeine': 'Koffein',
  'Potassium Azeloyl Diglycinate': 'Azelainsäure-Abkömmling',
  'Capryloyl Salicylic Acid': 'Säure (BHA)',
  'Betaine Salicylate': 'Säure (BHA)',
  'Salix Alba Bark Extract': 'Weidenrinde (BHA-ähnlich)',
  'Hexylresorcinol': 'Aufheller',
  'Isobutylamido Thiazolyl Resorcinol': 'Aufheller',
  'Acetyl Glucosamine': 'Aufheller',
  'Glycyrrhiza Glabra Root Extract': 'Süßholz',
  'Licochalcone A': 'Süßholz',
  'Zinc Gluconate': 'Zink',
  'Avena Sativa Kernel Extract': 'Hafer',
  'Colloidal Oatmeal': 'Hafer',
  'Sodium Hyaluronate': 'Hyaluron',
  'Hyaluronic Acid': 'Hyaluron',
  'Urea': 'Urea',
  'Melaleuca Alternifolia Leaf Oil': 'Teebaumöl',
  // 3.12.1: Zinkoxid ist nur in Sonnenschutz ein UV-Filter, sonst (z. B. Zinksalbe) Zink – siehe uvContext
  'Zinc Oxide': 'Zink',
  'Titanium Dioxide': 'UV-Filter (mineralisch)',
  'Glycerin': 'Feuchthaltemittel',
  'Sodium PCA': 'Feuchthaltemittel',
  'Squalane': 'Hautlipid',
  'Cholesterol': 'Hautlipid',
  'Phytosphingosine': 'Hautlipid',
  'Aloe Barbadensis Leaf Extract': 'Aloe',
  'Glycyrrhetinic Acid': 'Süßholz',
  'Dipotassium Glycyrrhizate': 'Süßholz',
};
for (const n of ['Diethylamino Hydroxybenzoyl Hexyl Benzoate', 'Ethylhexyl Triazone', 'Bis-Ethylhexyloxyphenol Methoxyphenyl Triazine',
  'Methylene Bis-Benzotriazolyl Tetramethylbutylphenol', 'Phenylbenzimidazole Sulfonic Acid', 'Disodium Phenyl Dibenzimidazole Tetrasulfonate',
  'Butyl Methoxydibenzoylmethane', 'Octocrylene', 'Homosalate', 'Ethylhexyl Salicylate', 'Ethylhexyl Methoxycinnamate', 'Isoamyl P-Methoxycinnamate',
  'Drometrizole Trisiloxane', 'Terephthalylidene Dicamphor Sulfonic Acid', 'Diethylhexyl Butamido Triazone', 'Phenylene Bis-Diphenyltriazine',
  'Tris-Biphenyl Triazine', 'Methoxypropylamino Cyclohexenylidene Ethoxyethylcyanoacetate', 'Benzophenone-3', 'Benzophenone-4',
  '4-Methylbenzylidene Camphor', 'Polysilicone-15', 'Ethylhexyl Dimethyl PABA']) ACTIVES[n] = 'UV-Filter (chemisch)';

// Die 26 deklarationspflichtigen Duftstoff-Allergene (EU, Anhang III) plus Parfum
const FRAGRANCE = [
  'Parfum', 'Amyl Cinnamal', 'Benzyl Alcohol', 'Cinnamyl Alcohol', 'Citral', 'Eugenol', 'Hydroxycitronellal',
  'Isoeugenol', 'Amylcinnamyl Alcohol', 'Benzyl Salicylate', 'Cinnamal', 'Coumarin', 'Geraniol',
  'Hydroxyisohexyl 3-Cyclohexene Carboxaldehyde', 'Anise Alcohol', 'Benzyl Cinnamate', 'Farnesol',
  'Butylphenyl Methylpropional', 'Linalool', 'Benzyl Benzoate', 'Citronellol', 'Hexyl Cinnamal', 'Limonene',
  'Methyl 2-Octynoate', 'Alpha-Isomethyl Ionone', 'Evernia Prunastri Extract', 'Evernia Furfuracea Extract',
];
const FRAGRANCE_EXTRA_KEYS = ['anisylalcohol'];

// Konservierer, die als Kontaktallergene bekannt sind: Isothiazolinone, Parabene, Formaldehydabspalter
const PRESERVATIVES = [
  'Methylisothiazolinone', 'Methylchloroisothiazolinone', 'Benzisothiazolinone',
  'DMDM Hydantoin', 'Imidazolidinyl Urea', 'Diazolidinyl Urea', 'Quaternium-15',
  '2-Bromo-2-Nitropropane-1,3-Diol', 'Sodium Hydroxymethylglycinate', '5-Bromo-5-Nitro-1,3-Dioxane',
  'Methenamine', 'Formaldehyde', 'Benzyl Alcohol',
];
const PRESERVATIVE_EXTRA_KEYS = ['bronopol', 'bronidox'];

// Nachschlagetabellen aufbauen
const CANON_BY_KEY = new Map();
const TAGS_BY_KEY = new Map();
function addTag(key, tag) {
  if (!TAGS_BY_KEY.has(key)) TAGS_BY_KEY.set(key, new Set());
  TAGS_BY_KEY.get(key).add(tag);
}
for (const [canon, syns] of Object.entries(CANON)) {
  CANON_BY_KEY.set(keyOf(canon), canon);
  for (const s of syns) CANON_BY_KEY.set(keyOf(s), canon);
}
for (const name of Object.keys(ACTIVES)) { CANON_BY_KEY.set(keyOf(name), name); addTag(keyOf(name), 'wirkstoff'); }
for (const name of FRAGRANCE) { CANON_BY_KEY.set(keyOf(name), name); addTag(keyOf(name), 'duftstoff'); }
for (const k of FRAGRANCE_EXTRA_KEYS) { CANON_BY_KEY.set(k, 'Anise Alcohol'); }
for (const name of PRESERVATIVES) { CANON_BY_KEY.set(keyOf(name), name); addTag(keyOf(name), 'konservierer'); }
for (const k of PRESERVATIVE_EXTRA_KEYS) { CANON_BY_KEY.set(k, '2-Bromo-2-Nitropropane-1,3-Diol'); }
CANON_BY_KEY.set('bronidox', '5-Bromo-5-Nitro-1,3-Dioxane');

// Stoffgruppen, die sich am Namen erkennen lassen
function patternGroup(key) {
  if (/^ceramide/.test(key)) return 'Ceramide';
  if (/peptide\d|peptide$|^copper(tri)?peptide/.test(key)) return 'Peptide';
  if (/hyaluron/.test(key)) return 'Hyaluron';
  return null;
}
function tagsForCanon(canon) {
  const key = keyOf(canon);
  const tags = new Set(TAGS_BY_KEY.get(key) || []);
  if (/paraben$/.test(key)) tags.add('konservierer');
  if (patternGroup(key)) tags.add('wirkstoff');
  return [...tags];
}

export function activeGroup(name) {
  if (ACTIVES[name]) return ACTIVES[name];
  return patternGroup(keyOf(name));
}

// Großbuchstaben-Listen (wie auf Verpackungen) in lesbare Schreibweise bringen
function prettify(s) {
  const letters = s.replace(/[^A-Za-zÄÖÜäöü]/g, '');
  if (!letters || letters !== letters.toUpperCase()) return s; // gemischte Schreibweise beibehalten
  let t = s.toLowerCase().replace(/(^|[\s\-\/(,.])([a-zäöü])/g, (m, p, c) => p + c.toUpperCase());
  t = t.replace(/\b(Peg|Ppg|Pca|Bht|Bha|Edta|Ci|Dmdm|Hcl|Pvp|Pvm|Ma|Va|Uv|Spf|Hdi|Ipdi|Sd|Ii|Iii|Iv)\b/g, (m) => m.toUpperCase());
  t = t.replace(/\b(Tea|Mea|Dea|Mipa)(?=-)/g, (m) => m.toUpperCase());
  return t;
}

// Text in einzelne Einträge trennen. Kommas in Klammern und zwischen Ziffern
// (z. B. „1,2-Hexanediol“) trennen nicht.
export function splitIngredients(text) {
  let t = String(text || '').replace(/\r/g, '\n');
  t = t.replace(/-\s*\n\s*/g, '-');      // Zeilenumbruch nach Bindestrich
  t = t.replace(/\s*\n\s*/g, ' ');        // Live Text bricht Zeilen mitten im Namen um
  t = t.replace(/\s+/g, ' ').trim();
  t = t.replace(/^((ingredients?|ingr[eé]dients?|inhaltsstoffe|bestandteile|zutaten|composition|inci|ingredientes|ingredienti)\s*[:\/]?\s*)+/i, '');
  t = t.replace(/\[\s*\+\s*\/?\s*-\s*\]?\s*(:|may contain|peut contenir|kann enthalten)?\s*:?/gi, ', ');
  t = t.replace(/\b(may contain|peut contenir|kann enthalten)\s*:?/gi, ', ');

  const out = [];
  let depth = 0, cur = '';
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === '(' || ch === '[') depth++;
    else if ((ch === ')' || ch === ']') && depth > 0) depth--;
    if (depth === 0 && (ch === ',' || ch === ';' || ch === '•' || ch === '·' || ch === '|')) {
      if (ch === ',' && /\d/.test(t[i - 1] || '') && /\d/.test(t[i + 1] || '')) { cur += ch; continue; }
      out.push(cur); cur = ''; continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out
    .map((s) => s.replace(/[\[\]]/g, '').replace(/^[\s.,:*†°¹²³+\-]+|[\s.,:*†°¹²³]+$/g, '').replace(/\*+/g, '').trim())
    .filter((s) => s.length >= 2 && !/^(and|und|et)$/i.test(s));
}

// Ein Eintrag → { raw, name, key, tags, group, conc }
export function normalizeIngredient(raw) {
  let s = raw;
  let conc = null;
  const m = s.match(/(\d+(?:[.,]\d+)?)\s*%/);
  if (m) {
    conc = m[1].replace('.', ',');
    s = s.replace(/\(?\s*\d+(?:[.,]\d+)?\s*%\s*\)?/, '').trim();
  }
  s = s.replace(/\s+/g, ' ').trim();
  const candidates = [s];
  const pm = s.match(/^(.*?)\s*\((.*?)\)\s*(.*)$/);
  if (pm) {
    candidates.push(pm[1] + (pm[3] ? ' ' + pm[3] : ''));
    candidates.push(pm[2]);
    candidates.push(pm[1]);
  }
  let canon = null;
  for (const c of candidates) {
    const hit = CANON_BY_KEY.get(keyOf(c));
    if (hit) { canon = hit; break; }
  }
  const name = canon || prettify(s);
  const tags = tagsForCanon(name);
  return { raw, name, key: keyOf(name), tags, group: activeGroup(name), conc };
}

// 3.9.1: Fruchtsäuren (AHA) und Salicylsäure stehen oft nur in kleiner Menge am Ende der Liste – als
// pH-Regler oder Feuchthalter, nicht zum Peelen (z. B. Milchsäure nach den Konservierern). Solche
// Einträge bekommen minor: true und zählen in den Auswertungen nicht als starker Wirkstoff.
// Grundlage: In der EU stehen Inhaltsstoffe absteigend nach Menge, unter 1 % in beliebiger Reihenfolge
// (VO 1223/2009 Art. 19). Alles nach einem Konservierer mit EU-Höchstmenge ≤ 1 % (z. B. Phenoxyethanol)
// ist also höchstens 1 %. Ohne Angabe gilt eine Fruchtsäure außerdem erst unter den ersten 6 Stoffen als
// Peeling-Wirkstoff. Eine eingetragene Konzentration geht immer vor (AHA ab 3 %, Salicylsäure ab 0,5 %).
// 3.9.12: Azelainsäure ebenso – nach einem Konservierer (≤ 1 %) bzw. unter 1 % zählt sie nicht als Reizquelle.
const ONE_PCT_MARKERS = new Set(['phenoxyethanol', 'potassiumsorbate', 'sorbicacid', 'chlorphenesin', 'dehydroaceticacid',
  'sodiumdehydroacetate', 'benzylalcohol', 'methylparaben', 'ethylparaben', 'propylparaben', 'butylparaben',
  'methylisothiazolinone', 'methylchloroisothiazolinone']);
const concNum = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
export function markMinorAcids(list, concentrations = {}) {
  const marker = list.findIndex((i) => ONE_PCT_MARKERS.has(i.key));
  list.forEach((ing, idx) => {
    delete ing.minor;
    const g = ing.group;
    if (g !== 'Fruchtsäure (AHA)' && g !== 'Säure (BHA)' && g !== 'Azelainsäure') return;
    const c = concNum(concentrations[ing.key] ?? ing.conc);
    const afterMarker = marker >= 0 && idx > marker;
    let minor;
    if (c != null) minor = g === 'Säure (BHA)' ? c < 0.5 : g === 'Azelainsäure' ? c < 1 : c < 3;
    else minor = g === 'Fruchtsäure (AHA)' ? afterMarker || idx >= 6 : afterMarker;
    if (minor) ing.minor = true;
  });
  return list;
}

// ctx: { type, name } des Produkts – entscheidet, ob Zinkoxid/Titandioxid UV-Filter sind
export function parseIngredients(text, concentrations = {}, ctx = {}) {
  const seen = new Set();
  const list = [];
  for (const part of splitIngredients(text)) {
    const ing = normalizeIngredient(part);
    if (!ing.key || seen.has(ing.key)) continue;
    seen.add(ing.key);
    list.push(ing);
  }
  uvContext(list, ctx);
  return markMinorAcids(list, concentrations);
}

// 3.12.1: Zinkoxid und Titandioxid sind nur in Sonnenschutz UV-Filter. In einer Zinksalbe oder Creme ist
// Zinkoxid der Wirkstoff (Zink), Titandioxid meist nur weißes Farbpigment (kein Wirkstoff).
// Sonnenschutz = Produktart „Sonnenschutz“, chemischer UV-Filter in der Liste oder LSF/SPF im Namen.
const SUN_NAME = /(^|[^a-z])(spf|lsf|uv|sun|sonne|sonnen\w*|sunscreen)([^a-z]|$)/i;
function uvContext(list, ctx = {}) {
  const sun = ctx.type !== 'Zinksalbe' && (ctx.type === 'Sonnenschutz'
    || list.some((i) => i.group === 'UV-Filter (chemisch)') || SUN_NAME.test(String(ctx.name || '')));
  for (const ing of list) {
    if (ing.name === 'Zinc Oxide') ing.group = sun ? 'UV-Filter (mineralisch)' : 'Zink';
    else if (ing.name === 'Titanium Dioxide') {
      if (sun) { ing.group = 'UV-Filter (mineralisch)'; if (!ing.tags.includes('wirkstoff')) ing.tags.push('wirkstoff'); }
      else { ing.group = null; ing.tags = ing.tags.filter((t) => t !== 'wirkstoff'); }
    }
  }
}
