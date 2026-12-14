// Runs in its own thread (not slowed down by Chrome, does not freeze the page).
// Gets Opus audio (as separate frames, or as a whole WebM recording), decodes it and builds an MP3
// with LAME (WebAssembly).
importScripts("WasmMediaEncoder.min.js");

// ---- minimal WebM reader, for recordings made by the regular (real-time) mode ----
function readWebm(u8) {
  const CONTAINERS = new Set([0x18538067, 0x1F43B675, 0xA0, 0x1654AE6B, 0xAE, 0xE1]);
  const out = { frames: [], ts: [], rate: 48000, channels: 2, codecPrivate: null };
  let clusterTime = 0, scale = 1e6, p = 0;
  const readId = () => {
    const f = u8[p]; const len = f & 0x80 ? 1 : f & 0x40 ? 2 : f & 0x20 ? 3 : f & 0x10 ? 4 : 0;
    if (!len || p + len > u8.length) return null;
    let v = 0; for (let i = 0; i < len; i++) v = v * 256 + u8[p + i];
    p += len; return v;
  };
  const readSize = (b, q) => {
    const f = b[q]; let len = 1, mask = 0x80;
    while (len <= 8 && !(f & mask)) { len++; mask >>= 1; }
    if (len > 8) return null;
    let v = f & (mask - 1), ones = v === mask - 1;
    for (let i = 1; i < len; i++) { v = v * 256 + b[q + i]; if (b[q + i] !== 0xff) ones = false; }
    return { v, len, unknown: ones };
  };
  const uint = (d) => { let v = 0; for (const x of d) v = v * 256 + x; return v; };
  while (p < u8.length) {
    const id = readId();
    if (id === null) break;
    const sz = readSize(u8, p);
    if (!sz || p + sz.len > u8.length) break;
    p += sz.len;
    if (CONTAINERS.has(id) || sz.unknown) continue;
    const d = u8.subarray(p, Math.min(u8.length, p + sz.v));
    p += sz.v;
    switch (id) {
      case 0x2AD7B1: scale = uint(d) || 1e6; break;
      case 0xE7: clusterTime = uint(d); break;
      case 0x63A2: out.codecPrivate = d.slice(); break;
      case 0xB5: { const dv = new DataView(d.buffer, d.byteOffset, d.byteLength); out.rate = Math.round(d.length === 4 ? dv.getFloat32(0) : dv.getFloat64(0)) || 48000; break; }
      case 0x9F: out.channels = uint(d) || 2; break;
      case 0xA3: case 0xA1: {
        const tn = readSize(d, 0); if (!tn) break;
        const o = tn.len;
        const rel = (d[o] << 24 >> 16) | d[o + 1];
        if (d[o + 2] & 0x06) throw new Error("laced");
        out.ts.push(Math.round((clusterTime + rel) * scale / 1e6));
        out.frames.push(d.subarray(o + 3));
        break;
      }
    }
  }
  return out;
}

onmessage = async ({ data }) => {
  try {
    let frames, ts, rate, channels, codecPrivate;
    if (data.webm) {
      const w = readWebm(new Uint8Array(data.webm));
      ({ frames, ts, rate, channels, codecPrivate } = w);
      if (!ts.length) throw new Error("empty recording");
    } else {
      const bytes = new Uint8Array(data.buf);
      ts = data.ts; rate = data.rate; channels = data.channels; codecPrivate = data.codecPrivate;
      frames = { length: ts.length };
      for (let i = 0; i < ts.length; i++) frames[i] = bytes.subarray(data.offsets[i], data.offsets[i + 1]);
    }
    const bitrate = [128, 192, 320].includes(+data.bitrate) ? +data.bitrate : 192;
    const outCh = Math.min(2, channels || 2);
    const enc = await WasmMediaEncoder.createEncoder("audio/mpeg", new URL("mp3.wasm", location.href).href);
    enc.configure({ sampleRate: rate || 48000, channels: outCh, bitrate });

    const parts = [];
    let failed = null;
    const dec = new AudioDecoder({
      output: (ad) => {
        try {
          const n = ad.numberOfFrames;
          const L = new Float32Array(n);
          ad.copyTo(L, { planeIndex: 0, format: "f32-planar" });
          let pcm = [L];
          if (outCh > 1) {
            let R = L;
            if (ad.numberOfChannels > 1) { R = new Float32Array(n); ad.copyTo(R, { planeIndex: 1, format: "f32-planar" }); }
            pcm = [L, R];
          }
          const out = enc.encode(pcm);
          if (out.length) parts.push(out.slice());   // the encoder reuses its buffer, so copy
        } catch (e) { failed = e; }
        ad.close();
      },
      error: (e) => { failed = e; }
    });
    const cfg = { codec: "opus", sampleRate: rate || 48000, numberOfChannels: channels || 2 };
    if (codecPrivate) cfg.description = codecPrivate;
    dec.configure(cfg);

    const total = ts.length;
    for (let i = 0; i < total; i++) {
      if (failed) throw failed;
      dec.decode(new EncodedAudioChunk({ type: "key", timestamp: ts[i] * 1000, data: frames[i] }));
      if (dec.decodeQueueSize > 200) {
        while (dec.decodeQueueSize > 50) await new Promise(r => dec.addEventListener("dequeue", r, { once: true }));
      }
      if (i % 3000 === 0) postMessage({ progress: i / total });
    }
    await dec.flush();
    dec.close();
    if (failed) throw failed;
    const end = enc.finalize();
    if (end.length) parts.push(end.slice());

    let size = 0;
    for (const p of parts) size += p.length;
    const mp3 = new Uint8Array(size);
    let o = 0;
    for (const p of parts) { mp3.set(p, o); o += p.length; }
    postMessage({ done: true, mp3: mp3.buffer }, [mp3.buffer]);
  } catch (e) {
    postMessage({ error: String((e && e.message) || e) });
  }
};
