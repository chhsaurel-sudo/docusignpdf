# PDF Signer

Sign any PDF — handwritten or typed — entirely in your browser. No upload, no server, privacy by default. Works on desktop and **mobile (iOS) in-app webviews**.

## Features

- ✍️ **Handwritten signatures** — sign in a large, high-resolution full-screen pad
- 🔤 **Text signatures** — type your name, choose Helvetica / Times / Courier (WYSIWYG)
- 🎯 **Frame placement** — drag to draw exactly where the signature goes; confirm or redo
- ✋ **Reposition & resize** — drag a placed signature, resize with the corner handle or −/+
- 📄 **Multi-page** — navigate pages, sign as many as you want, all in one exported PDF
- 🔍 **In-app zoom** — −/+/“Tout voir” to see the whole document or zoom in for precision
- 📲 **Export** — native share sheet (Save to Files / Mail), with an in-app image preview
- 🔒 **Private** — the PDF never leaves your device

## How to use

1. **Load a PDF**.
2. **Placer** — drag on the page to draw the signature frame → *Valider*.
3. **Signer** — in the modal, draw your signature (or type text + pick a font) → *Valider*.
4. Optionally **drag / resize** the placed signature, change page and repeat.
5. **Finaliser** — *Générer le PDF signé* → preview opens → **Partager / Enregistrer** (Save to Files / Mail).

> 💡 On iPhone, the signed PDF leaves the app through the **share sheet**. Tap *Partager / Enregistrer*, then choose *Enregistrer dans Fichiers* or *Mail* (the PDF is attached automatically).

## Tech

- **pdf.js** — render pages
- **pdf-lib** — embed signatures and save the PDF
- **React + Tailwind + lucide-react** — UI
- All client-side; libraries load from CDN at runtime.

## Files

```
pdf-signature-skill/
├── SKILL.md                         # Skill definition + critical implementation notes
├── README.md
├── CHANGELOG.md
├── LICENSE                          # Non-commercial
├── CONTACT.md
├── package.json
├── .gitignore
├── artifact/
│   └── pdf-signature-artifact.jsx   # Full working React component
└── docs/
    ├── DEPLOY.md
    ├── architecture.md
    └── code-patterns.md
```

## Using it

**In Claude:** say “create a PDF signature tool” (or load the skill), and Claude generates the artifact.

**In your own React app:**
```jsx
import PDFSignatureTool from './pdf-signature-artifact.jsx';
export default () => <PDFSignatureTool />;
```
Requires Tailwind and `lucide-react`. `pdf.js` and `pdf-lib` are loaded from CDN by the component.

## Known limits

- Signatures are **visual**, not cryptographic.
- Inside sandboxed mobile webviews, file export relies on the **share sheet** (downloads/`mailto:` are blocked) — this is by design.
- Very large/scanned PDFs use more memory.

## License

Non-commercial — see `LICENSE`. Author: **Saurel Christophe** (Bordeaux, France).
