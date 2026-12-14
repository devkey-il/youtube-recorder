const statusEl = document.getElementById("status");
const buttons = ["mp3", "original", "video"].map(id => document.getElementById(id));
const btnStop = document.getElementById("stop");
const sel = document.getElementById("bitrate");
let tabId = null;

document.getElementById("ver").textContent = "גרסה " + chrome.runtime.getManifest().version;

// quality setting (kept by the extension)
chrome.storage.local.get({ bitrate: 192 }, (s) => { sel.value = String(s.bitrate); });
sel.onchange = () => chrome.storage.local.set({ bitrate: +sel.value });

function setStatus(text, err = false) {
  statusEl.textContent = text;
  statusEl.className = err ? "err" : "";
}
function showRecording(on) {
  buttons.forEach(b => b.style.display = on ? "none" : "block");
  btnStop.style.display = on ? "block" : "none";
}

// Sends a message to the page; if the page was opened before the extension was installed, loads the script first
async function send(msg) {
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["lame.js", "content.js"] });
    return await chrome.tabs.sendMessage(tabId, msg);
  }
}

chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
  const tab = tabs[0];
  let host = "";
  try { host = new URL(tab.url).hostname; } catch {}
  if (!tab || !(host === "youtube.com" || host.endsWith(".youtube.com"))) {
    buttons.forEach(b => b.disabled = true);
    setStatus("פתח סרטון ביוטיוב ואז לחץ על התוסף.", true);
    return;
  }
  tabId = tab.id;
  document.getElementById("title").textContent = tab.title.replace(/^\(\d+\)\s*/, "").replace(/ - YouTube( Music)?$/, "");
  try {
    const st = await send({ type: "status" });
    if (st && st.recording) { showRecording(true); setStatus("שומר כרגע..."); }
  } catch {}
});

async function start(kind) {
  buttons.forEach(b => b.disabled = true);
  setStatus("מתחיל...");
  try {
    await chrome.storage.local.set({ bitrate: +sel.value });
    const res = await send({ type: "start", kind });
    if (res && res.ok) {
      showRecording(true);
      setStatus("השמירה התחילה! אפשר לסגור את החלון. ההתקדמות מוצגת בפינת הדף, והקובץ יירד לבד.");
    } else {
      setStatus((res && res.error) || "משהו השתבש. רענן את הדף ונסה שוב.", true);
    }
  } catch {
    setStatus("לא הצלחתי להתחבר לדף. רענן את הדף (F5) ונסה שוב.", true);
  } finally {
    buttons.forEach(b => b.disabled = false);
  }
}

document.getElementById("mp3").onclick = () => start("mp3");
document.getElementById("original").onclick = () => start("original");
document.getElementById("video").onclick = () => start("video");
btnStop.onclick = async () => {
  try { await send({ type: "stop" }); } catch {}
  showRecording(false);
  setStatus("עוצר...");
};
