// Läuft im Hintergrund (Web Worker), damit die App beim Erkennen nicht hängt.
// ONNX Runtime Web nur mit WebAssembly; ohne „cross-origin isolation“ (GitHub Pages)
// läuft es mit einem Faden.

import * as ort from '../vendor/ort/ort.wasm.min.mjs';

ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
ort.env.wasm.numThreads = 1;

let session = null;

self.onmessage = async (e) => {
  const { id, type } = e.data;
  try {
    if (type === 'load') {
      session = await ort.InferenceSession.create(e.data.bytes, {
        executionProviders: ['wasm'], graphOptimizationLevel: 'all',
      });
      self.postMessage({ id, ok: true, inputs: session.inputNames, outputs: session.outputNames });
    } else if (type === 'run') {
      if (!session) throw new Error('Modell nicht geladen');
      const t0 = performance.now();
      const input = new ort.Tensor('float32', e.data.data, e.data.dims);
      const res = await session.run({ [session.inputNames[0]]: input });
      const out = res[session.outputNames[0]];
      const data = out.data.slice();
      self.postMessage({ id, ok: true, data, dims: out.dims, ms: performance.now() - t0 }, [data.buffer]);
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
};
