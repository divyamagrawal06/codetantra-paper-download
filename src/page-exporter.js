(function initCodeTantraPageExporter() {
  if (window.__codeTantraPdfPageExporterReady) {
    return;
  }

  window.__codeTantraPdfPageExporterReady = true;

  const SOURCE_IN = 'CT_PDF_EXTENSION';
  const SOURCE_OUT = 'CT_PDF_PAGE_EXPORTER';
  const JPEG_QUALITY = 0.82;

  function post(requestId, payload, transfer) {
    window.postMessage(
      {
        source: SOURCE_OUT,
        requestId,
        ...payload,
      },
      '*',
      transfer || []
    );
  }

  function getPdfDoc() {
    return window.singleFileUploadPdf || null;
  }

  function getAnnotationData(evalId) {
    const evalData = window.evalIdVsAnnotations && window.evalIdVsAnnotations[evalId];
    return evalData && evalData.pageNumVsAnnotationData ? evalData.pageNumVsAnnotationData : null;
  }

  function hasAnnotationObjects(annotationJson) {
    if (!annotationJson) {
      return false;
    }

    try {
      const parsed = typeof annotationJson === 'string' ? JSON.parse(annotationJson) : annotationJson;
      return Array.isArray(parsed.objects) && parsed.objects.length > 0;
    } catch (_error) {
      return false;
    }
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

  async function detectAnnotationScale(pdfDoc) {
    const firstPage = await pdfDoc.getPage(1);
    const defaultViewport = firstPage.getViewport({ scale: 1 });
    const visibleCanvas = document.querySelector('canvas.pdfCanvas-scannedPdf');
    const zoomInput = document.querySelector('#zoomInput-scannedPdf');
    const zoom = zoomInput ? Number.parseFloat(zoomInput.value) : 0;

    if (visibleCanvas && visibleCanvas.width > 0 && zoom > 0 && defaultViewport.width > 0) {
      const baseWidth = visibleCanvas.width / (zoom / 100);
      const scale = baseWidth / defaultViewport.width;

      if (Number.isFinite(scale) && scale > 0.25) {
        return scale;
      }
    }

    return 2.5;
  }

  async function drawAnnotationLayer(targetCanvas, annotationJson) {
    if (!hasAnnotationObjects(annotationJson)) {
      return;
    }

    if (!window.fabric || !window.fabric.StaticCanvas) {
      throw new Error('CodeTantra annotation renderer was not available.');
    }

    const annotation = typeof annotationJson === 'string' ? JSON.parse(annotationJson) : annotationJson;
    const overlay = document.createElement('canvas');
    overlay.width = targetCanvas.width;
    overlay.height = targetCanvas.height;

    const fabricCanvas = new window.fabric.StaticCanvas(overlay, {
      renderOnAddRemove: false,
      selection: false,
    });

    fabricCanvas.setWidth(overlay.width);
    fabricCanvas.setHeight(overlay.height);

    await new Promise((resolve, reject) => {
      try {
        fabricCanvas.loadFromJSON(annotation, () => {
          fabricCanvas.renderAll();
          resolve();
        });
      } catch (error) {
        reject(error);
      }
    });

    targetCanvas.getContext('2d').drawImage(overlay, 0, 0);
    fabricCanvas.dispose();
  }

  async function renderPage(pdfDoc, pageNumber, annotationJson, scale) {
    const page = await pdfDoc.getPage(pageNumber);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { alpha: false });

    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: context,
      viewport,
    }).promise;

    await drawAnnotationLayer(canvas, annotationJson);

    const jpegBytes = dataUrlToBytes(canvas.toDataURL('image/jpeg', JPEG_QUALITY));
    const result = {
      bytes: jpegBytes,
      width: canvas.width,
      height: canvas.height,
    };

    canvas.width = 0;
    canvas.height = 0;

    return result;
  }

  async function renderAnnotatedPdf(requestId, evalId, maxPages) {
    const core = window.CodeTantraPdfCore;
    const pdfDoc = getPdfDoc();
    const annotationData = getAnnotationData(evalId);

    if (!core || !core.createPdfFromJpegs) {
      throw new Error('PDF export core was not loaded.');
    }

    if (!pdfDoc || !pdfDoc.numPages) {
      throw new Error('Answer PDF document is not ready yet. Wait for the viewer to load, then try again.');
    }

    if (!annotationData || !Object.values(annotationData).some(hasAnnotationObjects)) {
      throw new Error('No annotated response data was found on this result page.');
    }

    const renderScale = await detectAnnotationScale(pdfDoc);
    const pages = [];

    const pageCount = Math.min(pdfDoc.numPages, Math.max(1, Number(maxPages) || pdfDoc.numPages));

    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      post(requestId, {
        type: 'PROGRESS',
        message: `Rendering annotated page ${pageNumber} / ${pageCount}...`,
      });

      pages.push(await renderPage(pdfDoc, pageNumber, annotationData[String(pageNumber - 1)], renderScale));
    }

    post(requestId, {
      type: 'PROGRESS',
      message: 'Building annotated PDF...',
    });

    const pdfBytes = core.createPdfFromJpegs(pages);
    post(
      requestId,
      {
        type: 'COMPLETE',
        pdfBuffer: pdfBytes.buffer,
      },
      [pdfBytes.buffer]
    );
  }

  window.addEventListener('message', (event) => {
    const message = event.data;

    if (event.source !== window || !message || message.source !== SOURCE_IN) {
      return;
    }

    if (message.type === 'PING') {
      post(null, { type: 'READY' });
      return;
    }

    if (message.type === 'RENDER_ANNOTATED') {
      renderAnnotatedPdf(message.requestId, message.evalId, message.maxPages).catch((error) => {
        post(message.requestId, {
          type: 'ERROR',
          message: error && error.message ? error.message : String(error),
        });
      });
    }
  });

  post(null, { type: 'READY' });
})();
