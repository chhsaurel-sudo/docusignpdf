import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Download, Plus, Trash2, Type, PenTool, Check, RotateCcw, X, ChevronLeft, ChevronRight, Move } from 'lucide-react';

// Shared text-size formula → guarantees WYSIWYG (same proportion on screen and in the PDF).
// boxW/boxH in any consistent unit (px for preview, points for export) → returns size in that unit.
function fitTextSize(boxW, boxH, text) {
  const len = Math.max((text || '').length, 1);
  const byHeight = boxH * 0.62;
  const byWidth = boxW / (len * 0.5); // Helvetica avg char width ≈ 0.5em
  return Math.max(6, Math.min(byHeight, byWidth));
}

export default function PDFSignatureTool() {
  const [numPages, setNumPages] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [pageCache, setPageCache] = useState({}); // {n: dataURL}
  const [loading, setLoading] = useState(false);

  const [signatures, setSignatures] = useState([]);
  const [mode, setMode] = useState('draw'); // 'draw' | 'text'
  const [textValue, setTextValue] = useState('');
  const [fontFamily, setFontFamily] = useState('Helvetica'); // Helvetica | Times | Courier
  const [errorMsg, setErrorMsg] = useState('');
  const [okMsg, setOkMsg] = useState('');
  const [downloadUrl, setDownloadUrl] = useState('');
  const [fileName, setFileName] = useState('document'); // base name of uploaded PDF
  const [exporting, setExporting] = useState(false);
  const [selectedSigId, setSelectedSigId] = useState(null); // selected placed signature
  const [zoom, setZoom] = useState(1); // in-app viewer zoom (0.4 – 2)
  const [email, setEmail] = useState('');
  const [previewUrl, setPreviewUrl] = useState(''); // signed PDF shown in-app (fallback that always works)
  const [previewImages, setPreviewImages] = useState([]); // signed pages rendered as images (iOS-safe preview)

  // phase: 'place' -> 'confirmFrame' -> 'sign'(modal)
  const [phase, setPhase] = useState('place');
  const [frame, setFrame] = useState(null); // {relX, relY, relW, relH, aspect}
  const [dragStart, setDragStart] = useState(null);
  const [dragRect, setDragRect] = useState(null);

  const pdfBytesRef = useRef(null);
  const pdfDocRef = useRef(null);
  const imgWrapRef = useRef(null);
  const aspectCacheRef = useRef({}); // {n: width/height} to reserve viewer space
  const pageCacheRef = useRef({}); // mirror of pageCache for stable closures
  const gestureRectRef = useRef(null); // frozen wrapper rect during a drag, avoids jitter

  // signing modal canvas
  const signCanvasRef = useRef(null);
  const isDrawingRef = useRef(false);
  const lastPtRef = useRef(null);
  const signRectRef = useRef(null); // frozen canvas rect during a stroke
  const pdfBlobRef = useRef(null); // generated signed PDF (File) for sharing

  // dragging an already-placed signature
  const sigDragRef = useRef(null);
  const sigResizeRef = useRef(null);

  // ---------- prevent iOS auto-zoom (stuck zoom on share / input focus) ----------
  useEffect(() => {
    let meta = document.querySelector('meta[name="viewport"]');
    const desired = 'width=device-width, initial-scale=1, maximum-scale=1, minimum-scale=1, user-scalable=no, viewport-fit=cover';
    const prev = meta ? meta.getAttribute('content') : null;
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'viewport';
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', desired);
    // also disable text auto-resize that can trigger zoom
    const prevAdjust = document.documentElement.style.webkitTextSizeAdjust;
    document.documentElement.style.webkitTextSizeAdjust = '100%';
    return () => {
      if (prev !== null) meta.setAttribute('content', prev);
      document.documentElement.style.webkitTextSizeAdjust = prevAdjust;
    };
  }, []);

  // ---------- load libs ----------
  useEffect(() => {
    const load = async () => {
      if (!window.pdfjsLib) {
        await new Promise((res) => {
          const s = document.createElement('script');
          s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
          s.onload = res; document.head.appendChild(s);
        });
      }
      if (window.pdfjsLib) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc =
          'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      }
      if (!window.PDFLib) {
        await new Promise((res) => {
          const s = document.createElement('script');
          s.src = 'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js';
          s.onload = res; document.head.appendChild(s);
        });
      }
    };
    load();
  }, []);

  // lock background scroll while the signing modal is open (stable, no jump)
  useEffect(() => {
    if (phase === 'sign') {
      const html = document.documentElement;
      const body = document.body;
      const prev = {
        htmlOverflow: html.style.overflow,
        bodyOverflow: body.style.overflow,
        bodyOverscroll: body.style.overscrollBehavior,
        bodyTouch: body.style.touchAction,
      };
      html.style.overflow = 'hidden';
      body.style.overflow = 'hidden';
      body.style.overscrollBehavior = 'none';
      body.style.touchAction = 'none';
      return () => {
        html.style.overflow = prev.htmlOverflow;
        body.style.overflow = prev.bodyOverflow;
        body.style.overscrollBehavior = prev.bodyOverscroll;
        body.style.touchAction = prev.bodyTouch;
      };
    }
  }, [phase]);

  // auto-dismiss success toast
  useEffect(() => {
    if (okMsg) {
      const t = setTimeout(() => setOkMsg(''), 3000);
      return () => clearTimeout(t);
    }
  }, [okMsg]);

  // Block the mobile sheet-dismiss gesture while drawing (iOS closes the page on downward swipe)
  useEffect(() => {
    const c = signCanvasRef.current;
    if (phase === 'sign' && mode === 'draw' && c) {
      const prevent = (e) => { e.preventDefault(); e.stopPropagation(); };
      c.addEventListener('touchstart', prevent, { passive: false });
      c.addEventListener('touchmove', prevent, { passive: false });
      c.addEventListener('touchend', prevent, { passive: false });
      return () => {
        c.removeEventListener('touchstart', prevent);
        c.removeEventListener('touchmove', prevent);
        c.removeEventListener('touchend', prevent);
      };
    }
  }, [phase, mode]);

  // ---------- lazy page render ----------
  const renderPage = useCallback(async (n) => {
    if (!pdfDocRef.current) return;
    if (pageCacheRef.current[n]) return; // already rendered
    try {
      const page = await pdfDocRef.current.getPage(n);
      const viewport = page.getViewport({ scale: 2 });
      aspectCacheRef.current[n] = viewport.width / viewport.height;
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvasContext: ctx, viewport }).promise;
      const url = canvas.toDataURL('image/png');
      pageCacheRef.current[n] = url;
      setPageCache((prev) => ({ ...prev, [n]: url }));
    } catch (err) {
      setErrorMsg('Impossible d\'afficher la page ' + n + ' : ' + (err && err.message ? err.message : err));
    }
  }, []);

  useEffect(() => {
    if (pdfDocRef.current) renderPage(pageNum);
  }, [pageNum, renderPage, numPages]);

  const handleUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setLoading(true);
    setErrorMsg(''); setOkMsg(''); setDownloadUrl('');
    setFileName((file.name || 'document').replace(/\.pdf$/i, '').slice(0, 60) || 'document');
    try {
      const ab = await file.arrayBuffer();
      // Keep an INDEPENDENT copy of the bytes for export (pdf.js may detach/consume its input)
      pdfBytesRef.current = new Uint8Array(ab).slice();
      let n = 0;
      while (!window.pdfjsLib && n < 40) { await new Promise(r => setTimeout(r, 100)); n++; }
      if (!window.pdfjsLib) throw new Error('La librairie PDF.js n\'a pas pu se charger (vérifie ta connexion).');
      // Give pdf.js its OWN copy so it never touches our export bytes
      const pdf = await window.pdfjsLib.getDocument({ data: new Uint8Array(pdfBytesRef.current) }).promise;
      pdfDocRef.current = pdf;
      setNumPages(pdf.numPages);
      pageCacheRef.current = {};
      aspectCacheRef.current = {};
      setPageCache({});
      setSignatures([]);
      setSelectedSigId(null);
      setPageNum(1);
      resetFrame();
      await renderPage(1);
    } catch (err) {
      setErrorMsg('Erreur au chargement du PDF : ' + err.message);
    }
    setLoading(false);
  };

  const resetFrame = () => {
    setPhase('place'); setFrame(null); setDragStart(null); setDragRect(null); setTextValue('');
  };

  // ---------- PHASE 1: place frame ----------
  const onWrapPointerDown = (e) => {
    if (phase !== 'place') return;
    if (sigDragRef.current) return; // a signature drag is starting
    const rect = imgWrapRef.current.getBoundingClientRect();
    gestureRectRef.current = rect; // freeze geometry for the whole gesture
    try { imgWrapRef.current.setPointerCapture(e.pointerId); } catch (_) {}
    setDragStart({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    setDragRect({ x: e.clientX - rect.left, y: e.clientY - rect.top, w: 0, h: 0 });
  };

  const onWrapPointerMove = (e) => {
    const rect = gestureRectRef.current || imgWrapRef.current.getBoundingClientRect();
    // resizing a placed signature via corner handle?
    if (sigResizeRef.current) {
      const d = sigResizeRef.current;
      const dxRel = (e.clientX - d.startClientX) / rect.width;
      const dyRel = (e.clientY - d.startClientY) / rect.height;
      // keep aspect ratio of the signature box
      const ratio = d.origRelW / d.origRelH;
      let nW = Math.max(0.03, Math.min(1 - d.origRelX, d.origRelW + dxRel));
      let nH = nW / ratio;
      if (d.origRelY + nH > 1) { nH = 1 - d.origRelY; nW = nH * ratio; }
      setSignatures((prev) => prev.map((s) =>
        s.id === d.id ? { ...s, relW: nW, relH: nH } : s));
      return;
    }
    // dragging a placed signature?
    if (sigDragRef.current) {
      const d = sigDragRef.current;
      const dx = (e.clientX - d.startClientX) / rect.width;
      const dy = (e.clientY - d.startClientY) / rect.height;
      setSignatures((prev) => prev.map((s) =>
        s.id === d.id ? { ...s, relX: clamp01(d.origRelX + dx, s.relW), relY: clamp01(d.origRelY + dy, s.relH) } : s));
      return;
    }
    if (phase !== 'place' || !dragStart) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    setDragRect({
      x: Math.min(dragStart.x, x), y: Math.min(dragStart.y, y),
      w: Math.abs(x - dragStart.x), h: Math.abs(y - dragStart.y),
    });
  };

  const onWrapPointerUp = (e) => {
    if (sigResizeRef.current) {
      try { imgWrapRef.current.releasePointerCapture(e.pointerId); } catch (_) {}
      sigResizeRef.current = null;
      gestureRectRef.current = null;
      return;
    }
    if (sigDragRef.current) {
      try { imgWrapRef.current.releasePointerCapture(e.pointerId); } catch (_) {}
      sigDragRef.current = null;
      gestureRectRef.current = null;
      return;
    }
    try { imgWrapRef.current.releasePointerCapture(e.pointerId); } catch (_) {}
    const rect = gestureRectRef.current || imgWrapRef.current.getBoundingClientRect();
    gestureRectRef.current = null;
    if (phase !== 'place' || !dragRect) { setDragStart(null); return; }
    if (dragRect.w < 30 || dragRect.h < 18) { setDragStart(null); setDragRect(null); return; }
    setFrame({
      relX: dragRect.x / rect.width,
      relY: dragRect.y / rect.height,
      relW: dragRect.w / rect.width,
      relH: dragRect.h / rect.height,
      aspect: dragRect.w / dragRect.h,
    });
    setDragStart(null);
    setPhase('confirmFrame');
  };

  const clamp01 = (v, size) => Math.max(0, Math.min(1 - size, v));

  // start dragging a placed signature (only in 'place' phase)
  const onSigPointerDown = (e, sig) => {
    if (phase !== 'place') return;
    e.stopPropagation();
    gestureRectRef.current = imgWrapRef.current.getBoundingClientRect();
    sigDragRef.current = {
      id: sig.id, startClientX: e.clientX, startClientY: e.clientY,
      origRelX: sig.relX, origRelY: sig.relY,
    };
    try { imgWrapRef.current.setPointerCapture(e.pointerId); } catch (_) {}
  };

  // start resizing a placed signature via its corner handle
  const onResizePointerDown = (e, sig) => {
    if (phase !== 'place') return;
    e.stopPropagation();
    gestureRectRef.current = imgWrapRef.current.getBoundingClientRect();
    sigResizeRef.current = {
      id: sig.id, startClientX: e.clientX, startClientY: e.clientY,
      origRelX: sig.relX, origRelY: sig.relY, origRelW: sig.relW, origRelH: sig.relH,
    };
    try { imgWrapRef.current.setPointerCapture(e.pointerId); } catch (_) {}
  };

  const framePx = () => {
    if (!frame || !imgWrapRef.current) return null;
    const rect = imgWrapRef.current.getBoundingClientRect();
    return {
      left: frame.relX * rect.width, top: frame.relY * rect.height,
      width: frame.relW * rect.width, height: frame.relH * rect.height,
    };
  };

  // ---------- PHASE 2 -> 3 ----------
  const validateFrame = () => {
    setPhase('sign');
    setTimeout(prepSignCanvas, 30);
  };

  // prepare hi-res signing canvas to the frame aspect ratio
  const prepSignCanvas = () => {
    const c = signCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
  };

  // ---------- PHASE 3: sign in modal (hi-res) ----------
  const DPR = 3;
  // rect frozen at pointer-down so the stroke never drifts mid-draw
  const getCanvasPos = (e) => {
    const c = signCanvasRef.current;
    const rect = signRectRef.current || c.getBoundingClientRect();
    let x = (e.clientX - rect.left) * (c.width / rect.width);
    let y = (e.clientY - rect.top) * (c.height / rect.height);
    x = Math.max(0, Math.min(c.width, x));
    y = Math.max(0, Math.min(c.height, y));
    return { x, y, scale: c.width / rect.width };
  };
  const insideRect = (e, rect) =>
    e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;

  const startSign = (e) => {
    const c = signCanvasRef.current;
    const rect = c.getBoundingClientRect();
    if (!insideRect(e, rect)) return;
    e.preventDefault();
    signRectRef.current = rect; // freeze geometry for the whole stroke
    try { c.setPointerCapture(e.pointerId); } catch (_) {}
    isDrawingRef.current = true;
    const p = getCanvasPos(e);
    lastPtRef.current = p;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.arc(p.x, p.y, 1.6 * p.scale, 0, Math.PI * 2);
    ctx.fill();
  };
  const moveSign = (e) => {
    if (!isDrawingRef.current) return;
    e.preventDefault();
    const rect = signRectRef.current;
    if (!rect || !insideRect(e, rect)) { lastPtRef.current = null; return; }
    const c = signCanvasRef.current;
    const ctx = c.getContext('2d');
    const p = getCanvasPos(e);
    if (!lastPtRef.current) { lastPtRef.current = p; return; }
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 2.4 * p.scale;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(lastPtRef.current.x, lastPtRef.current.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    lastPtRef.current = p;
  };
  const endSign = (e) => {
    if (e && e.pointerId != null && signCanvasRef.current) {
      try { signCanvasRef.current.releasePointerCapture(e.pointerId); } catch (_) {}
    }
    isDrawingRef.current = false;
    lastPtRef.current = null;
    signRectRef.current = null;
  };
  const clearSign = () => {
    const c = signCanvasRef.current;
    if (c) c.getContext('2d').clearRect(0, 0, c.width, c.height);
  };
  const isCanvasBlank = (c) => {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] !== 0) return false;
    return true;
  };

  const validateSignature = () => {
    setErrorMsg('');
    if (mode === 'draw') {
      const c = signCanvasRef.current;
      if (!c || isCanvasBlank(c)) { setErrorMsg('Le cadre est vide, signe d\'abord.'); return; }
      const png = c.toDataURL('image/png');
      setSignatures((p) => [...p, { id: Date.now(), page: pageNum, ...frame, type: 'draw', content: png }]);
    } else {
      if (!textValue.trim()) { setErrorMsg('Tape ton texte d\'abord.'); return; }
      setSignatures((p) => [...p, { id: Date.now(), page: pageNum, ...frame, type: 'text', content: textValue, fontFamily }]);
    }
    resetFrame();
  };

  const removeSig = (id) => setSignatures(signatures.filter(s => s.id !== id));

  // resize a placed signature around its center (keeps it inside the page)
  const scaleSig = (id, factor) => {
    setSignatures((prev) => prev.map((s) => {
      if (s.id !== id) return s;
      const cx = s.relX + s.relW / 2, cy = s.relY + s.relH / 2;
      let nW = Math.min(0.95, Math.max(0.03, s.relW * factor));
      let nH = Math.min(0.95, Math.max(0.02, s.relH * factor));
      let nX = Math.max(0, Math.min(1 - nW, cx - nW / 2));
      let nY = Math.max(0, Math.min(1 - nH, cy - nH / 2));
      return { ...s, relX: nX, relY: nY, relW: nW, relH: nH };
    }));
  };

  const fontMap = (name, Std) => ({
    Helvetica: Std.Helvetica, Times: Std.TimesRoman, Courier: Std.Courier,
  }[name] || Std.Helvetica);
  const cssFont = (name) => ({
    Helvetica: 'Helvetica, Arial, sans-serif', Times: 'Georgia, "Times New Roman", serif', Courier: '"Courier New", monospace',
  }[name] || 'Helvetica, Arial, sans-serif');

  // any change to signatures invalidates the previously generated file/link
  useEffect(() => {
    pdfBlobRef.current = null;
    setDownloadUrl('');
  }, [signatures]);

  // ---------- build the signed PDF (returns Uint8Array) ----------
  const buildSignedPdf = async () => {
    let n = 0;
    while (!window.PDFLib && n < 50) { await new Promise(r => setTimeout(r, 100)); n++; }
    if (!window.PDFLib) throw new Error('pdf-lib non chargée (connexion ?)');
    const { PDFDocument, rgb, StandardFonts } = window.PDFLib;
    const pdfDoc = await PDFDocument.load(pdfBytesRef.current.slice(), { ignoreEncryption: true });
    const fonts = {
      Helvetica: await pdfDoc.embedFont(StandardFonts.Helvetica),
      Times: await pdfDoc.embedFont(StandardFonts.TimesRoman),
      Courier: await pdfDoc.embedFont(StandardFonts.Courier),
    };
    const pages = pdfDoc.getPages();
    for (const sig of signatures) {
      const page = pages[sig.page - 1];
      if (!page) continue;
      const pw = page.getWidth(), ph = page.getHeight();
      const boxX = sig.relX * pw, boxTop = sig.relY * ph;
      const boxW = sig.relW * pw, boxH = sig.relH * ph;
      if (sig.type === 'draw') {
        const img = await pdfDoc.embedPng(sig.content);
        page.drawImage(img, { x: boxX, y: ph - boxTop - boxH, width: boxW, height: boxH });
      } else {
        const size = fitTextSize(boxW, boxH, sig.content);
        page.drawText(sig.content, {
          x: boxX + 2,
          y: ph - boxTop - boxH + (boxH - size) / 2 + size * 0.2,
          size, font: fonts[sig.fontFamily] || fonts.Helvetica, color: rgb(0, 0, 0),
        });
      }
    }
    return await pdfDoc.save();
  };

  const outName = () => `${fileName}_signe.pdf`;

  // build bytes + data URI + File, store them; returns the data URI
  const prepareOutput = async () => {
    const bytes = await buildSignedPdf();
    const blob = new Blob([bytes], { type: 'application/pdf' });
    pdfBlobRef.current = new File([blob], outName(), { type: 'application/pdf' });
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    const dataUri = 'data:application/pdf;base64,' + btoa(binary);
    setDownloadUrl(dataUri);

    // Render the SIGNED pdf back to images (iframes don't show PDFs on iOS)
    try {
      const imgs = [];
      const doc = await window.pdfjsLib.getDocument({ data: bytes.slice() }).promise;
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const vp = page.getViewport({ scale: 1.5 });
        const cv = document.createElement('canvas');
        cv.width = vp.width; cv.height = vp.height;
        await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
        imgs.push(cv.toDataURL('image/png'));
      }
      setPreviewImages(imgs);
    } catch (_) { setPreviewImages([]); }

    return dataUri;
  };

  // ---------- STEP 1: generate (async). No share here, to keep later taps gesture-safe ----------
  const exportPDF = async () => {
    setErrorMsg(''); setOkMsg('');
    if (!pdfBytesRef.current) { setErrorMsg('Charge d\'abord un PDF.'); return; }
    if (signatures.length === 0) { setErrorMsg('Ajoute au moins une signature avant d\'exporter.'); return; }
    setExporting(true);
    try {
      await prepareOutput();
      setPreviewUrl('open'); // open the image preview modal
      setOkMsg('✓ PDF généré. Appuie sur « Partager / Enregistrer » pour le sauvegarder.');
    } catch (err) {
      setErrorMsg('Erreur à l\'export : ' + (err && err.message ? err.message : String(err)));
    }
    setExporting(false);
  };

  // ---------- STEP 2: share — SYNCHRONOUS first await is navigator.share (iOS-safe) ----------
  const sharePDF = async () => {
    const file = pdfBlobRef.current;
    if (!file) { setErrorMsg('Appuie d\'abord sur « Exporter le PDF ».'); return; }
    if (!(navigator.canShare && navigator.canShare({ files: [file] }))) {
      setPreviewUrl('open');
      setErrorMsg('Le partage natif n\'est pas disponible ici. Utilise l\'aperçu pour enregistrer le PDF.');
      return;
    }
    try {
      await navigator.share({ files: [file], title: outName() });
      window.scrollTo(0, 0);
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      setPreviewUrl('open');
      setErrorMsg('Partage impossible (' + (err && err.message ? err.message : err) + '). Aperçu ouvert ci-dessous.');
    }
  };

  // ---------- email — share with the address in the text (Mail attaches the PDF) ----------
  const sendByEmail = async () => {
    setErrorMsg('');
    const addr = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) { setErrorMsg('Entre une adresse email valide.'); return; }
    const file = pdfBlobRef.current;
    if (!file) { setErrorMsg('Appuie d\'abord sur « Exporter le PDF ».'); return; }
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: outName(), text: 'Document signé — destinataire : ' + addr });
        setOkMsg('Choisis « Mail » : le PDF est joint. Destinataire à saisir : ' + addr);
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    setPreviewUrl('open');
    setErrorMsg('Envoi direct indisponible ici. Ouvre l\'aperçu, puis « Partager » → Mail.');
  };

  const currentImage = pageCache[pageNum];
  const pageSigs = signatures.filter(s => s.page === pageNum);
  const fpx = framePx();
  const hasPdf = numPages > 0;
  const viewerAspect = aspectCacheRef.current[pageNum];

  // preview font size for a placed text signature on the rendered page
  const fpxFontPreview = (s) => {
    const rect = imgWrapRef.current?.getBoundingClientRect();
    if (!rect) return 12;
    return fitTextSize(s.relW * rect.width, s.relH * rect.height, s.content);
  };

  // modal signing display size (keeps frame aspect, hi-res internal, fits viewport)
  const modalAspect = frame ? frame.aspect : 3;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 800;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 600;
  let dispW = Math.min(520, vw * 0.8);
  let dispH = dispW / modalAspect;
  const maxH = Math.min(360, vh * 0.45);
  if (dispH > maxH) { dispH = maxH; dispW = dispH * modalAspect; }
  const canW = Math.round(dispW * DPR), canH = Math.round(dispH * DPR);

  return (
    <div className="min-h-screen bg-slate-950 p-4 sm:p-6" style={{ touchAction: 'manipulation', WebkitTextSizeAdjust: '100%' }}>
      <div className="max-w-6xl mx-auto">
        <div className="flex items-center gap-3 mb-5">
          <div className="w-10 h-10 rounded-xl bg-indigo-600 flex items-center justify-center text-xl shadow-lg shadow-indigo-600/20">📄</div>
          <div>
            <h1 className="text-2xl font-bold text-white tracking-tight leading-none">PDF Signer</h1>
            <p className="text-slate-400 text-sm mt-0.5">Signe, place, exporte tes documents</p>
          </div>
        </div>

        {/* step bar */}
        {hasPdf && (
          <div className="flex items-center gap-2 mb-5">
            {[
              { n: 1, label: 'Placer', active: phase === 'place' || phase === 'confirmFrame' },
              { n: 2, label: 'Signer', active: phase === 'sign' },
              { n: 3, label: 'Exporter', active: !!downloadUrl },
            ].map((st, i) => (
              <React.Fragment key={st.n}>
                <div className={`flex items-center gap-2 transition-colors ${st.active ? 'text-indigo-300' : 'text-slate-500'}`}>
                  <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold transition-all ${st.active ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/30' : 'bg-slate-800 text-slate-400'}`}>{st.n}</span>
                  <span className="text-sm font-medium hidden sm:inline">{st.label}</span>
                </div>
                {i < 2 && <div className="flex-1 h-px bg-slate-800" />}
              </React.Fragment>
            ))}
          </div>
        )}

        {(errorMsg || okMsg) && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[60] w-[92%] max-w-md space-y-2">
            {errorMsg && (
              <div className="flex items-start gap-2 bg-red-600 text-white px-4 py-3 rounded-lg shadow-lg text-sm">
                <span className="font-bold">⚠</span>
                <span className="flex-1">{errorMsg}</span>
                <button onClick={() => setErrorMsg('')} className="text-red-100 hover:text-white">✕</button>
              </div>
            )}
            {okMsg && (
              <div className="flex items-start gap-2 bg-green-600 text-white px-4 py-3 rounded-lg shadow-lg text-sm">
                <span className="flex-1">{okMsg}</span>
                <button onClick={() => setOkMsg('')} className="text-green-100 hover:text-white">✕</button>
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Viewer */}
          <div className="lg:col-span-2">
            <div className="bg-slate-800/80 rounded-xl overflow-hidden border border-slate-700">
              {!hasPdf ? (
                <label className="flex items-center justify-center h-96 cursor-pointer hover:bg-slate-800/60 transition-colors group">
                  <input type="file" accept=".pdf" onChange={handleUpload} className="hidden" />
                  <div className="text-center px-6">
                    <div className="w-20 h-20 rounded-2xl bg-indigo-600/15 border border-indigo-500/30 flex items-center justify-center mx-auto mb-4 group-hover:scale-105 transition-transform">
                      <Plus className="w-9 h-9 text-indigo-400" />
                    </div>
                    <p className="text-white font-semibold text-lg">{loading ? 'Chargement…' : 'Charger un PDF'}</p>
                    <p className="text-slate-400 text-sm mt-1">Touche ici pour choisir ton document</p>
                  </div>
                </label>
              ) : (
                <div>
                  <div className="overflow-auto bg-slate-900/40 flex justify-center" style={{ maxHeight: '70vh' }}>
                  {!currentImage ? (
                    <div className="flex items-center justify-center w-full"
                      style={{ aspectRatio: viewerAspect || 0.7727 }}>
                      <div className="text-center text-slate-400">
                        <div className="w-8 h-8 border-2 border-slate-500 border-t-blue-400 rounded-full animate-spin mx-auto mb-2" />
                        <p className="text-sm">Rendu de la page {pageNum}…</p>
                      </div>
                    </div>
                  ) : (
                  <div
                    ref={imgWrapRef}
                    className="relative select-none flex-shrink-0"
                    style={{ touchAction: 'none', aspectRatio: viewerAspect || undefined, width: `${zoom * 100}%` }}
                    onPointerDown={onWrapPointerDown}
                    onPointerMove={onWrapPointerMove}
                    onPointerUp={onWrapPointerUp}
                  >
                    <img src={currentImage} alt="page" draggable={false}
                      className={`w-full block ${phase === 'place' ? 'cursor-crosshair' : ''}`} />

                    {phase === 'place' && dragRect && (
                      <div className="absolute border-2 border-dashed border-yellow-400 bg-yellow-400/15 pointer-events-none"
                        style={{ left: dragRect.x, top: dragRect.y, width: dragRect.w, height: dragRect.h }}>
                        {/* corner handles */}
                        <span className="absolute -top-1 -left-1 w-2 h-2 bg-yellow-400 rounded-sm" />
                        <span className="absolute -top-1 -right-1 w-2 h-2 bg-yellow-400 rounded-sm" />
                        <span className="absolute -bottom-1 -left-1 w-2 h-2 bg-yellow-400 rounded-sm" />
                        <span className="absolute -bottom-1 -right-1 w-2 h-2 bg-yellow-400 rounded-sm" />
                        {dragRect.w > 40 && dragRect.h > 16 && (
                          <span className="absolute -top-6 left-0 bg-yellow-400 text-slate-900 text-xs font-bold px-1.5 py-0.5 rounded">
                            {Math.round(dragRect.w)} × {Math.round(dragRect.h)}
                          </span>
                        )}
                      </div>
                    )}

                    {phase === 'confirmFrame' && fpx && (
                      <div className="absolute border-2 border-indigo-400 bg-indigo-400/15 pointer-events-none"
                        style={{ left: fpx.left, top: fpx.top, width: fpx.width, height: fpx.height }}>
                        <span className="absolute -top-1 -left-1 w-2 h-2 bg-indigo-400 rounded-sm" />
                        <span className="absolute -top-1 -right-1 w-2 h-2 bg-indigo-400 rounded-sm" />
                        <span className="absolute -bottom-1 -left-1 w-2 h-2 bg-indigo-400 rounded-sm" />
                        <span className="absolute -bottom-1 -right-1 w-2 h-2 bg-indigo-400 rounded-sm" />
                      </div>
                    )}

                    {/* placed signatures (draggable in 'place') */}
                    {pageSigs.map((s) => {
                      const selected = selectedSigId === s.id;
                      return (
                      <div key={s.id}
                        onPointerDown={(e) => { if (phase === 'place') setSelectedSigId(s.id); onSigPointerDown(e, s); }}
                        className={`absolute ${phase === 'place' ? 'cursor-move' : 'pointer-events-none'}`}
                        style={{ left: `${s.relX * 100}%`, top: `${s.relY * 100}%`, width: `${s.relW * 100}%`, height: `${s.relH * 100}%` }}>
                        {s.type === 'draw'
                          ? <img src={s.content} alt="sig" className="w-full h-full object-contain pointer-events-none" />
                          : <div className="w-full h-full flex items-center justify-center overflow-hidden pointer-events-none">
                              <span style={{ color: '#000', lineHeight: 1, fontFamily: cssFont(s.fontFamily), fontSize: `${(fpxFontPreview(s))}px`, whiteSpace: 'nowrap' }}>{s.content}</span>
                            </div>}
                        {phase === 'place' && (
                          <div className={`absolute inset-0 border rounded-sm ${selected ? 'border-indigo-400 border-2' : 'border-dashed border-indigo-400/40'}`} />
                        )}
                        {phase === 'place' && selected && (
                          <>
                            {/* resize handle: bottom-right corner */}
                            <div
                              onPointerDown={(e) => onResizePointerDown(e, s)}
                              className="absolute -right-2 -bottom-2 w-5 h-5 bg-blue-500 border-2 border-white rounded-sm cursor-nwse-resize"
                              style={{ touchAction: 'none' }}
                            />
                            <span className="absolute -top-1 -left-1 w-2.5 h-2.5 bg-indigo-400 rounded-sm" />
                            <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-indigo-400 rounded-sm" />
                            <span className="absolute -bottom-1 -left-1 w-2.5 h-2.5 bg-indigo-400 rounded-sm" />
                          </>
                        )}
                      </div>
                      );
                    })}
                  </div>
                  )}
                  </div>

                  {phase !== 'sign' && (
                    <div className="p-3 border-t border-slate-700 space-y-2">
                      {/* zoom controls */}
                      <div className="flex items-center justify-center gap-2">
                        <button onClick={() => setZoom(z => Math.max(0.4, +(z - 0.2).toFixed(2)))}
                          className="px-3 py-1 bg-slate-700 hover:bg-slate-600 rounded text-white font-bold">−</button>
                        <button onClick={() => setZoom(1)}
                          className="px-3 py-1 bg-slate-700 hover:bg-slate-600 rounded text-white text-xs">{Math.round(zoom * 100)}%</button>
                        <button onClick={() => setZoom(z => Math.min(2, +(z + 0.2).toFixed(2)))}
                          className="px-3 py-1 bg-slate-700 hover:bg-slate-600 rounded text-white font-bold">+</button>
                        <button onClick={() => setZoom(0.5)}
                          className="px-3 py-1 bg-slate-700 hover:bg-slate-600 rounded text-white text-xs">Tout voir</button>
                      </div>
                      {/* page navigation */}
                      <div className="flex items-center justify-between">
                        <button onClick={() => { setPageNum(Math.max(1, pageNum - 1)); resetFrame(); setSelectedSigId(null); }}
                          disabled={pageNum === 1}
                          className="p-2 hover:bg-slate-700 rounded disabled:opacity-40 text-white"><ChevronLeft size={20} /></button>
                        <span className="text-white text-sm">Page {pageNum} / {numPages}</span>
                        <button onClick={() => { setPageNum(Math.min(numPages, pageNum + 1)); resetFrame(); setSelectedSigId(null); }}
                          disabled={pageNum === numPages}
                          className="p-2 hover:bg-slate-700 rounded disabled:opacity-40 text-white"><ChevronRight size={20} /></button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Controls */}
          <div className="space-y-3">
            {hasPdf && (
              <>
                <label className="block bg-indigo-600 hover:bg-indigo-700 text-white p-2.5 rounded-lg cursor-pointer font-medium text-center transition text-sm">
                  <input type="file" accept=".pdf" onChange={handleUpload} className="hidden" />
                  Changer de PDF
                </label>

                {phase !== 'sign' && (
                  <div className="bg-slate-800/80 p-4 rounded-xl border border-slate-700">
                    <p className="text-white text-sm font-bold mb-2">Type</p>
                    <div className="grid grid-cols-2 gap-2">
                      <button onClick={() => setMode('draw')}
                        className={`p-2 rounded border-2 text-sm ${mode === 'draw' ? 'border-indigo-500 bg-indigo-500/20 text-indigo-300' : 'border-slate-600 text-slate-300'}`}>
                        <PenTool size={16} className="mx-auto mb-1" />Dessin
                      </button>
                      <button onClick={() => setMode('text')}
                        className={`p-2 rounded border-2 text-sm ${mode === 'text' ? 'border-indigo-500 bg-indigo-500/20 text-indigo-300' : 'border-slate-600 text-slate-300'}`}>
                        <Type size={16} className="mx-auto mb-1" />Texte
                      </button>
                    </div>
                  </div>
                )}

                {phase === 'place' && (
                  <div className="bg-slate-800/80 p-4 rounded-xl border border-slate-700 space-y-2">
                    <p className="text-slate-300 text-sm">
                      ✍️ Glisse sur le PDF pour tracer un cadre, ou ajuste une signature existante.
                    </p>
                    {numPages > 1 && (
                      <div className="flex items-center gap-2">
                        <button onClick={() => { setPageNum(Math.max(1, pageNum - 1)); resetFrame(); setSelectedSigId(null); }}
                          disabled={pageNum === 1}
                          className="flex-1 bg-slate-700 hover:bg-slate-600 disabled:opacity-40 text-white p-2 rounded text-xs flex items-center justify-center gap-1">
                          <ChevronLeft size={14} /> Page préc.
                        </button>
                        <button onClick={() => { setPageNum(Math.min(numPages, pageNum + 1)); resetFrame(); setSelectedSigId(null); }}
                          disabled={pageNum === numPages}
                          className="flex-1 bg-slate-700 hover:bg-slate-600 disabled:opacity-40 text-white p-2 rounded text-xs flex items-center justify-center gap-1">
                          Page suiv. <ChevronRight size={14} />
                        </button>
                      </div>
                    )}
                    <p className="text-slate-500 text-xs">
                      Page {pageNum} : {pageSigs.length} signature{pageSigs.length > 1 ? 's' : ''} · Total : {signatures.length} sur {new Set(signatures.map(s => s.page)).size} page(s)
                    </p>
                  </div>
                )}

                {phase === 'confirmFrame' && (
                  <div className="bg-slate-800/80 p-4 rounded-xl border border-slate-700 space-y-2">
                    <p className="text-white text-sm font-bold">Cadre OK ?</p>
                    <div className="grid grid-cols-2 gap-2">
                      <button onClick={validateFrame}
                        className="bg-green-600 hover:bg-green-700 text-white p-2 rounded text-sm font-medium flex items-center justify-center gap-1"><Check size={16} /> Valider</button>
                      <button onClick={resetFrame}
                        className="bg-red-600 hover:bg-red-700 text-white p-2 rounded text-sm font-medium flex items-center justify-center gap-1"><RotateCcw size={16} /> Refaire</button>
                    </div>
                  </div>
                )}

                <div className="bg-slate-800/80 p-4 rounded-xl border border-slate-700 max-h-44 overflow-y-auto">
                  <p className="text-white text-sm font-bold mb-2">Placées ({signatures.length})</p>
                  {signatures.length === 0 && <p className="text-slate-500 text-xs">Aucune</p>}
                  <div className="space-y-1">
                    {signatures.map((s) => (
                      <div key={s.id}
                        onClick={() => { setPageNum(s.page); setSelectedSigId(s.id); }}
                        className={`flex justify-between items-center p-2 rounded text-xs gap-2 cursor-pointer ${selectedSigId === s.id ? 'bg-indigo-600/30 border border-indigo-500/50' : 'bg-slate-700'} text-slate-300`}>
                        <span className="flex-1 truncate">Page {s.page} · {s.type === 'draw' ? '✍️' : '✏️'} {s.type === 'text' ? s.content.slice(0, 10) : ''}</span>
                        <button onClick={(e) => { e.stopPropagation(); scaleSig(s.id, 0.85); }} aria-label="Réduire" title="Réduire"
                          className="w-9 h-9 flex items-center justify-center bg-slate-600 hover:bg-slate-500 rounded-lg text-white font-bold transition-colors">−</button>
                        <button onClick={(e) => { e.stopPropagation(); scaleSig(s.id, 1.18); }} aria-label="Agrandir" title="Agrandir"
                          className="w-9 h-9 flex items-center justify-center bg-slate-600 hover:bg-slate-500 rounded-lg text-white font-bold transition-colors">+</button>
                        <button onClick={(e) => { e.stopPropagation(); removeSig(s.id); }} aria-label="Supprimer" className="w-9 h-9 flex items-center justify-center text-red-400 hover:text-red-300 hover:bg-red-500/10 rounded-lg transition-colors"><Trash2 size={16} /></button>
                      </div>
                    ))}
                  </div>
                  <p className="text-slate-500 text-xs mt-2">Touche une signature pour la sélectionner · glisse-la sur le PDF · poignée = redimensionner.</p>
                </div>

                {/* ---- Finaliser : une seule carte ---- */}
                <div className="bg-slate-800/80 p-4 rounded-xl border border-slate-700 space-y-3">
                  <p className="text-white text-sm font-bold flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-indigo-600 text-white text-xs flex items-center justify-center font-bold">3</span>
                    Finaliser
                  </p>

                  {/* primary action */}
                  <button onClick={downloadUrl ? sharePDF : exportPDF} disabled={signatures.length === 0 || exporting}
                    className="w-full bg-indigo-600 hover:bg-indigo-700 text-white p-3.5 rounded-lg font-bold flex items-center justify-center gap-2 disabled:opacity-40 transition-colors shadow-lg shadow-indigo-600/20">
                    {exporting
                      ? <><span className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" /> Génération…</>
                      : downloadUrl
                        ? <>📲 Partager / Enregistrer</>
                        : <><Download size={18} /> Générer le PDF signé</>}
                  </button>

                  {downloadUrl && (
                    <button onClick={() => setPreviewUrl('open')}
                      className="w-full bg-slate-700 hover:bg-slate-600 text-white p-2.5 rounded-lg font-medium flex items-center justify-center gap-2 transition-colors">
                      👁️ Revoir l'aperçu
                    </button>
                  )}

                  {/* email — secondary */}
                  <div className="pt-2 border-t border-slate-700/70 space-y-2">
                    <p className="text-slate-300 text-sm font-medium">Envoyer par mail</p>
                    <input type="email" value={email} inputMode="email"
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="destinataire@email.com"
                      style={{ fontSize: '16px' }}
                      className="w-full p-2.5 bg-slate-900/60 border border-slate-600 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500 transition-colors" />
                    <button onClick={sendByEmail} disabled={signatures.length === 0 || exporting}
                      className="w-full bg-slate-700 hover:bg-slate-600 text-white p-2.5 rounded-lg font-medium disabled:opacity-40 transition-colors">
                      Préparer l'email avec le PDF
                    </button>
                    <p className="text-slate-500 text-xs">Choisis « Mail » dans le partage : le PDF est joint automatiquement.</p>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* ---------- PDF PREVIEW MODAL (rendered page images — always visible on iOS) ---------- */}
      {previewUrl && (
        <div className="fixed inset-0 z-[55] bg-black/85 flex flex-col p-3">
          <div className="flex items-center justify-between mb-2">
            <span className="text-white font-semibold text-sm truncate pr-2">{outName()}</span>
            <button onClick={() => setPreviewUrl('')} className="flex-shrink-0 text-white bg-slate-700 hover:bg-slate-600 rounded-full w-8 h-8 flex items-center justify-center">
              <X size={18} />
            </button>
          </div>
          <div className="flex-1 overflow-auto bg-slate-200 rounded-lg p-2 space-y-2">
            {previewImages.length === 0 ? (
              <div className="h-full flex items-center justify-center text-slate-500 text-sm">Rendu de l'aperçu…</div>
            ) : previewImages.map((src, i) => (
              <img key={i} src={src} alt={`page ${i + 1}`} className="w-full block rounded shadow" />
            ))}
          </div>
          <div className="mt-2 space-y-2">
            <button onClick={sharePDF}
              className="w-full bg-indigo-600 hover:bg-indigo-700 text-white p-3 rounded-lg font-semibold">
              📲 Partager / Enregistrer
            </button>
            <p className="text-slate-300 text-xs text-center">
              « Partager » → Enregistrer dans Fichiers, ou Mail (le PDF est joint).
            </p>
          </div>
        </div>
      )}

      {/* ---------- SIGNING MODAL (also locks the screen) ---------- */}
      {phase === 'sign' && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4 overflow-hidden"
          style={{ touchAction: 'none', overscrollBehavior: 'none' }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="bg-slate-800 rounded-xl border border-slate-600 p-5 w-full max-w-xl max-h-[92vh] overflow-hidden">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-white font-bold flex items-center gap-2">
                {mode === 'draw' ? <PenTool size={18} /> : <Type size={18} />} Signe dans la zone
              </h2>
              <button onClick={resetFrame} className="text-slate-400 hover:text-white"><X size={20} /></button>
            </div>

            <div className="flex justify-center mb-4">
              {mode === 'draw' ? (
                <canvas
                  ref={signCanvasRef}
                  width={canW}
                  height={canH}
                  onPointerDown={startSign}
                  onPointerMove={moveSign}
                  onPointerUp={endSign}
                  onPointerCancel={endSign}
                  style={{ width: dispW, height: dispH, touchAction: 'none' }}
                  className="bg-white rounded-lg border-2 border-slate-500 cursor-crosshair"
                />
              ) : (
                <div className="w-full">
                  <input type="text" value={textValue} autoFocus
                    onChange={(e) => setTextValue(e.target.value)}
                    placeholder="Tape ton nom"
                    style={{ fontSize: '16px' }}
                    className="w-full p-3 bg-slate-700 border border-slate-600 rounded text-white placeholder-slate-500 mb-3" />
                  <div className="flex gap-2 mb-3">
                    {['Helvetica', 'Times', 'Courier'].map((f) => (
                      <button key={f} onClick={() => setFontFamily(f)}
                        style={{ fontFamily: cssFont(f) }}
                        className={`flex-1 p-2 rounded border-2 text-sm ${fontFamily === f ? 'border-indigo-500 bg-indigo-500/20 text-indigo-200' : 'border-slate-600 text-slate-300'}`}>
                        {f}
                      </button>
                    ))}
                  </div>
                  <div className="bg-white rounded-lg border-2 border-slate-500 flex items-center justify-center overflow-hidden"
                    style={{ width: dispW, height: dispH }}>
                    <span style={{ color: '#000', lineHeight: 1, whiteSpace: 'nowrap',
                      fontFamily: cssFont(fontFamily),
                      fontSize: `${fitTextSize(dispW, dispH, textValue)}px` }}>
                      {textValue || 'Aperçu'}
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <button onClick={validateSignature}
                className="bg-green-600 hover:bg-green-700 text-white p-2.5 rounded font-medium flex items-center justify-center gap-1"><Check size={16} /> Valider</button>
              <button onClick={mode === 'draw' ? clearSign : () => setTextValue('')}
                className="bg-amber-600 hover:bg-amber-700 text-white p-2.5 rounded font-medium flex items-center justify-center gap-1"><RotateCcw size={16} /> Effacer</button>
              <button onClick={resetFrame}
                className="bg-slate-600 hover:bg-slate-500 text-white p-2.5 rounded font-medium flex items-center justify-center gap-1"><X size={16} /> Annuler</button>
            </div>
            <p className="text-slate-400 text-xs mt-3 text-center">La signature remplira exactement le cadre tracé sur le PDF.</p>
          </div>
        </div>
      )}
    </div>
  );
}