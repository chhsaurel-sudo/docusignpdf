---
name: pdf-signature
description: Create an interactive PDF-signing artifact (React) that lets users add handwritten or text signatures to any PDF and export the signed file. Use this skill whenever the user wants to sign PDFs, add a signature to a document, place initials, or build a document-signing tool. The artifact supports uploading any PDF, multi-page navigation with in-app zoom, drawing a placement frame on the page, signing inside a full-screen high-resolution modal (or typing a text signature with font choice), repositioning/resizing placed signatures, signing several pages, and exporting via the native share sheet (Save to Files / Mail) with an in-app image preview. Optimized to work inside sandboxed mobile webviews (iOS).
---

# PDF Signature Skill

## Overview

Builds a single-file React artifact for signing PDFs entirely in the browser — no backend, no upload to any server. Designed and hardened for **mobile (iOS) in-app webviews**, where downloads and navigation are sandbox-restricted.

The signed PDF is produced client-side with `pdf-lib`; pages are rendered with `pdf.js`. The file leaves the app through the **Web Share API** (native share sheet) with an **in-app image preview** as a guaranteed fallback.

## User flow (3 steps)

1. **Placer** — drag on the PDF to draw a placement frame (yellow while dragging, blue once set). Confirm with *Valider* or *Refaire*.
2. **Signer** — a full-screen modal opens (this also locks the screen). Draw the signature in a large hi-res area, or type text and pick a font. *Valider* projects it into the frame.
3. **Finaliser** — *Générer le PDF signé* → image preview opens → *Partager / Enregistrer* (Save to Files / Mail) or prepare an email.

Placed signatures can be **dragged** to reposition and **resized** (corner handle or −/+). Users can change page and sign **several pages**; all signatures go into one exported PDF.

## Critical implementation rules (hard-won)

These are the non-obvious fixes that make it actually work. Keep them.

### PDF bytes must never be detached
`pdf.js` can detach/consume its input `ArrayBuffer`. Keep an **independent copy** for export and hand `pdf.js` its **own copy**:
```javascript
pdfBytesRef.current = new Uint8Array(ab).slice();           // export copy
const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(pdfBytesRef.current) }).promise;
// and at export:
const pdfDoc = await PDFLib.PDFDocument.load(pdfBytesRef.current.slice(), { ignoreEncryption: true });
```

### Native share must be called synchronously in the user gesture (iOS)
`navigator.share()` is rejected if anything `await`s **before** it (the transient activation expires). So **pre-build** the file on "Generate", and let the share button call share with **no prior await**:
```javascript
// Step 1 (Generate): build + store File, render preview images. No share here.
// Step 2 (Share button): share immediately.
const sharePDF = async () => {
  const file = pdfBlobRef.current;
  if (!file) return setErrorMsg('Generate first');
  if (navigator.canShare && navigator.canShare({ files: [file] }))
    await navigator.share({ files: [file], title: outName() });
};
```

### Sandboxed webviews block downloads/navigation
`<a download>`, `window.open`, `mailto:`, and `data:` link navigation often **do nothing** inside the app webview. Do **not** rely on them. The reliable exits are: **Web Share API** (file attached) and an **in-app preview**.

### iOS won't render a PDF in an iframe
`<iframe src="data:application/pdf...">` shows **blank** on iOS. For the in-app preview, **render the signed pages back to images** with `pdf.js` and show `<img>` (always works):
```javascript
const doc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
for (let i = 1; i <= doc.numPages; i++) { /* render page to canvas → toDataURL → <img> */ }
```

### Drawing must be confined and drift-free
- Use **Pointer Events** + `setPointerCapture`.
- **Freeze** the canvas rect at pointer-down (`signRectRef`) and reuse it for the whole stroke, so the line never drifts if layout shifts.
- **Clamp** coordinates to the canvas; gate drawing to inside the frame.
- Block the mobile sheet-dismiss gesture with non-passive `touchstart/move/end` `preventDefault` on the canvas (downward swipe otherwise closes the page).
- Hi-res canvas: internal resolution = display size × 3 (DPR), line width × scale → crisp signatures.

### Coordinates are stored relative (0–1)
Frame and signatures store `relX, relY, relW, relH` relative to the page. This keeps placement correct across zoom levels and at export (multiply by PDF page width/height; invert Y: `y = pageHeight - top - height`).

### WYSIWYG text
One shared `fitTextSize(boxW, boxH, text)` used for the preview **and** the export, so on-screen size matches the PDF. Embed `Helvetica / TimesRoman / Courier`.

### Stability
- Lazy-render only the current page (`pageCacheRef` mirror for stable closures); reserve viewer aspect ratio to avoid layout jumps; keep page navigation always mounted (don't hide it behind the loading spinner).
- Inject a viewport meta `maximum-scale=1, user-scalable=no` + `touch-action: manipulation` + 16px inputs to stop iOS auto-zoom getting stuck on share/focus.
- Lock `html`/`body` scroll during the signing modal.

## Libraries (CDN, loaded at runtime)
```
pdf.js   3.11.174  — render pages to images
pdf-lib  1.17.1    — embed signatures, save PDF
React + Tailwind + lucide-react — UI
```

## Visual design
Single indigo accent for actions; green = validate, amber = clear, red = delete. Step bar (1 Placer · 2 Signer · 3 Exporter). Cards `rounded-xl`, soft transitions, accessible tap targets (≥36px) and ≥12px helper text. Dark theme (`slate-950`).

## Reference
A complete, working implementation is in `artifact/pdf-signature-artifact.jsx`. When generating, prefer copying its structure rather than rebuilding from scratch — the fixes above are easy to regress.
