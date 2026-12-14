# YouTube Recorder

A Chrome extension that saves the currently open YouTube video as an **MP3**, as the **original audio file**, or as a **video**, directly from the browser.
No additional software, no server and no extra installation required. Works on filtered internet connections (NetFree).

**Current version: 5.0**

---

## Features

**Choose how to download:**
- **MP3**: Plays on any device. Selectable quality: 128, 192 or 320 kbps.
- **Original file (WEBM)**: The fastest option, in full quality and without conversion. **Not supported on all devices**, such as MP3 players, car stereos and basic phones. For those devices, choose MP3.
- **Video**: Saves the video including the picture. Takes as long as the video itself.

**Additional features:**
- **Download button on the video page**, next to "Like" and "Share".
- **Fast audio capture**: Limited by internet speed, not by the length of the video.
- **Fast MP3 conversion** using the LAME encoder, running on a separate page and in a separate process so the browser stays responsive.
- **Keeps working in background tabs.**
- **Ad handling**: Waits for ads to finish; ads are not included in the file.
- **Restores playback state**: When saving is complete, the video returns to the same position and volume.
- **File named after the video title.**
- **Progress panel** in the corner of the page, with a "Stop" button that works at every stage.
- **Automatic fallback**: If fast capture fails for a specific video, the extension automatically switches to standard recording.

---

## Performance

Measurements were taken in tests on a player that simulates YouTube. Actual times depend on internet speed and the computer.

| Task | Estimated time |
|---|---|
| 3-minute song, MP3 | About 12 seconds |
| 20 minutes, MP3 | About 1.5 minutes |
| Original file | Faster than MP3, since no conversion is needed |
| Video | Same as the video length |

---

## How It Works

1. **Capture:** YouTube delivers audio to the player in segments. The extension captures these segments on their way to the player. This is the same data the browser already receives during normal playback, so the extension does not bypass any filtering: a video that is not approved by the filter will not download.
2. **Acceleration:** The extension plays the video in the background at high speed, muted and at low picture quality, so the player fetches all of the audio quickly.
3. **Conversion:** The audio is passed to a hidden extension page, where the LAME encoder (WebAssembly build) converts it to MP3. This step is skipped for the original file option.
4. **Saving:** The file is saved to the Downloads folder.

---

## Installation

1. Download the extension ZIP file from [Releases](../../releases/latest) and extract it (right-click, then "Extract All").
2. **Important:** Move the `youtube-recorder` folder to a permanent location, for example `C:\Extensions\youtube-recorder`. Do not leave it in the Downloads folder.
3. In Chrome, go to `chrome://extensions`.
4. Turn on **Developer mode** in the top-right corner.
5. Click **Load unpacked** and select the `youtube-recorder` folder.
6. Refresh (F5) any YouTube pages that were already open.

## Usage

- On the video page, click the **Download** button and choose a file type.
- Alternatively, click the extension icon in the Chrome toolbar. The MP3 quality can also be selected there.
- Progress is shown in the corner of the page, and the file downloads automatically.

## Updating from a Previous Version

Replace the files in the extension folder, click the reload arrow on the extension card in `chrome://extensions`, and refresh the YouTube page.

---

## Troubleshooting

If the extension disappears or stops working:

- **Is Developer mode turned off?** Starting with Chrome 133, extensions loaded from a folder are disabled when Developer mode is off.
- **Was the folder moved or deleted?** Chrome reads the extension directly from its folder. If the folder is no longer there, the extension is removed.
- **Solution:** Turn on Developer mode and/or reload the folder using "Load unpacked". This takes about half a minute.

---

## Limitations

- One video at a time. Downloading an entire playlist is not yet supported.
- Video is recorded in real time, so it takes as long as the video itself.
- The extension is not available in the Chrome Web Store, so it is installed through Developer mode.

---

## Version History

**5.0**
- Choice between MP3 (128, 192 or 320 kbps), original file and video.
- Download button directly on the video page.
- Lower memory usage: previous videos are no longer kept in memory.
- Accurate file names, even when switching quickly between videos.
- Long recordings in standard mode are converted with the fast encoder, without crashes.
- "Stop" works at every stage, including during conversion.
- Bug fixes and stability improvements.

**4.0**
- Fast conversion engine (LAME in WebAssembly) on a separate page. Roughly 15 times faster, and not slowed down when the tab is in the background.
- New logo.

**3.x**
- Fast audio capture, limited by internet speed rather than video length.

**2.0**
- Recording from within the browser, with no server or additional software.

---

## Project Files

All extension files are located in the [`youtube-recorder`](youtube-recorder) folder.

| File | Purpose |
|---|---|
| `manifest.json` | Extension configuration |
| `popup.html`, `popup.js` | The window that opens when clicking the extension icon |
| `content.js` | Download button on the page, progress panel and standard recording |
| `fast.js` | Fast capture of audio from the player |
| `converter.html`, `converter.js`, `encoder-worker.js` | Hidden conversion page and the MP3 encoding process |
| `WasmMediaEncoder.min.js`, `mp3.wasm` | MP3 encoder (LAME) |
| `lame.js` | Fallback MP3 encoder |
| `icons/` | Extension icons |
| `licenses/` | Licenses of the open-source components |

## Licenses

This extension uses the following open-source components:
- **wasm-media-encoders** (MIT License)
- **LAME** (LGPL)
- **lamejs** (LGPL-3.0)

Full license texts are included in the `licenses` folder. **This folder must be included when distributing the extension.**
