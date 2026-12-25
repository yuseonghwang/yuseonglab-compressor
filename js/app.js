/* 유성랩 무제한 PDF·이미지 압축 변환기
 * 모든 처리는 이 브라우저 안에서만 이루어집니다. (서버 전송 없음)
 * 사용 라이브러리: pdf-lib (MIT), JSZip (MIT/GPLv3), pdf.js (Apache-2.0)
 */
(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var IMAGE_MIME_BY_EXT = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
  var EXT_BY_MIME = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  var MIME_LABEL = { 'image/jpeg': 'JPG', 'image/png': 'PNG', 'image/webp': 'WebP' };
  var MAX_CANVAS_PIXELS = 32000000;   // 이미지: 약 3,200만 화소까지만 그림
  var MAX_PDF_PAGE_PIXELS = 16000000; // PDF 한 쪽 이미지: 약 1,600만 화소까지만 그림

  var state = {
    imageFiles: [], // { id, file, url }
    pdfFiles: [],   // { id, name, size, bytes, pages }
    results: [],    // { id, name, blob, before, after, note, thumb, icon, downloadUrl }
    busy: false,
    seq: 0
  };

  // ---- DOM ----
  var tabImages = $('#tab-images'), tabPdf = $('#tab-pdf');
  var panelImages = $('#panel-images'), panelPdf = $('#panel-pdf');

  var imgDrop = $('#img-drop'), imgInput = $('#img-input'), imgList = $('#img-list');
  var imgQuality = $('#img-quality'), imgQualityVal = $('#img-quality-val');
  var imgMax = $('#img-max'), imgFormat = $('#img-format');
  var imgRun = $('#img-run'), imgClear = $('#img-clear');

  var pdfDrop = $('#pdf-drop'), pdfInput = $('#pdf-input'), pdfList = $('#pdf-list');
  var pdfRun = $('#pdf-run'), pdfClear = $('#pdf-clear');
  var pdfRange = $('#pdf-range'), pdfRangeHint = $('#pdf-range-hint');
  var modeCompress = $('#mode-compress'), modeMerge = $('#mode-merge'), modeSplit = $('#mode-split');
  var rasterWarning = $('#raster-warning'), rasterOpts = $('#raster-opts'), losslessNote = $('#lossless-note');
  var pdfQuality = $('#pdf-quality'), pdfQualityVal = $('#pdf-quality-val'), pdfDpi = $('#pdf-dpi');

  var progress = $('#progress'), progressFill = $('#progress-fill'), progressBar = $('#progress-bar'), progressText = $('#progress-text');
  var statusEl = $('#status');

  var resultsSection = $('#results'), resultList = $('#result-list'), resultsCount = $('#results-count'), resultsSummary = $('#results-summary');
  var zipBtn = $('#zip-btn'), resultsClear = $('#results-clear');

  // ---- 작은 도우미 ----
  function formatBytes(n) {
    if (!isFinite(n) || n < 0) return '-';
    if (n < 1024) return Math.round(n) + ' B';
    if (n < 1024 * 1024) {
      var kb = n / 1024;
      return (kb >= 100 ? Math.round(kb) : kb.toFixed(1)) + ' KB';
    }
    var mb = n / 1024 / 1024;
    return (mb >= 100 ? Math.round(mb) : mb.toFixed(2)) + ' MB';
  }
  function savePercent(before, after) {
    if (!before) return 0;
    return Math.round(((before - after) / before) * 100);
  }
  function extOf(name) {
    var m = /\.([a-z0-9]+)$/i.exec(name || '');
    return m ? m[1].toLowerCase() : '';
  }
  function baseOf(name) {
    return (name || 'file').replace(/\.[^.]+$/, '');
  }
  function guessImageMime(file) {
    if (file.type && IMAGE_MIME_BY_EXT[extOf('x.' + (EXT_BY_MIME[file.type] || ''))]) return file.type;
    return IMAGE_MIME_BY_EXT[extOf(file.name)] || '';
  }
  function stamp() {
    var d = new Date();
    var p = function (x) { return (x < 10 ? '0' : '') + x; };
    return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }
  function uniqueName(name, existing) {
    var taken = {};
    existing.forEach(function (n) { taken[n] = true; });
    if (!taken[name]) return name;
    var m = /^(.*?)(\.[^.]+)?$/.exec(name);
    var base = m[1], ext = m[2] || '';
    var i = 2;
    while (taken[base + ' (' + i + ')' + ext]) i++;
    return base + ' (' + i + ')' + ext;
  }
  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function nextFrame() {
    return new Promise(function (resolve) {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(function () { setTimeout(resolve, 0); });
      else setTimeout(resolve, 0);
    });
  }

  // ---- 공통 UI ----
  function setStatus(msg, type) {
    if (!msg) { statusEl.hidden = true; statusEl.textContent = ''; return; }
    statusEl.className = 'status ' + (type || 'info');
    statusEl.textContent = msg;
    statusEl.hidden = false;
  }
  function showProgress(frac, text) {
    progress.hidden = false;
    var pct = clamp(Math.round(frac * 100), 0, 100);
    progressFill.style.width = pct + '%';
    progressBar.setAttribute('aria-valuenow', String(pct));
    progressText.textContent = text;
  }
  function hideProgress() {
    progress.hidden = true;
    progressFill.style.width = '0%';
    progressBar.setAttribute('aria-valuenow', '0');
    progressText.textContent = '';
  }
  function setBusy(on) {
    state.busy = !!on;
    imgRun.disabled = state.busy;
    pdfRun.disabled = state.busy;
    zipBtn.disabled = state.busy || !state.results.length;
    imgClear.disabled = state.busy;
    pdfClear.disabled = state.busy;
    resultsClear.disabled = state.busy;
  }

  // ---- 탭 ----
  function selectTab(which) {
    var isImages = which === 'images';
    tabImages.classList.toggle('is-active', isImages);
    tabPdf.classList.toggle('is-active', !isImages);
    tabImages.setAttribute('aria-selected', String(isImages));
    tabPdf.setAttribute('aria-selected', String(!isImages));
    tabImages.tabIndex = isImages ? 0 : -1;
    tabPdf.tabIndex = isImages ? -1 : 0;
    panelImages.hidden = !isImages;
    panelPdf.hidden = isImages;
  }
  tabImages.addEventListener('click', function () { selectTab('images'); });
  tabPdf.addEventListener('click', function () { selectTab('pdf'); });
  [tabImages, tabPdf].forEach(function (tab) {
    tab.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        var goImages = tab === tabPdf;
        selectTab(goImages ? 'images' : 'pdf');
        (goImages ? tabImages : tabPdf).focus();
      }
    });
  });

  // ---- 파일 드롭존 ----
  function setupDrop(zone, input, onFiles) {
    zone.addEventListener('click', function (e) {
      if (e.target === input) return;
      input.click();
    });
    zone.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
    });
    input.addEventListener('change', function () {
      var files = Array.prototype.slice.call(input.files || []);
      input.value = '';
      if (files.length) onFiles(files);
    });
    var depth = 0;
    zone.addEventListener('dragenter', function (e) { e.preventDefault(); depth++; zone.classList.add('is-over'); });
    zone.addEventListener('dragover', function (e) { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
    zone.addEventListener('dragleave', function (e) { e.preventDefault(); depth = Math.max(0, depth - 1); if (!depth) zone.classList.remove('is-over'); });
    zone.addEventListener('drop', function (e) {
      e.preventDefault();
      depth = 0;
      zone.classList.remove('is-over');
      var files = Array.prototype.slice.call(e.dataTransfer ? e.dataTransfer.files : []);
      if (files.length) onFiles(files);
    });
  }
  // 파일을 브라우저 창 밖에 떨어뜨려도 페이지가 그 파일로 바뀌지 않게 함
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop', function (e) { e.preventDefault(); });

  // ===================== 이미지 =====================
  function addImageFiles(files) {
    var rejected = [];
    files.forEach(function (file) {
      var mime = guessImageMime(file);
      if (!mime) { rejected.push(file.name); return; }
      state.imageFiles.push({ id: 'i' + (++state.seq), file: file, url: URL.createObjectURL(file) });
    });
    renderImageList();
    if (rejected.length) {
      setStatus('이미지(JPG·PNG·WebP)가 아니라서 건너뛴 파일: ' + rejected.slice(0, 3).join(', ') + (rejected.length > 3 ? ' 외 ' + (rejected.length - 3) + '개' : ''), 'error');
    } else {
      setStatus('');
    }
  }

  function renderImageList() {
    imgList.textContent = '';
    state.imageFiles.forEach(function (entry) {
      var li = document.createElement('li');
      li.className = 'file-row';
      var img = document.createElement('img');
      img.className = 'file-thumb';
      img.src = entry.url;
      img.alt = '';
      var meta = document.createElement('div');
      meta.className = 'file-meta';
      var name = document.createElement('span');
      name.className = 'file-name';
      name.textContent = entry.file.name;
      var sub = document.createElement('span');
      sub.className = 'file-sub';
      sub.textContent = formatBytes(entry.file.size);
      meta.appendChild(name); meta.appendChild(sub);
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'icon-btn danger';
      del.textContent = '✕';
      del.setAttribute('aria-label', entry.file.name + ' 빼기');
      del.addEventListener('click', function () {
        URL.revokeObjectURL(entry.url);
        state.imageFiles = state.imageFiles.filter(function (x) { return x !== entry; });
        renderImageList();
      });
      li.appendChild(img); li.appendChild(meta); li.appendChild(del);
      imgList.appendChild(li);
    });
  }

  function clearImageFiles() {
    state.imageFiles.forEach(function (e) { URL.revokeObjectURL(e.url); });
    state.imageFiles = [];
    renderImageList();
    setStatus('');
  }

  async function decodeImage(file) {
    if (typeof createImageBitmap === 'function') {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { /* 다음 방법 시도 */ }
      try { return await createImageBitmap(file); } catch (e) { /* 다음 방법 시도 */ }
    }
    var url = URL.createObjectURL(file);
    try {
      return await new Promise(function (resolve, reject) {
        var im = new Image();
        im.onload = function () { setTimeout(function () { URL.revokeObjectURL(url); }, 5000); resolve(im); };
        im.onerror = function () { URL.revokeObjectURL(url); reject(new Error('이미지를 읽을 수 없어요')); };
        im.src = url;
      });
    } catch (e) {
      URL.revokeObjectURL(url);
      throw e;
    }
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise(function (resolve) {
      try { canvas.toBlob(function (b) { resolve(b); }, type, quality); }
      catch (e) { resolve(null); }
    });
  }

  async function compressImage(file, opts) {
    var srcMime = guessImageMime(file);
    var bitmap = await decodeImage(file);
    var sw = bitmap.width || bitmap.naturalWidth;
    var sh = bitmap.height || bitmap.naturalHeight;
    if (!sw || !sh) throw new Error('이미지 크기를 읽지 못했어요');

    var tw = sw, th = sh;
    var notes = [];
    if (opts.maxEdge > 0 && Math.max(sw, sh) > opts.maxEdge) {
      var r = opts.maxEdge / Math.max(sw, sh);
      tw = Math.max(1, Math.round(sw * r));
      th = Math.max(1, Math.round(sh * r));
    }
    if (tw * th > MAX_CANVAS_PIXELS) {
      var f = Math.sqrt(MAX_CANVAS_PIXELS / (tw * th));
      tw = Math.max(1, Math.round(tw * f));
      th = Math.max(1, Math.round(th * f));
      notes.push('원본이 너무 커서 기기 부담을 줄이려고 크기를 줄였어요.');
    }

    var outMime = opts.fmt === 'original' ? (srcMime || 'image/jpeg') : opts.fmt;
    var canvas = document.createElement('canvas');
    canvas.width = tw; canvas.height = th;
    var ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (outMime === 'image/jpeg') { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, tw, th); }
    ctx.drawImage(bitmap, 0, 0, tw, th);
    if (bitmap.close) { try { bitmap.close(); } catch (e) { /* 무시 */ } }

    var blob = await canvasToBlob(canvas, outMime, outMime === 'image/png' ? undefined : opts.quality);
    canvas.width = 0; canvas.height = 0;
    if (!blob) throw new Error('이 형식으로 저장하지 못했어요');

    var actualMime = blob.type || outMime;
    if (actualMime !== outMime) {
      notes.push('이 브라우저는 ' + (MIME_LABEL[outMime] || outMime) + ' 저장을 지원하지 않아 ' + (MIME_LABEL[actualMime] || '다른 형식') + '로 저장했어요.');
    }
    if (actualMime === 'image/png') {
      notes.push('PNG는 무손실 형식이라 용량이 잘 줄지 않아요. JPG·WebP를 고르면 더 작아져요.');
    }
    if (blob.size >= file.size) {
      notes.push('원본보다 커졌어요. 원본을 그대로 쓰는 게 좋아요.');
    }

    var ext = EXT_BY_MIME[actualMime] || 'jpg';
    return {
      name: baseOf(file.name) + '_압축.' + ext,
      blob: blob,
      before: file.size,
      after: blob.size,
      note: notes.join(' '),
      thumb: URL.createObjectURL(blob),
      icon: '🖼️'
    };
  }

  async function runImages() {
    if (state.busy) return;
    if (!state.imageFiles.length) { setStatus('먼저 이미지를 고르거나 끌어다 놓아 주세요.', 'info'); return; }
    var quality = clamp(Number(imgQuality.value), 10, 100) / 100;
    var maxEdge = Number(imgMax.value) || 0;
    var fmt = imgFormat.value;
    var total = state.imageFiles.length;
    var skipped = [];
    var done = 0;
    setBusy(true);
    setStatus('');
    try {
      for (var i = 0; i < total; i++) {
        var entry = state.imageFiles[i];
        showProgress(i / total, '이미지 ' + (i + 1) + '/' + total + ' 처리 중 · ' + entry.file.name);
        await nextFrame();
        try {
          var out = await compressImage(entry.file, { quality: quality, maxEdge: maxEdge, fmt: fmt });
          addResult(out);
          done++;
        } catch (err) {
          skipped.push(entry.file.name + ': ' + (err && err.message ? err.message : '처리하지 못했어요'));
        }
        showProgress((i + 1) / total, '이미지 ' + (i + 1) + '/' + total + ' 처리 중 · ' + entry.file.name);
        await nextFrame();
      }
    } finally {
      setBusy(false);
      hideProgress();
    }
    if (skipped.length) {
      setStatus('처리한 이미지 ' + done + '장 · 건너뛴 파일 ' + skipped.length + '개 — ' + skipped.slice(0, 3).join(' / ') + (skipped.length > 3 ? ' 외' : ''), 'error');
    } else {
      setStatus('이미지 ' + done + '장을 처리했어요. 아래 결과에서 저장하세요.', 'info');
    }
    if (state.results.length) resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ===================== PDF =====================
  async function addPdfFiles(files) {
    var pdfs = files.filter(function (f) { return f.type === 'application/pdf' || /\.pdf$/i.test(f.name); });
    var rejected = files.filter(function (f) { return pdfs.indexOf(f) === -1; });
    var errors = [];
    for (var i = 0; i < pdfs.length; i++) {
      var file = pdfs[i];
      try {
        var bytes = new Uint8Array(await file.arrayBuffer());
        var doc = await PDFLib.PDFDocument.load(bytes.slice(), { updateMetadata: false });
        var pages = doc.getPageCount();
        if (!pages) throw new Error('페이지가 없어요');
        state.pdfFiles.push({ id: 'p' + (++state.seq), name: file.name, size: file.size, bytes: bytes, pages: pages });
      } catch (err) {
        var msg = String((err && (err.message || err.name)) || err);
        errors.push(file.name + ': ' + (/encrypt|암호/i.test(msg) ? '암호가 걸린 PDF라 열 수 없어요. 암호를 푼 파일을 넣어 주세요.' : 'PDF를 읽을 수 없어요.'));
      }
    }
    renderPdfList();
    var msgs = errors.slice();
    if (rejected.length) msgs.push('PDF가 아니라서 건너뜀: ' + rejected.slice(0, 3).map(function (f) { return f.name; }).join(', ') + (rejected.length > 3 ? ' 외' : ''));
    setStatus(msgs.join(' / '), msgs.length ? 'error' : '');
  }

  function renderPdfList() {
    pdfList.textContent = '';
    state.pdfFiles.forEach(function (entry, idx) {
      var li = document.createElement('li');
      li.className = 'file-row';

      var ico = document.createElement('div');
      ico.className = 'file-thumb placeholder';
      ico.setAttribute('aria-hidden', 'true');
      ico.textContent = '📄';

      var meta = document.createElement('div');
      meta.className = 'file-meta';
      var name = document.createElement('span');
      name.className = 'file-name';
      name.textContent = (idx + 1) + '. ' + entry.name;
      var sub = document.createElement('span');
      sub.className = 'file-sub';
      sub.textContent = formatBytes(entry.size) + ' · ' + entry.pages + '쪽';
      meta.appendChild(name); meta.appendChild(sub);

      var up = document.createElement('button');
      up.type = 'button'; up.className = 'icon-btn'; up.textContent = '▲';
      up.setAttribute('aria-label', entry.name + ' 위로 옮기기');
      up.disabled = idx === 0;
      up.addEventListener('click', function () { movePdf(idx, -1); });

      var down = document.createElement('button');
      down.type = 'button'; down.className = 'icon-btn'; down.textContent = '▼';
      down.setAttribute('aria-label', entry.name + ' 아래로 옮기기');
      down.disabled = idx === state.pdfFiles.length - 1;
      down.addEventListener('click', function () { movePdf(idx, 1); });

      var del = document.createElement('button');
      del.type = 'button'; del.className = 'icon-btn danger'; del.textContent = '✕';
      del.setAttribute('aria-label', entry.name + ' 빼기');
      del.addEventListener('click', function () {
        state.pdfFiles.splice(idx, 1);
        renderPdfList();
      });

      li.appendChild(ico); li.appendChild(meta); li.appendChild(up); li.appendChild(down); li.appendChild(del);
      pdfList.appendChild(li);
    });

    if (state.pdfFiles.length) {
      pdfRangeHint.textContent = '나누기는 목록의 1번 PDF(' + state.pdfFiles[0].pages + '쪽)만 사용해요. 페이지 번호는 1~' + state.pdfFiles[0].pages + '까지 쓸 수 있어요.';
    } else {
      pdfRangeHint.textContent = '첫 번째 PDF의 페이지를 기준으로 해요. 범위는 쉼표로 구분해요.';
    }
  }
  function movePdf(idx, dir) {
    var to = idx + dir;
    if (to < 0 || to >= state.pdfFiles.length) return;
    var tmp = state.pdfFiles[idx];
    state.pdfFiles[idx] = state.pdfFiles[to];
    state.pdfFiles[to] = tmp;
    renderPdfList();
  }
  function clearPdfFiles() {
    state.pdfFiles = [];
    renderPdfList();
    setStatus('');
  }

  function pdfMode() {
    var el = document.querySelector('input[name="pdf-mode"]:checked');
    return el ? el.value : 'compress';
  }
  function pdfCompMethod() {
    var el = document.querySelector('input[name="pdf-comp"]:checked');
    return el ? el.value : 'raster';
  }
  function updatePdfUi() {
    var mode = pdfMode();
    modeCompress.hidden = mode !== 'compress';
    modeMerge.hidden = mode !== 'merge';
    modeSplit.hidden = mode !== 'split';
    if (mode === 'compress') {
      var lossless = pdfCompMethod() === 'lossless';
      rasterOpts.hidden = lossless;
      rasterWarning.hidden = lossless;
      losslessNote.hidden = !lossless;
      pdfRun.textContent = 'PDF 용량 줄이기 시작';
    } else if (mode === 'merge') {
      pdfRun.textContent = 'PDF 합치기 시작';
    } else {
      pdfRun.textContent = 'PDF 나누기 시작';
    }
  }
  $$('input[name="pdf-mode"]').forEach(function (r) { r.addEventListener('change', function () { setStatus(''); updatePdfUi(); }); });
  $$('input[name="pdf-comp"]').forEach(function (r) { r.addEventListener('change', function () { setStatus(''); updatePdfUi(); }); });

  function ensurePdfJs() {
    if (window.pdfjsLib) {
      if (!window.pdfjsLib.__ylWorkerSet) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('assets/vendor/pdfjs/pdf.worker.min.js', document.baseURI).href;
        window.pdfjsLib.__ylWorkerSet = true;
      }
      return true;
    }
    return false;
  }

  function parsePageRange(text, maxPages) {
    var raw = String(text || '').trim();
    if (!raw) throw new Error('꺼낼 페이지 번호를 입력해 주세요. 예: 1-3, 5');
    var parts = raw.split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean);
    if (!parts.length) throw new Error('꺼낼 페이지 번호를 입력해 주세요. 예: 1-3, 5');
    var nums = [];
    var seen = {};
    for (var i = 0; i < parts.length; i++) {
      var m = /^(\d+)\s*(?:[-~]\s*(\d+))?$/.exec(parts[i]);
      if (!m) throw new Error('‘' + parts[i] + '’를 알아보지 못했어요. 예: 1-3, 5');
      var a = Number(m[1]);
      var b = m[2] ? Number(m[2]) : a;
      if (a > b) { var t = a; a = b; b = t; }
      if (a < 1 || b > maxPages) throw new Error('페이지 번호는 1부터 ' + maxPages + '까지 쓸 수 있어요.');
      for (var p = a; p <= b; p++) {
        if (!seen[p]) { seen[p] = true; nums.push(p - 1); }
      }
    }
    if (!nums.length) throw new Error('꺼낼 페이지가 없어요.');
    return nums;
  }

  async function pdfLosslessCompress(entry) {
    var doc = await PDFLib.PDFDocument.load(entry.bytes.slice(), { updateMetadata: false });
    var out = await doc.save({ useObjectStreams: true });
    var note = '';
    var bytes;
    if (out.length < entry.bytes.length) {
      bytes = out;
    } else {
      bytes = entry.bytes;
      note = '이미 정리된 PDF라 더 작게 만들지 못해 원본을 그대로 담았어요.';
    }
    var blob = new Blob([bytes], { type: 'application/pdf' });
    return {
      name: baseOf(entry.name) + '_압축.pdf',
      blob: blob,
      before: entry.size,
      after: blob.size,
      note: note,
      thumb: null,
      icon: '📄'
    };
  }

  async function pdfRasterCompress(entry, opts) {
    if (!ensurePdfJs()) throw new Error('PDF를 그리는 프로그램을 불러오지 못했어요.');
    var doc = await window.pdfjsLib.getDocument({ data: entry.bytes.slice(), isEvalSupported: false }).promise;
    try {
      var out = await PDFLib.PDFDocument.create();
      var pageCount = doc.numPages;
      for (var p = 1; p <= pageCount; p++) {
        opts.onPage(p, pageCount);
        await nextFrame();
        var page = await doc.getPage(p);
        var baseVp = page.getViewport({ scale: 1 });
        var scale = opts.dpi / 72;
        var vp = page.getViewport({ scale: scale });
        if (vp.width * vp.height > MAX_PDF_PAGE_PIXELS) {
          var f = Math.sqrt(MAX_PDF_PAGE_PIXELS / (vp.width * vp.height));
          scale *= f;
          vp = page.getViewport({ scale: scale });
        }
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        var blob = await canvasToBlob(canvas, 'image/jpeg', opts.quality);
        canvas.width = 0; canvas.height = 0;
        if (!blob) throw new Error('페이지를 이미지로 만들지 못했어요.');
        var jpgBytes = new Uint8Array(await blob.arrayBuffer());
        var img = await out.embedJpg(jpgBytes);
        var pg = out.addPage([baseVp.width, baseVp.height]);
        pg.drawImage(img, { x: 0, y: 0, width: baseVp.width, height: baseVp.height });
        page.cleanup();
      }
      var saved = await out.save({ useObjectStreams: true });
      if (saved.length >= entry.bytes.length) {
        // 다시 만든 쪽이 더 크면 원본을 그대로 결과로 드림 (글자도 그대로 남음)
        return {
          name: baseOf(entry.name) + '_압축.pdf',
          blob: new Blob([entry.bytes], { type: 'application/pdf' }),
          before: entry.size,
          after: entry.size,
          note: '이 PDF는 이미지로 다시 만들어도 더 작아지지 않아 원본을 그대로 담았어요.',
          thumb: null,
          icon: '📄'
        };
      }
      var outBlob = new Blob([saved], { type: 'application/pdf' });
      return {
        name: baseOf(entry.name) + '_압축.pdf',
        blob: outBlob,
        before: entry.size,
        after: outBlob.size,
        note: '페이지를 이미지로 다시 만든 PDF라 글자 선택·복사는 되지 않아요.',
        thumb: null,
        icon: '📄'
      };
    } finally {
      try { await doc.destroy(); } catch (e) { /* 무시 */ }
    }
  }

  async function pdfMerge(list) {
    var out = await PDFLib.PDFDocument.create();
    var before = 0;
    for (var i = 0; i < list.length; i++) {
      var doc = await PDFLib.PDFDocument.load(list[i].bytes.slice(), { updateMetadata: false });
      var pages = await out.copyPages(doc, doc.getPageIndices());
      pages.forEach(function (pg) { out.addPage(pg); });
      before += list[i].size;
    }
    var saved = await out.save({ useObjectStreams: true });
    var blob = new Blob([saved], { type: 'application/pdf' });
    return {
      name: baseOf(list[0].name) + '_합친파일.pdf',
      blob: blob,
      before: before,
      after: blob.size,
      note: list.length + '개 PDF를 순서대로 합쳤어요.',
      thumb: null,
      icon: '📄'
    };
  }

  async function pdfExtract(entry, pageIdxList, label) {
    var doc = await PDFLib.PDFDocument.load(entry.bytes.slice(), { updateMetadata: false });
    var out = await PDFLib.PDFDocument.create();
    var pages = await out.copyPages(doc, pageIdxList);
    pages.forEach(function (pg) { out.addPage(pg); });
    var saved = await out.save({ useObjectStreams: true });
    var blob = new Blob([saved], { type: 'application/pdf' });
    var clean = String(label || '').replace(/[^0-9,\-]/g, '').slice(0, 24) || '선택';
    return {
      name: baseOf(entry.name) + '_p' + clean + '.pdf',
      blob: blob,
      before: entry.size,
      after: blob.size,
      note: pageIdxList.length + '쪽을 꺼냈어요. (원본 ' + entry.pages + '쪽)',
      thumb: null,
      icon: '📄'
    };
  }

  async function runPdf() {
    if (state.busy) return;
    if (!state.pdfFiles.length) { setStatus('먼저 PDF 파일을 고르거나 끌어다 놓아 주세요.', 'info'); return; }
    var mode = pdfMode();
    var errors = [];
    var done = 0;

    // 미리 검증
    if (mode === 'merge' && state.pdfFiles.length < 2) {
      setStatus('PDF 합치기는 PDF를 2개 이상 올려야 할 수 있어요.', 'info');
      return;
    }
    var splitIndices = null;
    var splitEntry = null;
    if (mode === 'split') {
      splitEntry = state.pdfFiles[0];
      try { splitIndices = parsePageRange(pdfRange.value, splitEntry.pages); }
      catch (e) { setStatus(e.message, 'error'); pdfRange.focus(); return; }
    }

    setBusy(true);
    setStatus('');
    try {
      if (mode === 'compress') {
        var method = pdfCompMethod();
        var quality = clamp(Number(pdfQuality.value), 40, 95) / 100;
        var dpi = Number(pdfDpi.value) || 110;
        var total = state.pdfFiles.length;
        for (var i = 0; i < total; i++) {
          var entry = state.pdfFiles[i];
          try {
            var res;
            if (method === 'raster') {
              res = await pdfRasterCompress(entry, {
                quality: quality, dpi: dpi,
                onPage: function (p, n) {
                  var baseFrac = (i + (p - 1) / n) / total;
                  showProgress(baseFrac, 'PDF ' + (i + 1) + '/' + total + ' · ' + entry.name + ' — ' + p + '/' + n + '쪽 그리는 중');
                }
              });
            } else {
              showProgress(i / total, 'PDF ' + (i + 1) + '/' + total + ' · ' + entry.name + ' 정리 중');
              await nextFrame();
              res = await pdfLosslessCompress(entry);
            }
            addResult(res);
            done++;
          } catch (err) {
            var msg = String((err && (err.message || err.name)) || err);
            if (/password/i.test(msg) || /encrypt/i.test(msg)) msg = '암호가 걸린 PDF라 열 수 없어요.';
            errors.push(entry.name + ': ' + msg);
          }
          showProgress((i + 1) / total, 'PDF ' + (i + 1) + '/' + total + ' 처리 완료');
          await nextFrame();
        }
      } else if (mode === 'merge') {
        showProgress(0.2, 'PDF ' + state.pdfFiles.length + '개를 합치는 중…');
        await nextFrame();
        var merged = await pdfMerge(state.pdfFiles);
        addResult(merged);
        done = 1;
        showProgress(1, 'PDF 합치기 완료');
      } else {
        showProgress(0.3, splitEntry.name + '에서 ' + splitIndices.length + '쪽을 꺼내는 중…');
        await nextFrame();
        var extracted = await pdfExtract(splitEntry, splitIndices, pdfRange.value);
        addResult(extracted);
        done = 1;
        showProgress(1, 'PDF 나누기 완료');
      }
    } catch (err) {
      errors.push((err && err.message) ? err.message : '처리하지 못했어요');
    } finally {
      setBusy(false);
      hideProgress();
    }

    if (errors.length) setStatus('실패한 파일이 있어요 — ' + errors.slice(0, 3).join(' / ') + (errors.length > 3 ? ' 외' : ''), 'error');
    else if (done) setStatus('PDF ' + done + '개를 처리했어요. 아래 결과에서 저장하세요.', 'info');
    if (state.results.length) resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ===================== 결과 =====================
  function addResult(r) {
    r.id = 'r' + (++state.seq);
    r.name = uniqueName(r.name, state.results.map(function (x) { return x.name; }));
    r.downloadUrl = URL.createObjectURL(r.blob);
    state.results.push(r);
    renderResults();
  }

  function renderResults() {
    var list = state.results;
    resultList.textContent = '';
    if (!list.length) {
      resultsSection.hidden = true;
      zipBtn.disabled = true;
      return;
    }
    resultsSection.hidden = false;
    var totalBefore = 0, totalAfter = 0;
    list.forEach(function (r) { totalBefore += r.before; totalAfter += r.after; });

    resultsCount.textContent = String(list.length);
    var overall = savePercent(totalBefore, totalAfter);
    var overallText = overall >= 0 ? overall + '% 줄었어요' : Math.abs(overall) + '% 늘었어요';
    resultsSummary.textContent = '원본 ' + formatBytes(totalBefore) + ' → 결과 ' + formatBytes(totalAfter) + ' · 전체 ' + overallText;

    list.forEach(function (r) {
      var li = document.createElement('li');
      li.className = 'result' + (r.thumb ? '' : ' result-file');

      if (r.thumb) {
        var img = document.createElement('img');
        img.className = 'result-thumb';
        img.src = r.thumb;
        img.alt = r.name + ' 미리보기';
        li.appendChild(img);
      } else {
        var ph = document.createElement('div');
        ph.className = 'result-thumb';
        ph.setAttribute('aria-hidden', 'true');
        ph.textContent = r.icon || '📄';
        li.appendChild(ph);
      }

      var body = document.createElement('div');
      body.className = 'result-body';

      var top = document.createElement('div');
      top.className = 'result-top';
      var nm = document.createElement('span');
      nm.className = 'result-name';
      nm.textContent = r.name;
      top.appendChild(nm);

      var pct = savePercent(r.before, r.after);
      var badge = document.createElement('span');
      badge.className = 'save' + (pct < 0 ? ' minus' : '');
      badge.textContent = pct >= 0 ? pct + '% 절감' : Math.abs(pct) + '% 커짐';
      top.appendChild(badge);
      body.appendChild(top);

      var sizes = document.createElement('span');
      sizes.className = 'result-sizes';
      sizes.appendChild(document.createTextNode('원본 ' + formatBytes(r.before) + ' → 결과 '));
      var strong = document.createElement('strong');
      strong.textContent = formatBytes(r.after);
      sizes.appendChild(strong);
      body.appendChild(sizes);

      if (r.note) {
        var note = document.createElement('span');
        note.className = 'result-note';
        note.textContent = r.note;
        body.appendChild(note);
      }

      var acts = document.createElement('div');
      acts.className = 'result-actions';
      var a = document.createElement('a');
      a.className = 'btn primary small';
      a.href = r.downloadUrl;
      a.download = r.name;
      a.textContent = '⬇ 다운로드';
      acts.appendChild(a);
      body.appendChild(acts);

      li.appendChild(body);
      resultList.appendChild(li);
    });

    zipBtn.disabled = state.busy;
  }

  function clearResults() {
    state.results.forEach(function (r) {
      try { URL.revokeObjectURL(r.downloadUrl); } catch (e) { /* 무시 */ }
      if (r.thumb) { try { URL.revokeObjectURL(r.thumb); } catch (e) { /* 무시 */ } }
    });
    state.results = [];
    renderResults();
  }

  function triggerDownload(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 30000);
  }

  async function downloadZip() {
    if (state.busy || !state.results.length) return;
    if (typeof JSZip === 'undefined') { setStatus('ZIP 프로그램을 불러오지 못했어요. 결과를 하나씩 다운로드해 주세요.', 'error'); return; }
    setBusy(true);
    try {
      var zip = new JSZip();
      var used = [];
      state.results.forEach(function (r) {
        var nm = uniqueName(r.name, used);
        used.push(nm);
        zip.file(nm, r.blob);
      });
      showProgress(0.3, 'ZIP 파일을 만드는 중…');
      await nextFrame();
      var blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
      showProgress(1, 'ZIP 파일 완성');
      triggerDownload(blob, '유성랩_압축결과_' + stamp() + '.zip');
    } catch (err) {
      setStatus('ZIP 파일을 만들지 못했어요: ' + ((err && err.message) || err), 'error');
    } finally {
      hideProgress();
      setBusy(false);
    }
  }

  // ===================== 이벤트 연결 =====================
  setupDrop(imgDrop, imgInput, addImageFiles);
  setupDrop(pdfDrop, pdfInput, addPdfFiles);

  imgQuality.addEventListener('input', function () { imgQualityVal.textContent = imgQuality.value; });
  pdfQuality.addEventListener('input', function () { pdfQualityVal.textContent = pdfQuality.value; });

  imgRun.addEventListener('click', runImages);
  imgClear.addEventListener('click', clearImageFiles);
  pdfRun.addEventListener('click', runPdf);
  pdfClear.addEventListener('click', clearPdfFiles);
  zipBtn.addEventListener('click', downloadZip);
  resultsClear.addEventListener('click', clearResults);

  updatePdfUi();
  renderResults();
})();
