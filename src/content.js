(function initCodeTantraPdfButton() {
  const core = globalThis.CodeTantraPdfCore;
  const ROOT_ID = 'codetantra-pdf-downloader-root';
  const STYLE_ID = 'codetantra-pdf-downloader-style';
  const RUBRICS_SELECTOR = '[id^="rubricsModal-"]';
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
          ? Array.from(target.querySelectorAll('img'))
              .filter((image) => !image.closest(RUBRICS_SELECTOR))
              .map((image) => ({
                src: image.currentSrc || image.src,
                width: image.naturalWidth || image.width,
                height: image.naturalHeight || image.height,
              }))
          : [],
      };
    });
  }

  function getQuestionHeaderLabel(button) {
    const header = button.closest('.card-header');
    const firstColumn = header ? header.querySelector('.row > div') : null;

    return firstColumn ? firstColumn.textContent.replace(/\s+/g, ' ').trim() : '';
  }

  function hasReadableText(questionText) {
    return Boolean(
      questionText &&
        (questionText.textContent.replace(/[\s\u200b\ufeff]+/g, '').length > 0 || questionText.querySelector('math, table'))
    );
  }

  function hasQuestionContent(questionText) {
    return Boolean(
      questionText &&
        (questionText.textContent.replace(/[\s\u200b\ufeff]+/g, '').length > 0 ||
          questionText.querySelector('img, math, table, svg'))
    );
  }

  // Text-based questions: each question body holds its own `.questionText`; sub-parts
  // are nested cards, so only the direct child is taken to avoid duplicating them.
  function getTextQuestions() {
    const seen = new Set();

    return Array.from(document.querySelectorAll('.viewAnswerBtn'))
      .map((button) => {
        const target = button.dataset.target ? document.querySelector(button.dataset.target) : null;
        const questionText = target ? target.querySelector(':scope > .card-body > .questionText') : null;

        if (!questionText || seen.has(questionText) || !hasQuestionContent(questionText)) {
          return null;
        }

        seen.add(questionText);
        return {
          label: getQuestionHeaderLabel(button) || button.dataset.qno || '',
          isGroup: Boolean(button.dataset.choicesorparts),
          node: questionText,
        };
      })
      .filter(Boolean);
  }

  // Some questions have a "Show marks break down" table in their header. Its criteria
  // column is the evaluator's key; the marks and comments columns are the student's own
  // result, so they are left out.
  function getAnswerKey() {
    return Array.from(document.querySelectorAll('.viewAnswerBtn'))
      .map((button) => {
        const header = button.closest('.card-header');
        const table = header ? header.querySelector(`${RUBRICS_SELECTOR} table`) : null;

        if (!table) {
          return null;
        }

        const headings = Array.from(table.querySelectorAll('thead th'));
        const criteriaIndex = headings.findIndex((heading) => /criteria/i.test(heading.textContent));
        const cells = Array.from(table.querySelectorAll(':scope > tbody > tr'))
          .map((row) => row.children[criteriaIndex >= 0 ? criteriaIndex : 1])
          .filter(hasQuestionContent);

        if (cells.length === 0) {
          return null;
        }

        return { label: getQuestionHeaderLabel(button) || button.dataset.qno || '', cells };
      })
      .filter(Boolean);
  }

  function getQuestionPaperState() {
    const filename = core.buildQuestionPaperFilename({
      pageUrl: location.href,
      title: getResultTitle(),
    });
    const questions = getTextQuestions();
    const answerKey = getAnswerKey();
    const keySummary = answerKey.length ? `, with an answer key for ${answerKey.length}` : '';

    // Papers made only of question images keep the original one-image-per-page export.
    if (questions.some((question) => hasReadableText(question.node))) {
      return {
        ok: true,
        mode: 'text',
        questions,
        answerKey,
        filename,
        summary: `${questions.length} questions found${keySummary}`,
      };
    }

    const images = core.collectQuestionImages(getQuestionGroups());

    if (images.length === 0) {
      return {
        ok: false,
        message: 'No question text or images were found on this result page.',
      };
    }

    return {
      ok: true,
      mode: 'images',
      images,
      answerKey,
      filename,
      summary: `${images.length} question images found${keySummary}`,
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

  const TEXT_PAGE = {
    widthPx: 794,
    heightPx: 1123,
    marginPx: 48,
    footerPx: 28,
    scale: 2,
    widthPt: 595.28,
    heightPt: 841.89,
  };

  const TEXT_PAPER_CSS = `
    .ctq-root, .ctq-root * { box-sizing: border-box; }
    .ctq-root {
      background: #ffffff;
      color: #111111;
      font-family: "Segoe UI", Arial, Helvetica, sans-serif;
      font-size: 14px;
      line-height: 1.5;
      margin: 0;
      overflow-wrap: anywhere;
      padding: 0 0 14px;
      width: ${TEXT_PAGE.widthPx - TEXT_PAGE.marginPx * 2}px;
    }
    .ctq-title { border-bottom: 2px solid #111111; font-size: 17px; font-weight: 700; padding-bottom: 8px; }
    .ctq-subtitle { color: #444444; font-size: 12px; font-weight: 400; margin-top: 2px; }
    .ctq-question { display: flex; gap: 10px; }
    .ctq-label { flex: 0 0 auto; font-weight: 700; min-width: 34px; }
    .ctq-body { flex: 1 1 auto; min-width: 0; }
    .ctq-body p { margin: 0 0 6px; }
    .ctq-body p:last-child { margin-bottom: 0; }
    .ctq-body ol, .ctq-body ul { margin: 4px 0 6px; padding-left: 26px; }
    .ctq-body li[data-list="bullet"] { list-style-type: disc; }
    .ctq-body table { border-collapse: collapse; margin: 6px 0; max-width: 100%; }
    .ctq-body td, .ctq-body th { border: 1px solid #555555; padding: 4px 6px; vertical-align: top; }
    .ctq-body img { display: inline-block; height: auto; max-height: 480px; max-width: 100%; object-fit: contain; }
    .ctq-body code, .ctq-body pre, .ctq-body .ql-syntax, .ctq-body .ql-font-monospace {
      font-family: Consolas, "Courier New", monospace;
      font-size: 13px;
    }
    .ctq-body pre, .ctq-body .ql-syntax { background: #f4f4f4; padding: 6px 8px; white-space: pre-wrap; }
    .ctq-body .ql-align-center { text-align: center; }
    .ctq-body .ql-align-right { text-align: right; }
    .ctq-body .ql-align-justify { text-align: justify; }
    .ctq-body .ql-indent-1 { padding-left: 3em; }
    .ctq-body .ql-indent-2 { padding-left: 6em; }
    .ctq-body .ql-indent-3 { padding-left: 9em; }
    .ctq-body .ql-indent-4 { padding-left: 12em; }
    .ctq-body .ql-size-small { font-size: 0.85em; }
    .ctq-body .ql-size-large { font-size: 1.3em; }
    .ctq-body .ql-size-huge { font-size: 1.8em; }
    .ctq-missing-image { border: 1px dashed #999999; color: #666666; display: inline-block; font-size: 12px; padding: 4px 8px; }
  `;

  function createPaperBlock(className) {
    const block = document.createElement('div');
    block.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
    block.className = `ctq-root ${className}`;
    const style = document.createElement('style');
    style.textContent = TEXT_PAPER_CSS;
    block.appendChild(style);
    return block;
  }

  function createTitleBlock() {
    const block = createPaperBlock('ctq-title-block');
    const title = document.createElement('div');
    const subtitle = document.createElement('div');
    const subject = core.extractSubjectCode(getResultTitle());

    block.style.paddingBottom = '18px';
    title.className = 'ctq-title';
    title.textContent = core.cleanResultTitle(getResultTitle()) || 'Question Paper';
    subtitle.className = 'ctq-subtitle';
    subtitle.textContent = subject ? `${subject} - Question Paper` : 'Question Paper';
    title.appendChild(subtitle);
    block.appendChild(title);
    return block;
  }

  function createAnswerKeyTitleBlock() {
    const block = createPaperBlock('ctq-title-block');
    const title = document.createElement('div');
    const subtitle = document.createElement('div');

    block.style.paddingBottom = '18px';
    title.className = 'ctq-title';
    title.textContent = 'Suggested Answer Key';
    subtitle.className = 'ctq-subtitle';
    subtitle.textContent = "From the evaluator's marks breakdown on CodeTantra. Questions without one are not listed.";
    title.appendChild(subtitle);
    block.appendChild(title);
    return block;
  }

  // Built only at download time: the ready-state poll just needs to know which cells exist.
  function createAnswerBlock(answer) {
    const node = document.createElement('div');

    if (answer.cells.length === 1) {
      node.innerHTML = answer.cells[0].innerHTML;
    } else {
      const list = document.createElement('ul');
      answer.cells.forEach((cell) => {
        const item = document.createElement('li');
        item.innerHTML = cell.innerHTML;
        list.appendChild(item);
      });
      node.appendChild(list);
    }

    return createQuestionBlock({ label: answer.label, node });
  }

  function createQuestionBlock(question) {
    const block = createPaperBlock('ctq-question-block');
    const row = document.createElement('div');
    const label = document.createElement('div');
    const body = document.createElement('div');

    row.className = 'ctq-question';
    row.style.paddingLeft = `${core.getLabelDepth(question.label) * 28}px`;
    label.className = 'ctq-label';
    label.textContent = question.label ? `${question.label}.` : '';
    body.className = 'ctq-body ql-editor';
    body.innerHTML = question.node.innerHTML;
    body.querySelectorAll('script, style, link, iframe, object, embed, input, textarea, button, select').forEach((node) => node.remove());
    body.querySelectorAll('[contenteditable]').forEach((node) => node.removeAttribute('contenteditable'));
    row.append(label, body);
    block.appendChild(row);
    return block;
  }

  function replaceWithMissingImage(image) {
    const placeholder = document.createElement('span');
    placeholder.className = 'ctq-missing-image';
    placeholder.textContent = '[image could not be loaded]';
    image.replaceWith(placeholder);
  }

  // An SVG drawn onto a canvas cannot load external images, so every image is
  // fetched through the extension background and inlined as a data URL first.
  async function inlineBlockImages(block) {
    let failed = 0;

    for (const image of Array.from(block.querySelectorAll('img'))) {
      const rawSrc = image.getAttribute('src') || '';
      image.removeAttribute('srcset');

      if (rawSrc.startsWith('data:image/')) {
        continue;
      }

      let absolute = '';
      try {
        absolute = new URL(rawSrc, location.href).href;
      } catch (_error) {
        absolute = '';
      }

      const response = absolute ? await fetchImageDataUrl(absolute) : { ok: false };

      if (!response.ok) {
        failed += 1;
        replaceWithMissingImage(image);
        continue;
      }

      image.setAttribute('src', response.dataUrl);

      try {
        await image.decode();
      } catch (_error) {
        failed += 1;
        replaceWithMissingImage(image);
      }
    }

    return failed;
  }

  function createStagingHost() {
    const host = document.createElement('div');
    host.style.cssText = 'all: initial; display: block; position: fixed; left: -20000px; top: 0; width: 0; height: 0; overflow: hidden; pointer-events: none;';
    document.documentElement.appendChild(host);
    return { host, shadow: host.attachShadow({ mode: 'open' }) };
  }

  async function renderBlockToCanvas(block, height) {
    const width = TEXT_PAGE.widthPx - TEXT_PAGE.marginPx * 2;
    const scale = TEXT_PAGE.scale;
    const markup = new XMLSerializer().serializeToString(block);
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="0 0 ${width} ${height}">` +
      `<foreignObject x="0" y="0" width="${width}" height="${height}">${markup}</foreignObject></svg>`;
    const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  async function renderPaperPages(questions, answerKey, onProgress) {
    const { host, shadow } = createStagingHost();
    const entries = [];

    if (questions.length) {
      entries.push({ block: createTitleBlock(), keepWithNext: true });
      questions.forEach((question) => entries.push({ block: createQuestionBlock(question), keepWithNext: question.isGroup }));
    }

    if (answerKey.length) {
      entries.push({ block: createAnswerKeyTitleBlock(), keepWithNext: true, pageBreakBefore: true });
      answerKey.forEach((answer) => entries.push({ block: createAnswerBlock(answer), keepWithNext: false }));
    }

    const blocks = entries.map((entry) => entry.block);
    let missingImages = 0;

    try {
      blocks.forEach((block) => shadow.appendChild(block));

      for (let index = 0; index < blocks.length; index += 1) {
        onProgress(`Preparing section ${index + 1} / ${blocks.length}...`);
        missingImages += await inlineBlockImages(blocks[index]);
      }

      const heights = blocks.map((block) => Math.ceil(block.getBoundingClientRect().height));
      const contentHeight = TEXT_PAGE.heightPx - TEXT_PAGE.marginPx * 2 - TEXT_PAGE.footerPx;
      const layout = core.paginateBlocks(
        heights.map((height, index) => ({
          height,
          keepWithNext: entries[index].keepWithNext,
          pageBreakBefore: entries[index].pageBreakBefore,
        })),
        contentHeight
      );
      const canvases = [];

      for (let index = 0; index < blocks.length; index += 1) {
        onProgress(`Rendering section ${index + 1} / ${blocks.length}...`);
        canvases.push(await renderBlockToCanvas(blocks[index], heights[index]));
      }

      const scale = TEXT_PAGE.scale;
      const pages = layout.map((slices, pageIndex) => {
        const canvas = document.createElement('canvas');
        canvas.width = TEXT_PAGE.widthPx * scale;
        canvas.height = TEXT_PAGE.heightPx * scale;
        const context = canvas.getContext('2d', { alpha: false });
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);

        slices.forEach((slice) => {
          const source = canvases[slice.index];
          context.drawImage(
            source,
            0,
            slice.srcY * scale,
            source.width,
            slice.height * scale,
            TEXT_PAGE.marginPx * scale,
            (TEXT_PAGE.marginPx + slice.destY) * scale,
            source.width,
            slice.height * scale
          );
        });

        context.fillStyle = '#666666';
        context.font = `${11 * scale}px "Segoe UI", Arial, sans-serif`;
        context.textAlign = 'center';
        context.fillText(
          `Page ${pageIndex + 1} of ${layout.length}`,
          canvas.width / 2,
          (TEXT_PAGE.heightPx - TEXT_PAGE.marginPx / 2) * scale
        );

        const bytes = dataUrlToBytes(canvas.toDataURL('image/jpeg', 0.9));
        const page = {
          bytes,
          width: canvas.width,
          height: canvas.height,
          pageWidth: TEXT_PAGE.widthPt,
          pageHeight: TEXT_PAGE.heightPt,
        };
        canvas.width = 0;
        canvas.height = 0;
        return page;
      });

      canvases.forEach((canvas) => {
        canvas.width = 0;
        canvas.height = 0;
      });

      return { pages, missingImages };
    } finally {
      host.remove();
    }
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
      let questions = [];
      let note = '';

      if (state.mode === 'text') {
        questions = state.questions;
      } else {
        for (let index = 0; index < state.images.length; index += 1) {
          setStatus(root, `Rendering question image ${index + 1} / ${state.images.length}...`, 'idle');
          pages.push(await renderQuestionImage(state.images[index]));
        }
      }

      if (questions.length || state.answerKey.length) {
        const result = await renderPaperPages(questions, state.answerKey, (message) => setStatus(root, message, 'idle'));
        pages.push(...result.pages);
        note = result.missingImages ? ` (${result.missingImages} image(s) could not be loaded)` : '';
      }

      setStatus(root, 'Building question paper PDF...', 'idle');
      const bytes = core.createPdfFromJpegs(pages);
      downloadBytes(bytes, state.filename);
      statusHoldUntil = Date.now() + 8000;
      setStatus(root, `Saved question paper${state.answerKey.length ? ' and suggested answer key' : ''} as ${state.filename}${note}`, note ? 'warn' : 'ok');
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
      setStatus(root, `Original, annotated, and question paper PDFs are ready. ${questionState.summary}.`, 'ok');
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
