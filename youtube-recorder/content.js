// מקליט יוטיוב - החלק של התוסף בדף: לוח ההתקדמות, כפתור ההורדה בדף, השמירה הרגילה, והקשר עם דף ההמרה.
(() => {
  if (window.__ytRecorderLoaded) return;
  window.__ytRecorderLoaded = true;

  let rec = null;          // regular (real-time) recording in progress
  let fastRunning = false; // fast save in progress (runs in fast.js)

  // ---------- settings ----------
  const getSettings = () => new Promise(resolve => {
    try { chrome.storage.local.get({ bitrate: 192 }, (s) => resolve(s || { bitrate: 192 })); }
    catch (e) { resolve({ bitrate: 192 }); }
  });

  // ---------- small on-page panel ----------
  function panel() {
    let el = document.getElementById("yt-rec-panel");
    if (el) return el;
    el = document.createElement("div");
    el.id = "yt-rec-panel";
    el.dir = "rtl";
    el.style.cssText = "position:fixed;bottom:20px;left:20px;z-index:2147483647;background:#222;color:#fff;" +
      "font:14px Arial,sans-serif;padding:10px 14px;border-radius:8px;box-shadow:0 2px 10px rgba(0,0,0,.4);min-width:200px;white-space:pre-line";
    const text = document.createElement("div");
    text.id = "yt-rec-text";
    const btn = document.createElement("button");
    btn.id = "yt-rec-stop";
    btn.textContent = "עצור";
    btn.style.cssText = "margin-top:8px;width:100%;padding:6px;border:0;border-radius:5px;background:#c62828;color:#fff;font:13px Arial;cursor:pointer";
    btn.onclick = () => stopAny();
    el.append(text, btn);
    document.body.appendChild(el);
    return el;
  }
  function say(text, showStop = true) {
    const el = panel();
    el.querySelector("#yt-rec-text").textContent = text;
    el.querySelector("#yt-rec-stop").style.display = showStop ? "block" : "none";
  }
  function hidePanelLater(ms) {
    setTimeout(() => { const el = document.getElementById("yt-rec-panel"); if (el && !rec && !fastRunning) el.remove(); }, ms);
  }
  const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };

  // The name is taken from the video's heading: the tab title updates late when moving between videos
  function cleanTitle() {
    const h = document.querySelector("ytd-watch-metadata h1, h1.ytd-watch-metadata, #title h1");
    let t = h ? h.textContent : "";
    if (!t || !t.trim()) t = document.title.replace(/^\(\d+\)\s*/, "").replace(/ - YouTube( Music)?$/, "");
    t = (t || "").trim() || "youtube";
    return t.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "").slice(0, 150) || "youtube";
  }
  const adShowing = () => !!document.querySelector(".html5-video-player.ad-showing, .ad-showing");

  function save(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  // ---------- fast MP3 converter (hidden extension page with its own thread) ----------
  let convReady = null;
  function converterFrame() {
    if (convReady) return convReady;
    convReady = new Promise((resolve, reject) => {
      const f = document.createElement("iframe");
      f.src = chrome.runtime.getURL("converter.html");
      f.style.cssText = "position:fixed;width:1px;height:1px;left:-10px;top:-10px;border:0;opacity:0;pointer-events:none";
      const onMsg = (ev) => {
        if (ev.source === f.contentWindow && ev.data && ev.data.__ytconv === "ready") {
          window.removeEventListener("message", onMsg); clearTimeout(t); resolve(f);
        }
      };
      const t = setTimeout(() => { window.removeEventListener("message", onMsg); convReady = null; f.remove(); reject(new Error("converter did not load")); }, 8000);
      window.addEventListener("message", onMsg);
      (document.body || document.documentElement).appendChild(f);
    });
    return convReady;
  }
  // send a job to the converter; onUpdate gets {progress} / {done, mp3} / {error}
  async function sendToConverter(id, payload, onUpdate) {
    const f = await converterFrame();
    const onRes = (r) => {
      const d = r.data;
      if (r.source !== f.contentWindow || !d || d.__ytconv !== "result" || d.id !== id) return;
      if (d.done || d.error) window.removeEventListener("message", onRes);
      onUpdate(d);
    };
    window.addEventListener("message", onRes);
    const transfer = [payload.buf || payload.webm].filter(Boolean);
    f.contentWindow.postMessage({ __ytconv: "convert", id, payload }, "*", transfer);
    return () => { window.removeEventListener("message", onRes); f.contentWindow.postMessage({ __ytconv: "cancel", id }, "*"); };
  }
  // requests from the page part (fast.js)
  const pageJobs = new Map();
  window.addEventListener("message", async (ev) => {
    const m = ev.data;
    if (ev.source !== window || !m) return;
    if (m.__ytrec === "convertCancel") { const c = pageJobs.get(m.id); if (c) { c(); pageJobs.delete(m.id); } return; }
    if (m.__ytrec !== "convert") return;
    const back = (o, transfer) => window.postMessage(Object.assign({ __ytrec: "converted", id: m.id }, o), "*", transfer || []);
    try {
      const cancel = await sendToConverter(m.id, m.payload, (d) => {
        if (d.done || d.error) pageJobs.delete(m.id);
        back({ progress: d.progress, done: d.done, error: d.error, mp3: d.mp3 }, d.mp3 ? [d.mp3] : []);
      });
      pageJobs.set(m.id, cancel);
    } catch (e) { back({ error: e.message }); }
  });

  // convert a regular recording (WebM) to MP3 in the converter
  let convCancel = null;
  function webmToMp3(blob, bitrate, onProgress) {
    return new Promise(async (resolve, reject) => {
      try {
        const id = "w" + Date.now() + Math.random();
        const webm = await blob.arrayBuffer();
        const stopJob = await sendToConverter(id, { webm, bitrate }, (d) => {
          if (d.progress != null) onProgress(d.progress);
          if (d.done) { convCancel = null; resolve(new Blob([d.mp3], { type: "audio/mpeg" })); }
          if (d.error) { convCancel = null; reject(new Error(d.error)); }
        });
        convCancel = () => { stopJob(); reject(new Error("cancelled")); };
      } catch (e) { reject(e); }
    });
  }

  // ---------- backup MP3 conversion inside the page (short recordings only) ----------
  const chan = new MessageChannel();
  const waiting = [];
  chan.port1.onmessage = () => { const r = waiting.shift(); if (r) r(); };
  const yieldNow = () => new Promise(r => { waiting.push(r); chan.port2.postMessage(0); });
  async function toMp3InPage(blob, bitrate, onProgress) {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const audio = await ctx.decodeAudioData(await blob.arrayBuffer());
    ctx.close();
    const channels = Math.min(2, audio.numberOfChannels);
    const enc = new window.lamejs.Mp3Encoder(channels, audio.sampleRate, bitrate);
    const toInt16 = (f32) => {
      const out = new Int16Array(f32.length);
      for (let i = 0; i < f32.length; i++) { const v = Math.max(-1, Math.min(1, f32[i])); out[i] = v < 0 ? v * 0x8000 : v * 0x7fff; }
      return out;
    };
    const left = toInt16(audio.getChannelData(0));
    const right = channels > 1 ? toInt16(audio.getChannelData(1)) : null;
    const parts = [];
    const block = 1152 * 20;
    for (let i = 0; i < left.length; i += block) {
      const l = left.subarray(i, i + block);
      const buf = right ? enc.encodeBuffer(l, right.subarray(i, i + block)) : enc.encodeBuffer(l);
      if (buf.length) parts.push(new Uint8Array(buf));
      if ((i / block) % 50 === 0) { onProgress(i / left.length); await yieldNow(); }
    }
    const end = enc.flush();
    if (end.length) parts.push(new Uint8Array(end));
    return new Blob(parts, { type: "audio/mpeg" });
  }

  // ---------- regular (real-time) recording ----------
  function pickType(kind) {
    const list = kind === "audio"
      ? ["audio/webm;codecs=opus", "audio/webm"]
      : ["video/mp4;codecs=avc1.42E01F,mp4a.40.2", "video/mp4;codecs=avc1,opus", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
    return list.find(t => MediaRecorder.isTypeSupported(t)) || "";
  }

  // kind: "audio" | "video"; mode (audio): "mp3" | "original"
  async function start(kind, mode, bitrate) {
    if (rec) throw new Error("כבר שומר סרטון. חכה שיסתיים או לחץ 'עצור'.");
    const video = document.querySelector("video.html5-main-video") || document.querySelector("video");
    if (!video) throw new Error("לא נמצא סרטון בדף. פתח סרטון ונסה שוב.");
    if (!video.captureStream) throw new Error("הדפדפן לא תומך בשמירה. עדכן את כרום ונסה שוב.");
    rec = { kind, mode, bitrate, title: cleanTitle(), video, chunks: [], timer: null };
    try {
      video.pause();
      video.playbackRate = 1;
      video.loop = false;
      if (!adShowing()) video.currentTime = 0;
      try { await video.play(); }
      catch { throw new Error("הדפדפן לא נתן להפעיל את הסרטון. לחץ פעם אחת על הסרטון כדי שיתנגן, ואז נסה שוב."); }

      const full = video.captureStream();
      const stream = kind === "audio" ? new MediaStream(full.getAudioTracks()) : full;
      if (kind === "audio" && stream.getAudioTracks().length === 0) {
        await new Promise(r => setTimeout(r, 800));    // the audio track sometimes appears a moment later
        full.getAudioTracks().forEach(t => stream.addTrack(t));
        if (stream.getAudioTracks().length === 0) throw new Error("לא נמצא שמע בסרטון.");
      }
      const mimeType = pickType(kind);
      const recorder = new MediaRecorder(stream, { mimeType: mimeType || undefined, audioBitsPerSecond: 192000, videoBitsPerSecond: 5000000 });
      rec.recorder = recorder;
      rec.mimeType = recorder.mimeType || mimeType;
      recorder.ondataavailable = (e) => { if (e.data && e.data.size && rec) rec.chunks.push(e.data); };
      recorder.onstop = () => finish();
      video.addEventListener("ended", onEnded);

      if (adShowing()) {                                // an ad first: wait for it to finish
        say("ממתין שהפרסומת תסתיים...");
        await new Promise(resolve => { const iv = setInterval(() => { if (!adShowing()) { clearInterval(iv); resolve(); } }, 300); });
        video.currentTime = 0;
      }
      recorder.start(1000);
      rec.timer = setInterval(() => {
        if (!rec || !rec.recorder) return;
        if (adShowing() && recorder.state === "recording") recorder.pause();        // ads in the middle are skipped
        else if (!adShowing() && recorder.state === "paused") recorder.resume();
        const label = kind === "audio" ? "שומר שמע" : "שומר וידאו";
        say(`🔴 ${label}: ${fmt(video.currentTime)} / ${fmt(video.duration)}\nהקובץ יירד לבד בסוף.`);
      }, 500);
      say(kind === "audio" ? "🔴 שומר שמע..." : "🔴 שומר וידאו...");
    } catch (e) {
      // a failure at the start must not leave the extension stuck on "already saving"
      if (rec) {
        clearInterval(rec.timer);
        rec.video.removeEventListener("ended", onEnded);
        try { if (rec.recorder && rec.recorder.state !== "inactive") { rec.recorder.onstop = null; rec.recorder.stop(); } } catch {}
      }
      rec = null;
      throw e;
    }
  }

  function onEnded() { if (rec && !adShowing()) stopRecording(); }

  function stopRecording() {
    if (!rec) return;
    clearInterval(rec.timer);
    rec.video.removeEventListener("ended", onEnded);
    if (rec.recorder && rec.recorder.state !== "inactive") rec.recorder.stop();
    else finish();
  }

  async function finish() {
    if (!rec || rec.finishing) return;
    rec.finishing = true;
    const { kind, mode, bitrate, title, chunks, mimeType, video } = rec;
    try { video.pause(); } catch {}
    try {
      const raw = new Blob(chunks, { type: mimeType || (kind === "audio" ? "audio/webm" : "video/webm") });
      if (!raw.size) throw new Error("לא הוקלט כלום.");
      if (kind === "video") save(raw, title + (raw.type.includes("mp4") ? ".mp4" : ".webm"));
      else if (mode === "original") save(raw, title + ".webm");
      else {
        say("ממיר ל-MP3...", true);
        let mp3 = null;
        try { mp3 = await webmToMp3(raw, bitrate, p => say(`ממיר ל-MP3... ${Math.round(p * 100)}%`, true)); }
        catch (e) {
          if (e && e.message === "cancelled") throw e;
          console.warn("[מקליט יוטיוב] fast converter failed:", e);
          const secs = video.duration || 0;
          if (secs && secs <= 20 * 60) {                // the in-page backup can't handle long recordings
            try { mp3 = await toMp3InPage(raw, bitrate, p => say(`ממיר ל-MP3... ${Math.round(p * 100)}%`, false)); }
            catch (e2) { console.warn("[מקליט יוטיוב] in-page conversion failed:", e2); }
          }
        }
        if (mp3) save(mp3, title + ".mp3");
        else { save(raw, title + ".webm"); say("לא הצלחתי להמיר ל-MP3, אז נשמר הקובץ המקורי (WEBM).", false); return; }
      }
      say("✔ נשמר! הקובץ נמצא בתיקיית ההורדות.", false);
    } catch (e) {
      say(e && e.message === "cancelled" ? "השמירה בוטלה." : "השמירה נכשלה: " + e.message, false);
    } finally {
      rec = null;
      hidePanelLater(6000);
    }
  }

  // ---------- fast save (runs in the page, see fast.js) ----------
  let reqId = 0;
  function askPage(cmd, opts) {
    const id = "r" + (++reqId) + Date.now();
    return new Promise(resolve => {
      let heard = false;
      const onMsg = (ev) => {
        const m = ev.data;
        if (ev.source !== window || !m) return;
        if (m.__ytrec === "progress") { heard = true; if (fastRunning) say(m.text); }
        if (m.__ytrec === "res" && m.id === id) { heard = true; window.removeEventListener("message", onMsg); resolve(m); }
      };
      window.addEventListener("message", onMsg);
      window.postMessage({ __ytrec: "req", id, cmd, opts }, "*");
      if (cmd === "fastAudio") setTimeout(() => {          // page part not loaded (page opened before install)
        if (!heard) { window.removeEventListener("message", onMsg); resolve({ fallback: true, reason: "not-loaded" }); }
      }, 3000);
    });
  }

  async function startFast(mode, bitrate) {
    fastRunning = true;
    say("⚡ מתחיל שמירה מהירה...");
    const res = await askPage("fastAudio", { mode, bitrate });
    fastRunning = false;
    if (res.ok) { say("✔ נשמר! הקובץ נמצא בתיקיית ההורדות.", false); hidePanelLater(6000); return; }
    if (res.cancelled) { say("השמירה בוטלה.", false); hidePanelLater(3000); return; }
    if (res.error === "busy") { say("כבר שומר סרטון. חכה שיסתיים.", false); hidePanelLater(4000); return; }
    console.warn("[מקליט יוטיוב] fast mode not available:", res.reason);
    if (res.reason === "not-loaded") {
      say("רענן את הדף (F5) ולחץ שוב על השמירה. אחרי התקנה או עדכון צריך לרענן פעם אחת.", false);
      hidePanelLater(10000); return;
    }
    say("השמירה המהירה לא עבדה בסרטון הזה. עובר לשמירה רגילה (כאורך הסרטון)...");
    try { await start("audio", mode, bitrate); }
    catch (e) { say("השמירה נכשלה: " + e.message, false); hidePanelLater(8000); }
  }

  function stopAny() {
    if (fastRunning) askPage("cancel");
    else if (rec && rec.finishing && convCancel) { const c = convCancel; convCancel = null; c(); }
    else stopRecording();
  }

  // one entry point for the popup and the on-page button. what: "mp3" | "original" | "video"
  async function begin(what) {
    if (rec || fastRunning) throw new Error("כבר שומר סרטון. חכה שיסתיים.");
    const { bitrate } = await getSettings();
    if (what === "video") return start("video");
    startFast(what === "original" ? "original" : "mp3", bitrate);   // runs on; progress shows in the panel
  }

  // ---------- download button on the YouTube page ----------
  const BTN_ID = "yt-rec-page-btn";
  function makeButton() {
    const wrap = document.createElement("div");
    wrap.id = BTN_ID;
    wrap.dir = "rtl";
    wrap.style.cssText = "position:relative;display:inline-flex;margin-inline-start:8px;align-items:center";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.title = "מקליט יוטיוב - הורדה";
    btn.style.cssText = "display:inline-flex;align-items:center;gap:6px;height:36px;padding:0 14px;border:0;border-radius:18px;" +
      "background:#e50914;color:#fff;font:500 14px Roboto,Arial,sans-serif;cursor:pointer;white-space:nowrap";
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("width", "18"); svg.setAttribute("height", "18");
    const path = document.createElementNS(svgNS, "path");
    path.setAttribute("d", "M11 3h2v9.17l3.59-3.58L18 10l-6 6-6-6 1.41-1.41L11 12.17V3zM5 19h14v2H5z");
    path.setAttribute("fill", "#fff");
    svg.appendChild(path);
    const label = document.createElement("span");
    label.textContent = "הורדה";
    btn.append(svg, label);

    const menu = document.createElement("div");
    menu.style.cssText = "display:none;position:absolute;top:42px;right:0;z-index:2147483646;background:#fff;color:#0f0f0f;" +
      "border-radius:12px;box-shadow:0 4px 24px rgba(0,0,0,.25);padding:8px 0;min-width:240px;font:14px Roboto,Arial,sans-serif";
    const item = (text, sub, what) => {
      const it = document.createElement("div");
      it.style.cssText = "padding:9px 16px;cursor:pointer;line-height:1.3";
      it.onmouseenter = () => it.style.background = "#f2f2f2";
      it.onmouseleave = () => it.style.background = "";
      const a = document.createElement("div"); a.textContent = text; a.style.fontWeight = "500";
      const b = document.createElement("div"); b.textContent = sub; b.style.cssText = "font-size:12px;color:#606060";
      it.append(a, b);
      it.onclick = async (e) => {
        e.stopPropagation();
        menu.style.display = "none";
        try { await begin(what); }
        catch (err) { say(err.message, false); hidePanelLater(6000); }
      };
      return it;
    };
    const mp3Item = item("⚡ MP3", "", "mp3");
    menu.append(mp3Item,
                item("⚡ קובץ מקורי (WEBM)", "הכי מהיר. ⚠️ לא נתמך בכל המכשירים", "original"),
                item("🎬 וידאו", "לוקח כאורך הסרטון", "video"));
    btn.onclick = async (e) => {
      e.stopPropagation();
      if (menu.style.display === "block") { menu.style.display = "none"; return; }
      const { bitrate } = await getSettings();
      mp3Item.lastChild.textContent = `מהיר, איכות ${bitrate} (לשינוי: בחלון התוסף)`;
      menu.style.display = "block";
    };
    document.addEventListener("click", () => { menu.style.display = "none"; });
    wrap.append(btn, menu);
    return wrap;
  }
  function ensureButton() {
    if (!/\/watch/.test(location.pathname) || location.hostname === "music.youtube.com") {
      const old = document.getElementById(BTN_ID); if (old) old.remove();
      return;
    }
    if (document.getElementById(BTN_ID)) return;
    const place = document.querySelector("ytd-watch-metadata #top-level-buttons-computed") ||
                  document.querySelector("#top-level-buttons-computed") ||
                  document.querySelector("ytd-watch-metadata #actions-inner") ||
                  document.querySelector("ytd-watch-metadata #actions");
    if (place) place.appendChild(makeButton());
  }
  setInterval(ensureButton, 1500);
  document.addEventListener("yt-navigate-finish", () => setTimeout(ensureButton, 300));
  ensureButton();

  // ---------- messages from the popup ----------
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === "status") { reply({ recording: !!rec || fastRunning }); return; }
    if (msg.type === "stop") { stopAny(); reply({ ok: true }); return; }
    if (msg.type === "start") {
      const what = msg.kind === "audio" ? "mp3" : msg.kind;        // "audio" kept for older popups
      begin(what).then(() => reply({ ok: true })).catch(e => reply({ ok: false, error: e.message }));
      return true;
    }
  });
})();
