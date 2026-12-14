// מקליט יוטיוב - שמירת שמע מהירה.
// Runs in the page itself: catches the audio data YouTube's player receives (the same data the
// browser already got through the filter), asks the player to fetch the rest quickly, then builds an MP3.
(() => {
  if (window.__ytFastLoaded) return;
  window.__ytFastLoaded = true;
  if (!window.MediaSource || !window.SourceBuffer) return;

  // ---------------- EBML / WebM reading ----------------
  const CONTAINERS = new Set([0x18538067, 0x1F43B675, 0xA0, 0x1654AE6B, 0xAE, 0xE1, 0x1549A966]);
  const NEEDED = new Set([0xA3, 0xA1, 0xE7, 0x2AD7B1, 0x63A2, 0xB5, 0x9F, 0x86]);

  function readId(b, p) {
    if (p >= b.length) return null;
    const f = b[p];
    const len = f & 0x80 ? 1 : f & 0x40 ? 2 : f & 0x20 ? 3 : f & 0x10 ? 4 : 0;
    if (!len) return { bad: true };
    if (p + len > b.length) return null;
    let v = 0;
    for (let i = 0; i < len; i++) v = v * 256 + b[p + i];
    return { v, len };
  }
  function readSize(b, p) {
    if (p >= b.length) return null;
    const f = b[p];
    let len = 1, mask = 0x80;
    while (len <= 8 && !(f & mask)) { len++; mask >>= 1; }
    if (len > 8) return { bad: true };
    if (p + len > b.length) return null;
    let v = f & (mask - 1), allOnes = v === mask - 1;
    for (let i = 1; i < len; i++) { v = v * 256 + b[p + i]; if (b[p + i] !== 0xFF) allOnes = false; }
    return { v, len, unknown: allOnes };
  }
  const readUint = (d) => { let v = 0; for (const x of d) v = v * 256 + x; return v; };
  function readFloat(d) {
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    return d.length === 4 ? dv.getFloat32(0) : d.length === 8 ? dv.getFloat64(0) : 0;
  }

  class WebmAudioParser {
    constructor(coll) { this.c = coll; this.buf = new Uint8Array(0); this.skip = 0; this.clusterTime = 0; this.scale = 1e6; }
    reset() { this.buf = new Uint8Array(0); this.skip = 0; }
    push(u8) {
      if (this.skip) {
        const n = Math.min(this.skip, u8.length);
        this.skip -= n; u8 = u8.subarray(n);
        if (!u8.length) return;
      }
      if (this.buf.length) { const m = new Uint8Array(this.buf.length + u8.length); m.set(this.buf); m.set(u8, this.buf.length); this.buf = m; }
      else this.buf = u8;
      this.parse();
    }
    parse() {
      const b = this.buf;
      let p = 0;
      for (;;) {
        const id = readId(b, p);
        if (!id) break;
        if (id.bad) { p = b.length; break; }           // lost track of the data: drop it
        const sz = readSize(b, p + id.len);
        if (!sz) break;
        if (sz.bad) { p = b.length; break; }
        const start = p + id.len + sz.len;
        if (CONTAINERS.has(id.v) || sz.unknown) { p = start; continue; }
        const end = start + sz.v;
        if (end > b.length) {
          if (NEEDED.has(id.v)) break;                 // wait for the rest of it
          this.skip = end - b.length; p = b.length; break;
        }
        this.leaf(id.v, b.subarray(start, end));
        p = end;
      }
      this.buf = p >= b.length ? new Uint8Array(0) : b.slice(p);
    }
    leaf(id, d) {
      const c = this.c;
      switch (id) {
        case 0x2AD7B1: this.scale = readUint(d) || 1e6; break;
        case 0xE7: this.clusterTime = readUint(d); break;
        case 0x63A2: c.codecPrivate = d.slice(); break;
        case 0xB5: c.rate = Math.round(readFloat(d)) || c.rate; break;
        case 0x9F: c.channels = readUint(d) || c.channels; break;
        case 0x86: c.codecId = String.fromCharCode(...d); break;
        case 0xA3: case 0xA1: {
          const tn = readSize(d, 0);
          if (!tn || tn.bad) return;
          let o = tn.len;
          const rel = (d[o] << 24 >> 16) | d[o + 1];   // signed 16-bit
          const flags = d[o + 2];
          o += 3;
          if (flags & 0x06) { c.laced = true; return; }
          const ms = Math.round((this.clusterTime + rel) * this.scale / 1e6);
          c.frames.set(ms, d.slice(o));
          c.lastAppend = Date.now();
          break;
        }
      }
    }
  }

  let job = null;               // the save that is running now (if any)

  // ---------------- catching the data ----------------
  const colls = [];            // one per audio stream the player opens
  const bySB = new WeakMap();
  const msOf = new WeakMap();
  let otherAudio = null;       // set if the player uses an audio format we can't read

  const origAdd = MediaSource.prototype.addSourceBuffer;
  MediaSource.prototype.addSourceBuffer = function (mime) {
    const sb = origAdd.apply(this, arguments);
    try {
      msOf.set(sb, this);
      if (/^audio\//i.test(mime)) {
        if (/webm/i.test(mime) && /opus/i.test(mime)) {
          const c = { mime, ms: this, frames: new Map(), rate: 48000, channels: 2, codecPrivate: null,
                      created: Date.now(), href: location.href, lastAppend: 0 };
          c.parser = new WebmAudioParser(c);
          bySB.set(sb, c);
          pruneOld();
          colls.push(c);
          while (colls.length > 4) colls.shift();
        } else otherAudio = mime;
      }
    } catch (e) {}
    return sb;
  };
  // Free the audio of videos we are no longer on (otherwise every watched video stays in memory)
  function pruneOld() {
    if (job) return;                                  // never while saving
    const key = videoKey(location.href);
    for (let i = colls.length - 1; i >= 0; i--) {
      if (videoKey(colls[i].href) !== key) { colls[i].frames.clear(); colls.splice(i, 1); }
    }
  }
  document.addEventListener("yt-navigate-finish", () => pruneOld());
  window.addEventListener("popstate", () => setTimeout(pruneOld, 1000));

  const toU8 = (data) => ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))
    : new Uint8Array(data.slice(0));
  const origAppend = SourceBuffer.prototype.appendBuffer;
  SourceBuffer.prototype.appendBuffer = function (data) {
    const c = bySB.get(this);
    if (c) { try { c.parser.push(toU8(data)); } catch (e) { c.parser.reset(); } }
    return origAppend.apply(this, arguments);
  };
  const origAbort = SourceBuffer.prototype.abort;
  SourceBuffer.prototype.abort = function () {
    const c = bySB.get(this);
    if (c) c.parser.reset();
    return origAbort.apply(this, arguments);
  };

  // ---------------- helpers ----------------
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const getVideo = () => document.querySelector("video.html5-main-video") || document.querySelector("video");
  const player = () => document.getElementById("movie_player");
  const adShowing = () => !!document.querySelector(".html5-video-player.ad-showing, .ad-showing");
  const videoKey = (href) => { try { const u = new URL(href); return u.searchParams.get("v") || u.pathname; } catch { return href; } };

  function contentColls(duration) {
    const key = videoKey(location.href);
    return colls.filter(c => videoKey(c.href) === key && c.frames.size &&
      !(isFinite(c.ms.duration) && Math.abs(c.ms.duration - duration) > 3));   // skip ads (different length)
  }
  function merged(list) {
    if (list.length === 1) return list[0].frames;
    const m = new Map();
    for (const c of list) for (const [k, v] of c.frames) if (!m.has(k)) m.set(k, v);
    return m;
  }
  // seconds of audio we have without holes, counting from the start
  function coverage(frames) {
    const ts = Array.from(frames.keys()).sort((a, b) => a - b);
    if (!ts.length || ts[0] > 250) return { cov: 0, ts };
    let last = ts[0];
    for (let i = 1; i < ts.length; i++) { if (ts[i] - last > 150) break; last = ts[i]; }
    return { cov: last / 1000, ts };
  }
  // The name comes from the player itself: the tab title updates late when moving between videos
  function cleanTitle() {
    let t = "";
    try { const d = player() && player().getVideoData && player().getVideoData(); if (d && d.title) t = d.title; } catch (e) {}
    if (!t) { const h = document.querySelector("ytd-watch-metadata h1, h1.ytd-watch-metadata, #title h1"); if (h) t = h.textContent; }
    if (!t) t = document.title.replace(/^\(\d+\)\s*/, "").replace(/ - YouTube( Music)?$/, "");
    t = (t || "").trim() || "youtube";
    return t.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "").slice(0, 150) || "youtube";
  }
  function save(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };

  // ---------------- waiting without Chrome's background-tab slowdown ----------------
  // setTimeout is slowed down a lot when the tab is in the background (down to once a minute).
  // MessageChannel and media events are not, so the work keeps full speed.
  const chan = new MessageChannel();
  const waiting = [];
  chan.port1.onmessage = () => { const r = waiting.shift(); if (r) r(); };
  const yieldNow = () => new Promise(r => { waiting.push(r); chan.port2.postMessage(0); });
  const nextTick = (video) => new Promise(r => {
    let done = false;
    const fin = () => { if (done) return; done = true; video.removeEventListener("timeupdate", fin); video.removeEventListener("progress", fin); r(); };
    video.addEventListener("timeupdate", fin);
    video.addEventListener("progress", fin);
    setTimeout(fin, 300);
  });

  // ---------------- Opus -> MP3, built step by step while the audio arrives ----------------
  class Mp3Builder {
    constructor(info, bitrate) {
      if (!window.AudioDecoder || !window.lamejs) throw new Error("no-encoder");
      this.channels = Math.min(2, info.channels || 2);
      const rate = info.rate || 48000;
      this.enc = new window.lamejs.Mp3Encoder(this.channels, rate, bitrate || 192);
      this.parts = [];
      this.failed = null;
      this.lastTs = -1;
      this.fedMs = 0;
      const ch = this.channels;
      const toI16 = (f) => { const o = new Int16Array(f.length); for (let i = 0; i < f.length; i++) { const v = f[i] < -1 ? -1 : f[i] > 1 ? 1 : f[i]; o[i] = v < 0 ? v * 0x8000 : v * 0x7fff; } return o; };
      this.dec = new AudioDecoder({
        output: (ad) => {
          try {
            const n = ad.numberOfFrames;
            const L = new Float32Array(n); ad.copyTo(L, { planeIndex: 0, format: "f32-planar" });
            let R = null;
            if (ch > 1 && ad.numberOfChannels > 1) { R = new Float32Array(n); ad.copyTo(R, { planeIndex: 1, format: "f32-planar" }); }
            const l16 = toI16(L);
            const out = ch > 1 ? this.enc.encodeBuffer(l16, R ? toI16(R) : l16) : this.enc.encodeBuffer(l16);
            if (out.length) this.parts.push(new Uint8Array(out));
          } catch (e) { this.failed = e; }
          ad.close();
        },
        error: (e) => { this.failed = e; }
      });
      const cfg = { codec: "opus", sampleRate: rate, numberOfChannels: info.channels || 2 };
      if (info.codecPrivate) cfg.description = info.codecPrivate;
      this.dec.configure(cfg);
    }
    async waitQueue(max) {
      while (this.dec.decodeQueueSize > max) {
        await Promise.race([new Promise(r => this.dec.addEventListener("dequeue", r, { once: true })), yieldNow().then(yieldNow)]);
      }
    }
    // feed frames (sorted timestamps) up to upToMs; at most `budget` frames per call
    async feed(frames, ts, upToMs, budget = Infinity) {
      let lo = 0, hi = ts.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (ts[m] <= this.lastTs) lo = m + 1; else hi = m; }
      let n = 0;
      for (let i = lo; i < ts.length && ts[i] <= upToMs && n < budget; i++, n++) {
        if (this.failed) throw this.failed;
        this.dec.decode(new EncodedAudioChunk({ type: "key", timestamp: ts[i] * 1000, data: frames.get(ts[i]) }));
        this.lastTs = ts[i];
        if (n % 100 === 99) { await this.waitQueue(30); await yieldNow(); }
      }
      await this.waitQueue(30);
      this.fedMs = this.lastTs;
      if (this.failed) throw this.failed;
    }
    async finish() {
      await this.dec.flush();
      this.dec.close();
      if (this.failed) throw this.failed;
      const end = this.enc.flush();
      if (end.length) this.parts.push(new Uint8Array(end));
      return new Blob(this.parts, { type: "audio/mpeg" });
    }
  }

  // ---------------- the fast download ----------------

  async function fastAudio(report, opts) {
    opts = opts || {};
    const bitrate = [128, 192, 320].includes(+opts.bitrate) ? +opts.bitrate : 192;
    const video = getVideo();
    if (!video) throw new Error("לא נמצא סרטון בדף.");
    const p = player();
    const title = cleanTitle();

    for (let i = 0; adShowing() && i < 600; i++) { report("ממתין שהפרסומת תסתיים..."); await sleep(500); if (job.cancel) return { cancelled: true }; }
    const duration = (p && p.getDuration && p.getDuration()) || video.duration;
    if (!duration || !isFinite(duration)) return { fallback: true, reason: "no-duration" };

    const saved = { t: video.currentTime, rate: video.playbackRate, muted: video.muted, paused: video.paused };
    const setQ = (q) => { try { p && p.setPlaybackQualityRange && p.setPlaybackQualityRange(q, q); p && p.setPlaybackQuality && p.setPlaybackQuality(q); } catch (e) {} };
    setQ("tiny");                    // smallest picture = audio arrives faster
    video.muted = true;

    let mp3 = null;
    const pct = (x) => Math.min(100, Math.round(x * 100));
    try {
      if (!contentColls(duration).length) {
        video.currentTime = 0;
        video.play().catch(() => {});
        for (let i = 0; i < 16 && !contentColls(duration).length; i++) await sleep(250);
        if (!contentColls(duration).length) return { fallback: true, reason: otherAudio ? "format:" + otherAudio : "no-data" };
      }
      let lastCov = -1, lastMove = Date.now(), lastSeek = 0, seekStart = 0;
      for (;;) {
        if (job.cancel) return { cancelled: true };
        const list = contentColls(duration);
        if (list.some(c => c.laced)) return { fallback: true, reason: "laced" };
        const frames = merged(list);
        const { cov } = coverage(frames);
        report(`⚡ שומר שמע: ${pct(cov / duration)}%\n${fmt(cov)} / ${fmt(duration)}`);
        if (cov >= duration - 1.2) break;
        if (cov > lastCov + 0.3) { lastCov = cov; lastMove = Date.now(); }
        if (Date.now() - lastMove > 30000) return { fallback: true, reason: "stuck" };

        if (!adShowing()) {
          // keep the play position right at the end of what we have, so the player keeps fetching ahead
          // Jump only when really needed and not too often: every jump makes the player drop what it is fetching.
          const now = Date.now();
          if (video.seeking) {
            if (!seekStart) seekStart = now;
            if (now - seekStart > 4000) { video.currentTime = Math.max(0, cov - 4); seekStart = now; lastSeek = now; }   // stuck: nudge
          } else {
            seekStart = 0;
            const ahead = video.currentTime > cov + 1;          // in a part we don't have (e.g. user was in the middle)
            const behind = video.currentTime < cov - 10;        // far behind what we already have
            if ((ahead || behind) && now - lastSeek > 1500) { video.currentTime = Math.max(0, cov - 1); lastSeek = now; }
          }
          if (video.playbackRate !== 16) { try { video.playbackRate = 16; } catch (e) {} }
          if (video.paused) { video.play().catch(() => {}); }
        }
        await nextTick(video);
      }
      for (let i = 0; i < 4; i++) await nextTick(video);   // let the last piece arrive
    } catch (e) {
      console.warn("[מקליט יוטיוב] fast mode error", e);
      return { fallback: true, reason: "error:" + (e && e.message) };
    } finally {
      try { video.playbackRate = saved.rate; } catch (e) {}
      video.muted = saved.muted;
      setQ("auto");
      try { video.currentTime = saved.t; } catch (e) {}
      if (saved.paused) video.pause();
    }

    const list = contentColls(duration);
    const frames = merged(list);
    const { ts } = coverage(frames);
    const info = list.find(c => c.codecPrivate) || list[0];

    // 0) original file: the audio exactly as YouTube sent it, packed into a WebM file - no conversion
    if (opts.mode === "original") {
      report("שומר את הקובץ המקורי...");
      save(writeWebm(frames, ts, info, duration), title + ".webm");
      return { ok: true };
    }

    // 1) fast converter: separate extension page + its own thread + WebAssembly LAME
    try {
      report("ממיר ל-MP3...");
      const out = await convertFast(frames, ts, info, bitrate, (x) => report(`ממיר ל-MP3... ${pct(x)}%`));
      save(new Blob([out], { type: "audio/mpeg" }), title + ".mp3");
      return { ok: true };
    } catch (e) {
      if (e && e.cancelled) return { cancelled: true };
      console.warn("[מקליט יוטיוב] fast converter not available, using the slower one:", e);
    }
    // 2) backup: convert inside the page (slower)
    try {
      mp3 = new Mp3Builder(info, bitrate);
      const total = ts.length ? ts[ts.length - 1] : 1;
      while (mp3.lastTs < total) {
        if (job.cancel) return { cancelled: true };
        await mp3.feed(frames, ts, Infinity, 3000);
        report(`ממיר ל-MP3... ${pct(mp3.fedMs / total)}%`);
      }
      report("מסיים...");
      save(await mp3.finish(), title + ".mp3");
      return { ok: true };
    } catch (e) {
      console.warn("[מקליט יוטיוב] MP3 build failed", e);
      return { fallback: true, reason: "encode" };
    }
  }

  // ---------------- writing a WebM (Opus) file without re-encoding ----------------
  function writeWebm(frames, ts, info, durationSec) {
    const enc = new TextEncoder();
    const idBytes = (id) => { const b = []; while (id > 0) { b.unshift(id & 0xff); id = Math.floor(id / 256); } return new Uint8Array(b); };
    const size8 = (n) => { const b = new Uint8Array(8); b[0] = 0x01; for (let i = 7; i >= 1; i--) { b[i] = n % 256; n = Math.floor(n / 256); } return b; };
    const uint = (n) => { const b = []; do { b.unshift(n % 256); n = Math.floor(n / 256); } while (n > 0); return new Uint8Array(b); };
    const f64 = (x) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, x); return b; };
    // element = { len, parts }
    const el = (id, children) => {
      const parts = [];
      let len = 0;
      for (const c of children) {
        if (c instanceof Uint8Array) { parts.push(c); len += c.length; }
        else { for (const p of c.parts) parts.push(p); len += c.len; }
      }
      const head = [idBytes(id), size8(len)];
      return { len: len + head[0].length + 8, parts: head.concat(parts) };
    };
    const channels = info.channels || 2;
    const header = el(0x1A45DFA3, [el(0x4286, [uint(1)]), el(0x42F7, [uint(1)]), el(0x42F2, [uint(4)]), el(0x42F3, [uint(8)]),
                                    el(0x4282, [enc.encode("webm")]), el(0x4287, [uint(4)]), el(0x4285, [uint(2)])]);
    const infoEl = el(0x1549A966, [el(0x2AD7B1, [uint(1000000)]), el(0x4D80, [enc.encode("YouTube Recorder")]),
                                   el(0x5741, [enc.encode("YouTube Recorder")]), el(0x4489, [f64(durationSec * 1000)])]);
    const track = [el(0xD7, [uint(1)]), el(0x73C5, [uint(1)]), el(0x83, [uint(2)]), el(0x86, [enc.encode("A_OPUS")])];
    if (info.codecPrivate) track.push(el(0x63A2, [info.codecPrivate]));
    track.push(el(0x56BB, [uint(80000000)]), el(0xE1, [el(0xB5, [f64(info.rate || 48000)]), el(0x9F, [uint(channels)])]));
    const tracks = el(0x1654AE6B, [el(0xAE, track)]);
    const clusters = [];
    let i = 0;
    while (i < ts.length) {
      const start = ts[i];
      const blocks = [el(0xE7, [uint(start)])];
      while (i < ts.length && ts[i] - start < 5000) {
        const rel = ts[i] - start;
        const head = new Uint8Array([0x81, (rel >> 8) & 0xff, rel & 0xff, 0x80]);
        blocks.push(el(0xA3, [head, frames.get(ts[i])]));
        i++;
      }
      clusters.push(el(0x1F43B675, blocks));
    }
    const segment = el(0x18538067, [infoEl, tracks].concat(clusters));
    return new Blob(header.parts.concat(segment.parts), { type: "audio/webm" });
  }

  function convertFast(frames, ts, info, bitrate, progress) {
    let size = 0;
    for (const t of ts) size += frames.get(t).length;
    const buf = new Uint8Array(size);
    const offsets = new Uint32Array(ts.length + 1);
    let o = 0;
    ts.forEach((t, i) => { offsets[i] = o; const d = frames.get(t); buf.set(d, o); o += d.length; });
    offsets[ts.length] = o;
    const payload = { buf: buf.buffer, offsets, ts: Float64Array.from(ts), rate: info.rate || 48000,
                      channels: info.channels || 2, codecPrivate: info.codecPrivate || null, bitrate };
    const id = "c" + Date.now() + Math.random();
    return new Promise((resolve, reject) => {
      let last = Date.now();
      const onMsg = (ev) => {
        const m = ev.data;
        if (ev.source !== window || !m || m.__ytrec !== "converted" || m.id !== id) return;
        last = Date.now();
        if (m.progress != null) progress(m.progress);
        if (m.done) { cleanup(); resolve(m.mp3); }
        if (m.error) { cleanup(); reject(new Error(m.error)); }
      };
      const watchdog = setInterval(() => {
        if (job && job.cancel) {                       // "stop" pressed during the conversion
          cleanup(); window.postMessage({ __ytrec: "convertCancel", id }, "*");
          const e = new Error("cancelled"); e.cancelled = true; reject(e); return;
        }
        if (Date.now() - last > 20000) { cleanup(); reject(new Error("no answer from converter")); }
      }, 500);
      const cleanup = () => { clearInterval(watchdog); window.removeEventListener("message", onMsg); };
      window.addEventListener("message", onMsg);
      window.postMessage({ __ytrec: "convert", id, payload }, "*", [payload.buf]);
    });
  }

  // numbers for checking memory use (open the console and type __ytrecStats())
  window.__ytrecStats = () => ({ streams: colls.length, frames: colls.reduce((n, c) => n + c.frames.size, 0) });

  // ---------------- talking to the extension ----------------
  window.addEventListener("message", async (ev) => {
    const m = ev.data;
    if (ev.source !== window || !m || m.__ytrec !== "req") return;
    const reply = (o) => window.postMessage(Object.assign({ __ytrec: "res", id: m.id }, o), "*");
    if (m.cmd === "cancel") { if (job) job.cancel = true; return reply({ ok: true }); }
    if (m.cmd !== "fastAudio") return;
    if (job) return reply({ error: "busy" });
    job = { cancel: false };
    const report = (text) => window.postMessage({ __ytrec: "progress", text }, "*");
    report("⚡ מתחיל שמירה מהירה...");
    try { reply(await fastAudio(report, m.opts)); }
    catch (e) { reply({ fallback: true, reason: String(e && e.message || e) }); }
    finally { job = null; }
  });
})();
