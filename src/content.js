(function initCodeTantraPdfButton() {
  const core = globalThis.CodeTantraPdfCore;
  const ROOT_ID = 'codetantra-pdf-downloader-root';
  const STYLE_ID = 'codetantra-pdf-downloader-style';
  const PAGE_MESSAGE_IN = 'CT_PDF_EXTENSION';
  const PAGE_MESSAGE_OUT = 'CT_PDF_PAGE_EXPORTER';
  let statusTimer = 0;
  let statusHoldUntil = 0;
  let pageExporterPromise = null;
  let requestCounter = 0;

  if (!core || document.getElementById(ROOT_ID)) {
    return;
  }

  function isResultPage() {
    return /\/secure\/tests\/mr\.jsp$/i.test(location.pathname);
  }

  function getPerformanceEntries() {
    try {
      if (performance.setResourceTimingBufferSize) {
        performance.setResourceTimingBufferSize(1000);
      }
      return performance.getEntriesByType('resource');
    } catch (_error) {
      return [];
    }
  }

  function getResultTitle() {
    const headings = Array.from(document.querySelectorAll('h5, h4, h3'));
    const titleSpan = headings
      .flatMap((heading) => Array.from(heading.querySelectorAll('span')))
      .find((span) => /\[#?\d+\]/.test(span.textContent));

    if (titleSpan) {
      return titleSpan.textContent.trim().replace(/\s+/g, ' ');
    }

    return (
      headings
        .map((heading) => heading.textContent.trim().split(/\n+/)[0].replace(/\s+/g, ' '))
        .find((heading) => /\[#?\d+\]/.test(heading)) ||
      document.title ||
      'CodeTantra'
    );
  }

  function normalizeOptionLabel(option) {
    return option ? option.textContent.trim().replace(/\s+/g, ' ') : '';
  }

  function getResponseOption(kind) {
    const options = Array.from(document.querySelectorAll('select option'));

    if (kind === 'annotated') {
      return options.find((option) => /annotated\s+response/i.test(normalizeOptionLabel(option))) || null;
    }

    return (
      options.find((option) => /original\s+response/i.test(normalizeOptionLabel(option))) ||
      options.find((option) => option.value === 'default') ||
      document.querySelector('select option:checked')
    );
  }

  function getDownloadState(kind) {
    const option = getResponseOption(kind);
    const isAnnotated = kind === 'annotated';

    return core.buildDownloadState({
      entries: getPerformanceEntries(),
      pageUrl: location.href,
      title: getResultTitle(),
      responseLabel: normalizeOptionLabel(option) || (isAnnotated ? 'Annotated Response' : 'Original Response'),
      downloadMode: isAnnotated ? 'annotated' : 'source',
      hasAnnotations: isAnnotated ? Boolean(option && option.value && option.value !== 'default') : false,
    });
  }

  function getQuestionGroups() {
    return Array.from(document.querySelectorAll('.viewAnswerBtn')).map((button) => {
      const target = button.dataset.target ? document.querySelector(button.dataset.target) : null;

      return {
        qno: button.dataset.qno || '',
        images: target
          ? Array.from(target.querySelectorAll('img')).map((image) => ({
              src: image.currentSrc || image.src,
              width: image.naturalWidth || image.width,
              height: image.naturalHeight || image.height,
            }))
          : [],
      };
    });
  }

  function getQuestionPaperState() {
    const images = core.collectQuestionImages(getQuestionGroups());

    if (images.length === 0) {
      return {
        ok: false,
        message: 'No question images were found on this result page.',
      };
    }

    return {
      ok: true,
      images,
      filename: core.buildQuestionPaperFilename({
        pageUrl: location.href,
        title: getResultTitle(),
      }),
    };
  }

  function setStatus(root, message, tone) {
    const status = root.querySelector('[data-ct-pdf-status]');
    status.textContent = message;
    status.dataset.tone = tone || 'idle';
  }

  function sendDownloadRequest(state) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(
        {
          type: 'CT_DOWNLOAD_PDF',
          url: state.url,
          filename: state.filename,
        },
        (response) => {
          const error = chrome.runtime.lastError;

          if (error) {
            resolve({ ok: false, error: error.message });
            return;
          }

          resolve(response || { ok: false, error: 'No response from extension background.' });
        }
      );
    });
  }

  function fetchImageDataUrl(src) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(
        {
          type: 'CT_FETCH_IMAGE_DATA_URL',
          url: src,
        },
        (response) => {
          const error = chrome.runtime.lastError;

          if (error) {
            resolve({ ok: false, error: error.message });
            return;
          }

          resolve(response || { ok: false, error: 'No response from extension background.' });
        }
      );
    });
  }

  function ensurePageExporter() {
    if (pageExporterPromise) {
      return pageExporterPromise;
    }

    pageExporterPromise = new Promise((resolve, reject) => {
      let settled = false;

      function finish() {
        if (settled) {
          return;
        }

        settled = true;
        window.clearTimeout(timeout);
        window.removeEventListener('message', onMessage);
        resolve();
      }

      function onMessage(event) {
        const message = event.data;

        if (event.source !== window || !message || message.source !== PAGE_MESSAGE_OUT || message.type !== 'READY') {
          return;
        }

        finish();
      }

      window.addEventListener('message', onMessage);
      window.postMessage({ source: PAGE_MESSAGE_IN, type: 'PING' }, '*');

      const timeout = window.setTimeout(() => {
        if (settled) {
          return;
        }

        settled = true;
        window.removeEventListener('message', onMessage);
        reject(new Error('Annotated export helper did not load. Reload the result page and try again.'));
      }, 15000);
    });

    return pageExporterPromise;
  }

  function requestAnnotatedRender(evalId, onProgress) {
    const requestId = `ct-pdf-${Date.now()}-${requestCounter++}`;

    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        window.removeEventListener('message', onMessage);
        reject(new Error('Annotated export timed out.'));
      }, 120000);

      function onMessage(event) {
        const message = event.data;

        if (event.source !== window || !message || message.source !== PAGE_MESSAGE_OUT || message.requestId !== requestId) {
          return;
        }

        if (message.type === 'PROGRESS') {
          onProgress(message.message);
          return;
        }

        window.clearTimeout(timeout);
        window.removeEventListener('message', onMessage);

        if (message.type === 'ERROR') {
          reject(new Error(message.message || 'Annotated export failed.'));
          return;
        }

        if (message.type === 'COMPLETE') {
          if (message.pages && message.pages.length) {
            onProgress('Building annotated PDF...');
            resolve(
              core.createPdfFromJpegs(
                message.pages.map((page) => ({
                  bytes: page.bytes,
                  width: page.width,
                  height: page.height,
                }))
              )
            );
            return;
          }

          if (message.pdfBuffer) {
            resolve(new Uint8Array(message.pdfBuffer));
            return;
          }

          reject(new Error('Annotated export returned no PDF data.'));
        }
      }

      window.addEventListener('message', onMessage);
      window.postMessage(
        {
          source: PAGE_MESSAGE_IN,
          type: 'RENDER_ANNOTATED',
          requestId,
          evalId,
        },
        '*'
      );
    });
  }

  function downloadBytes(bytes, filename) {
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');

    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.documentElement.appendChild(link);
    link.click();
    link.remove();

    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  function dataUrlToBytes(dataUrl) {
    const commaIndex = dataUrl.indexOf(',');
    const binary = atob(dataUrl.slice(commaIndex + 1));
    const bytes = new Uint8Array(binary.length);

    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }

    return bytes;
  }

  function loadImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Could not render a question image.'));
      image.src = dataUrl;
    });
  }

  async function renderQuestionImage(imageInfo) {
    const response = await fetchImageDataUrl(imageInfo.src);

    if (!response.ok) {
      throw new Error(response.error || 'Could not fetch a question image.');
    }

    const image = await loadImage(response.dataUrl);
    const canvas = document.createElement('canvas');
    const width = image.naturalWidth || imageInfo.width || image.width;
    const height = image.naturalHeight || imageInfo.height || image.height;
    const context = canvas.getContext('2d', { alpha: false });

    canvas.width = width;
    canvas.height = height;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);

    const jpegBytes = dataUrlToBytes(canvas.toDataURL('image/jpeg', 0.9));
    canvas.width = 0;
    canvas.height = 0;

    return {
      bytes: jpegBytes,
      width,
      height,
    };
  }

  function setBusy(root, isBusy) {
    root.querySelectorAll('button').forEach((button) => {
      button.disabled = isBusy;
    });
  }

  async function downloadSourcePdf(root) {
    const state = getDownloadState('original');

    if (!state.ok) {
      setStatus(root, state.message, 'warn');
      return state;
    }

    setBusy(root, true);
    statusHoldUntil = Date.now() + 5000;
    setStatus(root, 'Starting download...', 'idle');

    const response = await sendDownloadRequest(state);

    setBusy(root, false);

    if (!response.ok) {
      const message = response.error || 'Chrome could not start the download.';
      statusHoldUntil = Date.now() + 8000;
      setStatus(root, message, 'error');
      return { ok: false, message };
    }

    statusHoldUntil = Date.now() + 8000;
    setStatus(root, `Saved to Downloads/CodeTantra/${state.filename}`, 'ok');
    return { ok: true, filename: state.filename, downloadId: response.downloadId };
  }

  async function downloadAnnotatedPdf(root) {
    const option = getResponseOption('annotated');
    const state = getDownloadState('annotated');

    if (!state.ok) {
      setStatus(root, state.message, 'warn');
      return state;
    }

    setBusy(root, true);
    statusHoldUntil = Date.now() + 120000;
    setStatus(root, 'Preparing annotated export...', 'idle');

    try {
      await ensurePageExporter();
      const bytes = await requestAnnotatedRender(option.value, (message) => setStatus(root, message, 'idle'));
      downloadBytes(bytes, state.filename);
      statusHoldUntil = Date.now() + 8000;
      setStatus(root, `Saved annotated PDF as ${state.filename}`, 'ok');
      return { ok: true, filename: state.filename };
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      statusHoldUntil = Date.now() + 8000;
      setStatus(root, message, 'error');
      return { ok: false, message };
    } finally {
      setBusy(root, false);
    }
  }

  async function downloadQuestionPaper(root) {
    const state = getQuestionPaperState();

    if (!state.ok) {
      setStatus(root, state.message, 'warn');
      return state;
    }

    setBusy(root, true);
    statusHoldUntil = Date.now() + 120000;

    try {
      const pages = [];

      for (let index = 0; index < state.images.length; index += 1) {
        setStatus(root, `Rendering question image ${index + 1} / ${state.images.length}...`, 'idle');
        pages.push(await renderQuestionImage(state.images[index]));
      }

      setStatus(root, 'Building question paper PDF...', 'idle');
      const bytes = core.createPdfFromJpegs(pages);
      downloadBytes(bytes, state.filename);
      statusHoldUntil = Date.now() + 8000;
      setStatus(root, `Saved question paper as ${state.filename}`, 'ok');
      return { ok: true, filename: state.filename };
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      statusHoldUntil = Date.now() + 8000;
      setStatus(root, message, 'error');
      return { ok: false, message };
    } finally {
      setBusy(root, false);
    }
  }

  function downloadRequestedPdf(root, kind) {
    setPanelCollapsed(root, false);

    if (kind === 'annotated') {
      return downloadAnnotatedPdf(root);
    }

    if (kind === 'question') {
      return downloadQuestionPaper(root);
    }

    return downloadSourcePdf(root);
  }

  function refreshReadyState(root) {
    if (Date.now() < statusHoldUntil) {
      return;
    }

    const originalButton = root.querySelector('[data-ct-pdf-mode="original"]');
    const annotatedButton = root.querySelector('[data-ct-pdf-mode="annotated"]');
    const questionButton = root.querySelector('[data-ct-pdf-mode="question"]');
    const originalState = getDownloadState('original');
    const annotatedState = getDownloadState('annotated');
    const questionState = getQuestionPaperState();

    originalButton.disabled = !originalState.ok;
    annotatedButton.disabled = !annotatedState.ok;
    questionButton.disabled = !questionState.ok;
    questionButton.title = questionState.ok ? questionState.filename : questionState.message;

    if (originalState.ok && annotatedState.ok && questionState.ok) {
      originalButton.title = originalState.filename;
      annotatedButton.title = annotatedState.filename;
      setStatus(root, `Original, annotated, and question paper PDFs are ready. ${questionState.images.length} question images found.`, 'ok');
      return;
    }

    if (originalState.ok) {
      originalButton.title = originalState.filename;
      annotatedButton.title = annotatedState.message;
      setStatus(root, `Original PDF ready. ${annotatedState.message}`, 'warn');
      return;
    }

    originalButton.title = originalState.message;
    annotatedButton.title = annotatedState.message;
    setStatus(root, originalState.message, 'warn');
  }

  function getFabAnchor(root) {
    const fab = root.querySelector('[data-ct-pdf-toggle]');
    const rect = fab.getBoundingClientRect();

    return {
      right: rect.right,
      top: rect.top,
    };
  }

  function applyFabAnchor(root, anchor) {
    root.style.left = `${anchor.right - root.offsetWidth}px`;
    root.style.top = `${anchor.top}px`;
    root.style.right = 'auto';
    root.style.bottom = 'auto';
  }

  function preserveFabAnchor(root, update) {
    const anchor = getFabAnchor(root);
    update();
    window.requestAnimationFrame(() => {
      applyFabAnchor(root, anchor);
      clampRootPosition(root);
    });
  }

  function clampRootPosition(root) {
    const rect = root.getBoundingClientRect();
    const margin = 8;
    const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
    const maxTop = Math.max(margin, window.innerHeight - rect.height - margin);
    const left = Math.min(maxLeft, Math.max(margin, rect.left));
    const top = Math.min(maxTop, Math.max(margin, rect.top));

    root.style.left = `${left}px`;
    root.style.top = `${top}px`;
    root.style.right = 'auto';
    root.style.bottom = 'auto';
  }

  function attachFabInteractions(root, handle) {
    const dragThreshold = 6;
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;

    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) {
        return;
      }

      const rect = root.getBoundingClientRect();
      dragging = true;
      moved = false;
      startX = event.clientX;
      startY = event.clientY;
      startLeft = rect.left;
      startTop = rect.top;
      handle.setPointerCapture(event.pointerId);
      handle.classList.add('is-dragging');
    });

    handle.addEventListener('pointermove', (event) => {
      if (!dragging) {
        return;
      }

      const deltaX = event.clientX - startX;
      const deltaY = event.clientY - startY;

      if (!moved && Math.hypot(deltaX, deltaY) < dragThreshold) {
        return;
      }

      if (!moved) {
        moved = true;
        root.style.left = `${startLeft}px`;
        root.style.top = `${startTop}px`;
        root.style.right = 'auto';
        root.style.bottom = 'auto';
      }

      root.style.left = `${startLeft + deltaX}px`;
      root.style.top = `${startTop + deltaY}px`;
      clampRootPosition(root);
    });

    const finishDrag = (event) => {
      if (!dragging) {
        return;
      }

      dragging = false;
      handle.classList.remove('is-dragging');

      if (handle.hasPointerCapture(event.pointerId)) {
        handle.releasePointerCapture(event.pointerId);
      }

      if (moved) {
        clampRootPosition(root);
        return;
      }

      setPanelCollapsed(root, root.dataset.ctPdfCollapsed !== 'true');
    };

    handle.addEventListener('pointerup', finishDrag);
    handle.addEventListener('pointercancel', finishDrag);
  }

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) {
      return;
    }

    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      #${ROOT_ID} {
        position: fixed;
        right: 18px;
        top: 18px;
        z-index: 2147483647;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 10px;
        width: max-content;
        max-width: min(360px, calc(100vw - 36px));
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        touch-action: none;
        user-select: none;
      }

      #${ROOT_ID} .ct-pdf-fab {
        align-items: center;
        background: rgba(28, 28, 30, 0.92);
        backdrop-filter: blur(12px);
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 999px;
        box-shadow: 0 10px 28px rgba(15, 23, 42, 0.28);
        color: #ffffff;
        cursor: grab;
        display: flex;
        flex-shrink: 0;
        font-size: 12px;
        font-weight: 800;
        height: 56px;
        justify-content: center;
        letter-spacing: 0.04em;
        line-height: 1;
        padding: 0;
        width: 56px;
      }

      #${ROOT_ID} .ct-pdf-fab.is-dragging,
      #${ROOT_ID} .ct-pdf-fab:active {
        cursor: grabbing;
      }

      #${ROOT_ID}[data-ct-pdf-collapsed="false"] .ct-pdf-fab {
        box-shadow:
          0 0 0 3px rgba(255, 255, 255, 0.95),
          0 10px 28px rgba(15, 23, 42, 0.28);
      }

      #${ROOT_ID} .ct-pdf-menu {
        background: rgba(255, 255, 255, 0.98);
        border: 1px solid rgba(15, 23, 42, 0.12);
        border-radius: 14px;
        box-shadow: 0 16px 36px rgba(15, 23, 42, 0.18);
        color: #0f172a;
        display: none;
        padding: 12px;
        width: min(320px, calc(100vw - 36px));
      }

      #${ROOT_ID}[data-ct-pdf-collapsed="false"] .ct-pdf-menu {
        display: block;
      }

      #${ROOT_ID} button[data-ct-pdf-mode] {
        align-items: center;
        background: #14532d;
        border: 0;
        border-radius: 6px;
        color: #ffffff;
        cursor: pointer;
        display: flex;
        font-size: 14px;
        font-weight: 700;
        justify-content: center;
        line-height: 1.2;
        min-height: 38px;
        padding: 9px 12px;
        width: 100%;
      }

      #${ROOT_ID} .ct-pdf-actions {
        display: grid;
        gap: 8px;
        grid-template-columns: 1fr;
      }

      #${ROOT_ID} button[data-ct-pdf-mode="annotated"] {
        background: #1d4ed8;
      }

      #${ROOT_ID} button[data-ct-pdf-mode="question"] {
        background: #7c2d12;
      }

      #${ROOT_ID} button[data-ct-pdf-mode]:disabled {
        cursor: wait;
        opacity: 0.72;
      }

      #${ROOT_ID} [data-ct-pdf-status] {
        font-size: 12px;
        line-height: 1.35;
        margin-top: 8px;
        overflow-wrap: anywhere;
      }

      #${ROOT_ID} [data-tone="ok"] {
        color: #166534;
      }

      #${ROOT_ID} [data-tone="warn"] {
        color: #92400e;
      }

      #${ROOT_ID} [data-tone="error"] {
        color: #b91c1c;
      }
    `;

    document.documentElement.appendChild(style);
  }

  function setPanelCollapsed(root, isCollapsed) {
    preserveFabAnchor(root, () => {
      root.dataset.ctPdfCollapsed = isCollapsed ? 'true' : 'false';

      const fab = root.querySelector('[data-ct-pdf-toggle]');

      if (fab) {
        fab.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
      }
    });
  }

  function createButton() {
    const root = document.createElement('div');
    root.id = ROOT_ID;
    root.dataset.ctPdfCollapsed = 'true';
    root.innerHTML = `
      <button type="button" class="ct-pdf-fab" data-ct-pdf-toggle aria-expanded="false" aria-label="PDF downloads">PDF</button>
      <div class="ct-pdf-menu">
        <div class="ct-pdf-actions">
          <button type="button" data-ct-pdf-mode="original">Download Original PDF</button>
          <button type="button" data-ct-pdf-mode="annotated">Download Annotated PDF</button>
          <button type="button" data-ct-pdf-mode="question">Download Question Paper</button>
        </div>
        <div data-ct-pdf-status data-tone="idle">Looking for the loaded answer PDF...</div>
      </div>
    `;

    const fab = root.querySelector('[data-ct-pdf-toggle]');
    attachFabInteractions(root, fab);

    root.querySelectorAll('[data-ct-pdf-mode]').forEach((button) => {
      button.addEventListener('click', () => {
        downloadRequestedPdf(root, button.dataset.ctPdfMode);
      });
    });

    document.documentElement.appendChild(root);
    window.addEventListener('resize', () => clampRootPosition(root), { passive: true });
    refreshReadyState(root);
    statusTimer = window.setInterval(() => refreshReadyState(root), 1500);
    return root;
  }

  if (!isResultPage()) {
    return;
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== 'CT_DOWNLOAD_ACTIVE_PDF') {
      return false;
    }

    const root = document.getElementById(ROOT_ID) || createButton();
    downloadRequestedPdf(root, message.mode || 'original').then(sendResponse);
    return true;
  });

  window.addEventListener('pagehide', () => {
    if (statusTimer) {
      window.clearInterval(statusTimer);
    }
  });

  injectStyles();
  createButton();
})();
