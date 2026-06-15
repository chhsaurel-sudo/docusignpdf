# Changelog — PDF Signer

## v2.0.0 — Stable (June 2026)

First fully working, mobile-hardened release. Verified on iPhone (Claude app webview): signing works, the signed PDF contains the signature, and it can be saved/sent via the native share sheet.

### Signing
- Full-screen **high-resolution signing modal** (DPR ×3) → crisp signatures, comfortable signing area regardless of frame size.
- **Pointer Events + pointer capture**, rect frozen at pointer-down (`signRectRef`) → the stroke no longer drifts mid-draw.
- Coordinates clamped and gated to the frame; a tap leaves a dot.
- **Blocked the iOS sheet-dismiss gesture** (non-passive `touchstart/move/end` `preventDefault`) so a downward stroke no longer closes the page.

### Placement
- Drag to draw a placement frame, with corner handles + live dimensions; *Valider / Refaire*.
- **Reposition** placed signatures by dragging; **resize** via corner handle or −/+ buttons; tap to select.
- **Multi-page**: navigate pages and sign several; per-page counter; all signatures exported together.
- **In-app zoom** (−/+/“Tout voir”) to view the whole document or zoom for precision; relative coordinates keep placement correct.

### Text signatures
- Font choice (Helvetica / Times / Courier), embedded at export.
- Single `fitTextSize()` shared by preview and export → true WYSIWYG.

### Export / sharing (the hard part)
- **Independent PDF byte copies** so `pdf.js` can’t detach the export buffer.
- **Gesture-safe share**: PDF is pre-built on *Generate*; the share button calls `navigator.share` with no prior `await` → iOS accepts it.
- Removed sandbox-blocked paths (`<a download>`, `window.open`, `mailto:`, `data:` links).
- **In-app preview renders signed pages as images** (iOS shows blank for PDF-in-iframe).
- Smart output name `OriginalName_signe.pdf`; generation spinner.
- Email: share-sheet flow with recipient reminder (true auto-send needs the optional backend).

### Stability & polish
- Lazy page rendering with a stable cache mirror; reserved viewer aspect ratio; navigation always available (no spinner trap); per-page render error handling.
- Viewport `user-scalable=no` + `touch-action: manipulation` + 16px inputs → no stuck iOS zoom on share/focus.
- Scroll locked during the signing modal.
- **Front-end refinement**: unified indigo accent (green=validate, amber=clear, red=delete), step bar (1·2·3), single “Finaliser” card, accessible tap targets (≥36px) and ≥12px text, softer cards, smooth transitions.

### Known limits
- Visual signatures (not cryptographic).
- Mobile export goes through the share sheet by design.

## v1.x — Early iterations
Initial drag-to-select signing, basic export. Superseded; many mobile issues (drift, stuck zoom, blocked export, blank preview) fixed in v2.0.0.
