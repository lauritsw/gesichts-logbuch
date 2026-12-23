// Barcode-Scan mit ZBar (WebAssembly) über die Rückkamera
// und Nachschlagen bei Open Beauty Facts. Nach außen geht nur die Barcode-Nummer.

import { scanImageData } from '../vendor/zbar/zbar.js';

// Prüfziffer für EAN-13, EAN-8, UPC-A
export function validGtin(code) {
  if (!/^\d+$/.test(code) || ![8, 12, 13, 14].includes(code.length)) return false;
  const digits = code.split('').map(Number);
  const check = digits.pop();
  let sum = 0;
  digits.reverse().forEach((d, i) => { sum += d * (i % 2 === 0 ? 3 : 1); });
  return (10 - (sum % 10)) % 10 === check;
}

export async function startScanner(video, onCode, onError) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    });
  } catch (e) {
    onError?.(e);
    return { stop() {} };
  }
  video.srcObject = stream;
  video.setAttribute('playsinline', '');
  video.muted = true;
  try { await video.play(); } catch {}

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let stopped = false;

  async function tick() {
    if (stopped) return;
    const vw = video.videoWidth, vh = video.videoHeight;
    if (vw && vh) {
      // Mittleren Streifen scannen (dort liegt der Rahmen), verkleinert für Tempo
      const cropW = Math.round(vw * 0.9), cropH = Math.round(Math.min(vh * 0.45, cropW * 0.6));
      const sx = Math.round((vw - cropW) / 2), sy = Math.round(vh * 0.42 - cropH / 2);
      const scale = Math.min(1, 1100 / cropW);
      canvas.width = Math.round(cropW * scale);
      canvas.height = Math.round(cropH * scale);
      ctx.drawImage(video, sx, Math.max(0, sy), cropW, cropH, 0, 0, canvas.width, canvas.height);
      try {
        const symbols = await scanImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
        for (const s of symbols) {
          const code = s.decode().trim();
          if (validGtin(code)) {
            stop();
            onCode(code, s.typeName);
            return;
          }
        }
      } catch (e) {
        console.warn('Scan-Fehler', e);
      }
    }
    setTimeout(tick, 90);
  }

  function stop() {
    stopped = true;
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  }

  tick();
  return { stop };
}

const OBF_FIELDS = [
  'code', 'product_name', 'product_name_de', 'generic_name', 'brands',
  'ingredients_text', 'ingredients_text_de', 'ingredients_text_en', 'ingredients_text_fr', 'categories_tags',
].join(',');

function guessType(tags = []) {
  const t = tags.join(' ');
  if (/patch|pflaster|hydrocolloid/.test(t)) return 'Pickel-Patch';
  if (/zinksalbe|zinkpaste|zinc-ointment|zinc-paste/.test(t)) return 'Zinksalbe';
  if (/sun|solaire|spf/.test(t)) return 'Sonnenschutz';
  if (/cleans|wash|demaquill|nettoy|reinig/.test(t)) return 'Reinigung';
  if (/toner|tonique|tonic|gesichtswasser|lotion-tonique|essence/.test(t)) return 'Toner';
  if (/serum/.test(t)) return 'Serum';
  if (/cream|creme|moistur|lotion|hydrat/.test(t)) return 'Creme';
  return '';
}

// Ergebnis: { found: true, name, brand, ingredientsText, type } | { found: false } ; wirft bei Netzwerkfehler
export async function lookupOpenBeautyFacts(code) {
  const url = `https://world.openbeautyfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=${OBF_FIELDS}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (res.status === 404) return { found: false };
  if (!res.ok) throw new Error(`Open Beauty Facts antwortet mit ${res.status}`);
  const data = await res.json();
  if (data.status !== 1 || !data.product) return { found: false };
  const p = data.product;
  return {
    found: true,
    name: p.product_name_de || p.product_name || p.generic_name || '',
    brand: (p.brands || '').split(',')[0].trim(),
    ingredientsText: p.ingredients_text || p.ingredients_text_de || p.ingredients_text_en || p.ingredients_text_fr || '',
    type: guessType(p.categories_tags),
  };
}

// Suche über Name/Marke (Volltextsuche gibt es nur in der alten Schnittstelle search.pl).
// Open Beauty Facts erlaubt höchstens 10 Suchen pro Minute – darum nur auf Knopfdruck.
// Ergebnis: [{ code, name, brand, ingredientsText, type, image }]
export async function searchOpenBeautyFacts(term) {
  const fields = 'code,product_name,product_name_de,generic_name,brands,ingredients_text,ingredients_text_de,ingredients_text_en,ingredients_text_fr,categories_tags,image_front_small_url';
  const url = `https://world.openbeautyfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(term)}&search_simple=1&action=process&json=1&page_size=20&fields=${fields}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Open Beauty Facts antwortet mit ${res.status}`);
  const data = await res.json();
  return (data.products || []).map((p) => ({
    code: p.code || '',
    name: p.product_name_de || p.product_name || p.generic_name || '',
    brand: (p.brands || '').split(',')[0].trim(),
    ingredientsText: p.ingredients_text || p.ingredients_text_de || p.ingredients_text_en || p.ingredients_text_fr || '',
    type: guessType(p.categories_tags),
    image: /^https:\/\/images\.openbeautyfacts\.org\//.test(p.image_front_small_url || '') ? p.image_front_small_url : '',
  })).filter((p) => p.name || p.brand);
}

