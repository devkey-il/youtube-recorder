Third-party components / רכיבי קוד פתוח בתוסף

1. wasm-media-encoders (files: WasmMediaEncoder.min.js, mp3.wasm)
   License: MIT (see wasm-media-encoders-LICENSE.txt)
   Source: https://github.com/arseneyr/wasm-media-encoders
   Includes the LAME MP3 encoder, compiled to WebAssembly.

2. LAME MP3 encoder (inside mp3.wasm)
   License: LGPL (see lamejs-LAME-LICENSE.txt)
   Source: https://lame.sourceforge.io/

3. lamejs (file: lame.js) - JavaScript port of LAME, used as a backup encoder
   License: LGPL-3.0 (see lamejs-LAME-LICENSE.txt)
   Source: https://github.com/zhuker/lamejs

These components are kept as separate, unmodified files, so they can be replaced
with other versions. All other files of the extension were written for this project.
