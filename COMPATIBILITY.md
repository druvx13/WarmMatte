# Browser & Device Compatibility (`COMPATIBILITY.md`)

## Feature Detection & Fallbacks
- **JavaScript:** Written in pure ES5 (`var`, `function`, no arrow functions, no `let`/`const`, no template literals, no `class`, no `async`/`await`, no optional chaining). Verified 0 ES6+ hazards.
- **Camera capture:**
  1. `navigator.mediaDevices.getUserMedia` (modern Chrome, Firefox, Safari, Edge, Android WebView)
  2. Legacy `navigator.getUserMedia`, `webkitGetUserMedia`, `mozGetUserMedia`, `msGetUserMedia`
  3. `<input type="file" accept="image/*" capture="environment">` fallback when live camera is denied, unsupported, or served over plain `http://` / `file://`
- **Image decoding:** `URL.createObjectURL` → `FileReader.readAsDataURL`
- **Processing backends:**
  1. **WebGL 1 2D horizontal-strip LUT shader** (`1089×33` RGBA texture, works on older mobile GPUs without WebGL 2 `TEXTURE_3D`!)
  2. **Canvas 2D `getImageData`/`putImageData`** with chunked `setTimeout` rows so older CPUs do not freeze
  3. **Safe degraded state** with actionable guidance if neither Canvas 2D nor WebGL is available
- **Image export / download:**
  1. `canvas.toBlob` + `URL.createObjectURL` + `<a download>`
  2. `canvas.toDataURL` + `<a download>`
  3. Inline `<img>` with right-click / long-press manual save instructions
- **CSS:** Solid colors before `var()`, `block`/`inline-block` base layout before `@media (min-width: 640px)` flex enhancements, touch targets ≥ 44×44 px.
- **No-JS:** `<noscript>` alert with direct `<input type="file" accept="image/*" capture="environment">`.

## Target Support Matrix
| Environment | Live Camera | Processing Path | Download Path |
| --- | --- | --- | --- |
| Modern Chrome / Edge / Firefox / Safari | Yes (HTTPS/localhost) | WebGL GPU (strip LUT) | `toBlob` + `<a download>` |
| Older Android 4.4–6 Browser / WebView | Legacy prefix or `<input capture>` | WebGL 1 or Canvas 2D chunked | `toDataURL` or Manual Save |
| Older iOS Safari (iOS 9–12) | `getUserMedia` (iOS 11+) or `<input capture>` | WebGL 1 or Canvas 2D chunked | Manual Save / `toBlob` |
| Desktop IE10–11 | `<input capture>` / Upload | Canvas 2D chunked | Manual Save (`<img>`) |
| JavaScript disabled | Native file/capture input | Not applied (notice shown) | N/A |
