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

  function injectExternalScript(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[data-ct-pdf-src="${CSS.escape(src)}"]`);

      if (existing) {
        resolve();
        return;
      }

      const script = document.createElement('script');
      script.src = src;
      script.dataset.ctPdfSrc = src;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error(`Could not inject ${src}`));
      (document.head || document.documentElement).appendChild(script);
    });
  }

  function ensurePageExporter() {
    if (pageExporterPromise) {
      return pageExporterPromise;
    }

    pageExporterPromise = injectExternalScript(chrome.runtime.getURL('src/core.js')).then(() =>
      injectExternalScript(chrome.runtime.getURL('src/page-exporter.js'))
    );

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
          resolve(new Uint8Array(message.pdfBuffer));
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
        bottom: 18px;
        z-index: 2147483647;
        width: min(360px, calc(100vw - 36px));
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }

      #${ROOT_ID} .ct-pdf-card {
        background: #ffffff;
        border: 1px solid rgba(15, 23, 42, 0.14);
        border-radius: 8px;
        box-shadow: 0 12px 28px rgba(15, 23, 42, 0.16);
        color: #0f172a;
        padding: 12px;
      }

      #${ROOT_ID} button {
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

      #${ROOT_ID} button:disabled {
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

  function createButton() {
    const root = document.createElement('div');
    root.id = ROOT_ID;
    root.innerHTML = `
      <div class="ct-pdf-card">
        <div class="ct-pdf-actions">
          <button type="button" data-ct-pdf-mode="original">Download Original PDF</button>
          <button type="button" data-ct-pdf-mode="annotated">Download Annotated PDF</button>
          <button type="button" data-ct-pdf-mode="question">Download Question Paper</button>
        </div>
        <div data-ct-pdf-status data-tone="idle">Looking for the loaded answer PDF...</div>
      </div>
    `;

    root.querySelectorAll('[data-ct-pdf-mode]').forEach((button) => {
      button.addEventListener('click', () => {
        downloadRequestedPdf(root, button.dataset.ctPdfMode);
      });
    });

    document.documentElement.appendChild(root);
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
