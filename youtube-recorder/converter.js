// Hidden extension page inside the YouTube page. It starts a converter thread per job and passes data back and forth.
const workers = new Map();
window.addEventListener("message", (ev) => {
  if (ev.source !== window.parent) return;
  const m = ev.data;
  if (!m) return;
  if (m.__ytconv === "cancel") {
    const w = workers.get(m.id);
    if (w) { w.terminate(); workers.delete(m.id); }
    return;
  }
  if (m.__ytconv !== "convert") return;
  const worker = new Worker("encoder-worker.js");
  workers.set(m.id, worker);
  const end = () => { worker.terminate(); workers.delete(m.id); };
  worker.onmessage = (w) => {
    const d = w.data;
    window.parent.postMessage(Object.assign({ __ytconv: "result", id: m.id }, d), "*", d.mp3 ? [d.mp3] : []);
    if (d.done || d.error) end();
  };
  worker.onerror = (e) => {
    window.parent.postMessage({ __ytconv: "result", id: m.id, error: "worker: " + (e.message || "failed") }, "*");
    end();
  };
  const transfer = [m.payload.buf || m.payload.webm].filter(Boolean);
  worker.postMessage(m.payload, transfer);
});
window.parent.postMessage({ __ytconv: "ready" }, "*");
