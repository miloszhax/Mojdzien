/* Wycinanie ubrań: EfficientSAM-Ti (Apache 2.0, github.com/yformer/EfficientSAM, wagi int8) w osobnym wątku, żeby aplikacja się nie zacinała.
   Wejście: {id, key, w, h, rgba, box:[x0,y0,x1,y1], pts:[[x,y]…]} w pikselach. Wyjście: {id, mask: Uint8Array w*h (0–255)} albo {id, err}. */
importScripts("ort.wasm.min.js");
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL("./", self.location.href).href;
let ready = null, last = { key: null, emb: null };
const load = async (f) => {
  const r = await fetch(f);
  if (!r.ok) throw new Error(f + " " + r.status);
  return ort.InferenceSession.create(new Uint8Array(await r.arrayBuffer()), { executionProviders: ["wasm"] });
};
const init = () => (ready = ready || Promise.all([load("sam-enc.onnx"), load("sam-dec.onnx")]).catch((e) => { ready = null; throw e; }));
// suma w okienku (2r+1)², do erozji, dylatacji i zmiękczania brzegu
function boxSum(m, w, h, r) {
  const t = new Float32Array(w * h), o = new Float32Array(w * h);
  for (let y = 0; y < h; y++) { let s = 0; for (let x = -r; x < w; x++) { if (x + r < w) s += m[y * w + x + r]; if (x - r - 1 >= 0) s -= m[y * w + x - r - 1]; if (x >= 0) t[y * w + x] = s; } }
  for (let x = 0; x < w; x++) { let s = 0; for (let y = -r; y < h; y++) { if (y + r < h) s += t[(y + r) * w + x]; if (y - r - 1 >= 0) s -= t[(y - r - 1) * w + x]; if (y >= 0) o[y * w + x] = s; } }
  return o;
}
function parts(m, w, h, val) {
  const lab = new Int32Array(w * h), list = [], st = new Int32Array(w * h);
  for (let p0 = 0; p0 < w * h; p0++) {
    if (m[p0] !== val || lab[p0]) continue;
    const id = list.length + 1; let n = 0, sp = 0, edge = false; st[sp++] = p0; lab[p0] = id;
    while (sp) {
      const p = st[--sp], x = p % w, y = (p / w) | 0; n++;
      if (!x || !y || x === w - 1 || y === h - 1) edge = true;
      for (const q of [x ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) if (q >= 0 && q < w * h && m[q] === val && !lab[q]) { lab[q] = id; st[sp++] = q; }
    }
    list.push({ id, n, edge });
  }
  return { lab, list };
}
function clean(log, w, h, box) {
  const N = w * h; let m = new Uint8Array(N);
  const px = (box[2] - box[0]) * 0.04, py = (box[3] - box[1]) * 0.04;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (log[y * w + x] > 0 && x >= box[0] - px && x <= box[2] + px && y >= box[1] - py && y <= box[3] + py) m[y * w + x] = 1;
  // otwarcie: usuwa drobne strzępy tła przyklejone do ubrania
  const r = Math.max(2, Math.round(Math.max(w, h) / 300)), full = (2 * r + 1) ** 2;
  let s = boxSum(m, w, h, r); const er = new Uint8Array(N); for (let i = 0; i < N; i++) er[i] = s[i] >= full - 0.5 ? 1 : 0;
  s = boxSum(er, w, h, r); const op = new Uint8Array(N); for (let i = 0; i < N; i++) op[i] = m[i] && s[i] > 0.5 ? 1 : 0;
  // zostają duże kawałki (para butów = dwa), małe dziury się zasklepiają
  const a = parts(op, w, h, 1); const big = Math.max(0, ...a.list.map((c) => c.n)); if (big < N * 0.01) return null;
  for (let i = 0; i < N; i++) if (op[i] && a.list[a.lab[i] - 1].n < big * 0.12) op[i] = 0;
  const b = parts(op, w, h, 0); for (let i = 0; i < N; i++) if (!op[i]) { const c = b.list[b.lab[i] - 1]; if (!c.edge && c.n < big * 0.01) op[i] = 1; }
  const so = boxSum(op, w, h, 1), out = new Uint8Array(N); for (let i = 0; i < N; i++) out[i] = op[i] ? Math.round((so[i] / 9) ** 1.5 * 255) : 0;
  return out;
}
async function run(d) {
  const [enc, dec] = await init(), { w, h, rgba } = d, N = w * h;
  if (last.key !== d.key) {
    const f = new Float32Array(3 * N); for (let p = 0; p < N; p++) for (let k = 0; k < 3; k++) f[k * N + p] = rgba[p * 4 + k] / 255;
    last = { key: d.key, emb: (await enc.run({ batched_images: new ort.Tensor("float32", f, [1, 3, h, w]) })).image_embeddings };
  }
  const P = d.pts.slice(0, 6), c = new Float32Array([...d.box, ...P.flat()]), n = 2 + P.length;
  const o = await dec.run({
    image_embeddings: last.emb, batched_point_coords: new ort.Tensor("float32", c, [1, 1, n, 2]),
    batched_point_labels: new ort.Tensor("float32", new Float32Array([2, 3, ...P.map(() => 1)]), [1, 1, n]),
    orig_im_size: new ort.Tensor("int64", new BigInt64Array([BigInt(h), BigInt(w)]), [2]),
  });
  const iou = o.iou_predictions.data, M = o.output_masks.data; // z trzech masek: ta, która zawiera najwięcej wskazanych punktów, a przy remisie najpewniejsza
  const sc = (i) => iou[i] + P.reduce((a, [x, y]) => a + (M[i * N + Math.min(h - 1, y | 0) * w + Math.min(w - 1, x | 0)] > 0 ? 1 : 0), 0);
  let b = 0; for (let i = 1; i < iou.length; i++) if (sc(i) > sc(b)) b = i;
  return clean(M.subarray(b * N, (b + 1) * N), w, h, d.box);
}
let chain = Promise.resolve();
self.onmessage = (e) => { chain = chain.then(async () => { const d = e.data; try { if (d.warm) { await init(); return; } const mask = await run(d); self.postMessage({ id: d.id, mask }, mask ? [mask.buffer] : []); } catch (err) { self.postMessage({ id: d.id, err: String(err) }); } }); };
