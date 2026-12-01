// Voice transcription on the iPad itself, with the Desert Ant Voz SDK. Used when the hub has no
// desertant CLI (or `riffpad config voice browser`). The SDK and ONNX Runtime Web are served by
// the hub; the model (about 350 MB) comes from Hugging Face once and stays in the browser cache.
// Voz by Desert Ant Labs, under its source-available license.
import { configureDesertAnt } from './desertant.js';
let loading = null;
const listeners = new Set();
export const onVozProgress = (fn) => listeners.add(fn);
const emit = (x) => listeners.forEach((fn) => fn(x));

export function loadVoz() {
  loading ||= (async () => {
    const { Voz, DesertAnt } = await import('/vendor/voz/voz.js');
    configureDesertAnt(DesertAnt);
    emit({ stage: 'model', progress: 0 });
    const voz = await Voz.load({ wasmDir: new URL('/vendor/ort/', location.href).href, onProgress: (f) => emit({ stage: 'model', progress: f }) });
    emit({ stage: 'ready' });
    return voz;
  })();
  loading.catch(() => { loading = null; });
  return loading;
}

// blob: the recorded clip. Returns { text, words: [{ text, start, end }], durationSec, ms }.
export async function transcribeLocal(blob) {
  const voz = await loadVoz(), t0 = performance.now();
  const r = await voz.transcribe(blob);
  return { text: (r.text || '').trim(), words: (r.words || []).map((w) => ({ text: w.text, start: w.start, end: w.end })), durationSec: r.duration ?? r.durationSec ?? r.words?.at(-1)?.end ?? 0, ms: Math.round(performance.now() - t0) };
}
