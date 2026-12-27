/* global globalThis */
(function attachCore(root) {
  function getEntryUrl(entry) {
    if (!entry) {
      return '';
    }
    return typeof entry === 'string' ? entry : entry.name || entry.url || '';
  }

  function getEntryTime(entry) {
    if (!entry || typeof entry === 'string') {
      return 0;
    }
    return Number(entry.startTime || entry.responseEnd || entry.fetchStart || 0);
  }

  function isLikelyCodeTantraPdf(url) {
    if (!/\.pdf(?:[?#]|$)/i.test(url)) {
      return false;
    }

    try {
      const parsed = new URL(url);
      const host = parsed.hostname.toLowerCase();

      return (
        host.endsWith('codetantra.com') ||
        host === 'ct-public-bucket.s3.ap-south-1.amazonaws.com' ||
        (host.endsWith('.amazonaws.com') && parsed.pathname.includes('/dmi/'))
      );
    } catch (_error) {
      return false;
    }
  }

  function findPdfCandidates(entries) {
    const seen = new Set();

    return Array.from(entries || [])
      .map((entry) => ({ url: getEntryUrl(entry), time: getEntryTime(entry) }))
      .filter((entry) => isLikelyCodeTantraPdf(entry.url))
      .sort((left, right) => right.time - left.time)
      .map((entry) => entry.url)
      .filter((url) => {
        if (seen.has(url)) {
          return false;
        }
        seen.add(url);
        return true;
      });
  }

  function selectPdfUrl(entries) {
    return findPdfCandidates(entries)[0] || null;
  }

  function sanitizePart(value) {
    return String(value || '')
      .replace(/\[#?\d+\]/g, ' ')
      .replace(/[<>:"/\\|?*]+/g, ' ')
      .replace(/[^a-z0-9._-]+/gi, '-')
      .replace(/-+/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '');
  }

  function cleanResultTitle(value) {
    const title = String(value || '')
      .replace(/\s+/g, ' ')
      .trim();
    const testTitleMatch = title.match(/^(.*?\[#?\d+\])/);

    if (testTitleMatch) {
      return testTitleMatch[1];
    }

    return title.split(/\s+\/\s+/)[0];
  }

  function buildDownloadFilename(meta) {
    const testId = sanitizePart(meta && meta.testId);
    const responseLabel = sanitizePart((meta && meta.responseLabel) || 'Answer-Script');
    const title = sanitizePart(cleanResultTitle((meta && meta.title) || 'CodeTantra'));
    const parts = ['CodeTantra', testId, responseLabel, title].filter(Boolean);
    const basename = parts.join('-').slice(0, 180).replace(/-+$/g, '');

    return `${basename || 'CodeTantra-answer-sheet'}.pdf`;
  }

  function extractSubjectCode(value) {
    const title = cleanResultTitle(value);
    const match = title
      .split(/[_\s-]+/)
      .map((part) => part.trim())
      .find((part) => /^[A-Z]{2,}\d{2,4}[A-Z]?$/.test(part));

    return match || '';
  }

  function isLikelyQuestionImage(url) {
    if (!/\.(?:png|jpe?g|webp)(?:[?#]|$)/i.test(url)) {
      return false;
    }

    try {
      const parsed = new URL(url);
      const host = parsed.hostname.toLowerCase();

      return host === 'ct-public-bucket.s3.ap-south-1.amazonaws.com' && parsed.pathname.startsWith('/q/');
    } catch (_error) {
      return false;
    }
  }

  function collectQuestionImages(questionGroups) {
    const seen = new Set();
    const images = [];

    for (const group of questionGroups || []) {
      for (const image of group.images || []) {
        const src = image && image.src ? image.src : '';

        if (!isLikelyQuestionImage(src) || seen.has(src)) {
          continue;
        }

        seen.add(src);
        images.push({
          src,
          width: Number(image.width || image.naturalWidth || 0),
          height: Number(image.height || image.naturalHeight || 0),
          qno: group.qno || '',
        });
      }
    }

    return images;
  }

  function buildQuestionPaperFilename(meta) {
    const testId = sanitizePart(extractTestId((meta && meta.pageUrl) || ''));
    const subject = sanitizePart(extractSubjectCode((meta && meta.title) || ''));
    const fallbackTitle = sanitizePart(cleanResultTitle((meta && meta.title) || 'CodeTantra'));
    const paperName = subject || fallbackTitle;
    const parts = ['CodeTantra', testId, paperName, 'Question-Paper'].filter(Boolean);
    const basename = parts.join('-').slice(0, 180).replace(/-+$/g, '');

    return `${basename || 'CodeTantra-Question-Paper'}.pdf`;
  }

  function extractTestId(url) {
    try {
      return new URL(url).searchParams.get('tsi') || '';
    } catch (_error) {
      return '';
    }
  }

  function buildDownloadState(options) {
    const isAnnotatedDownload = options && options.downloadMode === 'annotated';
    const filename = buildDownloadFilename({
      title: options && options.title,
      responseLabel: options && options.responseLabel,
      testId: extractTestId((options && options.pageUrl) || ''),
    });

    if (isAnnotatedDownload) {
      if (!options.hasAnnotations) {
        return {
          ok: false,
          message: 'No annotated response data was found on this result page.',
        };
      }

      return {
        ok: true,
        mode: 'annotated',
        filename,
      };
    }

    const url = selectPdfUrl(options && options.entries);

    if (!url) {
      return {
        ok: false,
        message: 'No answer PDF found yet. Wait for the Answer Script viewer to load, then try again.',
      };
    }

    return {
      ok: true,
      url,
      filename,
    };
  }

  function getLabelDepth(label) {
    const parts = String(label || '')
      .trim()
      .split('.')
      .filter(Boolean);

    return Math.max(0, parts.length - 1);
  }

  function normalizeBlock(block) {
    if (typeof block === 'number') {
      return { height: block, keepWithNext: false, pageBreakBefore: false };
    }

    return {
      height: Number((block && block.height) || 0),
      keepWithNext: Boolean(block && block.keepWithNext),
      pageBreakBefore: Boolean(block && block.pageBreakBefore),
    };
  }

  // Packs measured blocks onto fixed-height pages. Blocks that fit are never split;
  // a block taller than a page is sliced across as many pages as it needs.
  // Returns pages as arrays of { index, srcY, height, destY }.
  function paginateBlocks(blocks, pageHeight) {
    const items = Array.from(blocks || []).map(normalizeBlock);
    const pages = [];
    let page = [];
    let y = 0;

    if (!(pageHeight > 0)) {
      throw new Error('pageHeight must be positive.');
    }

    function newPage() {
      if (page.length) {
        pages.push(page);
      }
      page = [];
      y = 0;
    }

    items.forEach((item, index) => {
      const height = Math.max(0, Math.ceil(item.height));

      if (item.pageBreakBefore) {
        newPage();
      }

      if (height === 0) {
        return;
      }

      if (height <= pageHeight) {
        const next = items[index + 1];
        const nextHeight = next ? Math.ceil(next.height) : 0;
        const keepNeeds = item.keepWithNext && next && nextHeight <= pageHeight ? height + nextHeight : height;

        if (y > 0 && y + Math.min(keepNeeds, pageHeight) > pageHeight) {
          newPage();
        }

        page.push({ index, srcY: 0, height, destY: y });
        y += height;
        return;
      }

      if (y > 0 && pageHeight - y < pageHeight * 0.25) {
        newPage();
      }

      let srcY = 0;

      while (srcY < height) {
        const take = Math.min(pageHeight - y, height - srcY);
        page.push({ index, srcY, height: take, destY: y });
        srcY += take;
        y += take;

        if (srcY < height) {
          newPage();
        }
      }
    });

    newPage();
    return pages;
  }

  function formatPdfNumber(value) {
    return Number(value)
      .toFixed(2)
      .replace(/\.?0+$/, '');
  }

  function asciiBytes(value) {
    const bytes = new Uint8Array(value.length);

    for (let index = 0; index < value.length; index += 1) {
      bytes[index] = value.charCodeAt(index) & 0xff;
    }

    return bytes;
  }

  function concatBytes(chunks) {
    const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const output = new Uint8Array(totalLength);
    let offset = 0;

    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.length;
    }

    return output;
  }

  function createPdfFromJpegs(images) {
    if (!images || images.length === 0) {
      throw new Error('At least one JPEG page is required.');
    }

    const chunks = [];
    const offsets = [0];
    let position = 0;

    function add(chunk) {
      const bytes = typeof chunk === 'string' ? asciiBytes(chunk) : chunk;
      chunks.push(bytes);
      position += bytes.length;
    }

    function addObject(id, bodyChunks) {
      offsets[id] = position;
      add(`${id} 0 obj\n`);
      for (const chunk of bodyChunks) {
        add(chunk);
      }
      add('\nendobj\n');
    }

    add('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    addObject(1, ['<< /Type /Catalog /Pages 2 0 R >>']);

    const pageObjectIds = images.map((_image, index) => 3 + index * 3);
    addObject(2, [`<< /Type /Pages /Count ${images.length} /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] >>`]);

    images.forEach((image, index) => {
      const pageId = 3 + index * 3;
      const imageId = pageId + 1;
      const contentId = pageId + 2;
      const width = Math.max(1, Math.round(image.width));
      const height = Math.max(1, Math.round(image.height));
      const pageWidth = formatPdfNumber(image.pageWidth > 0 ? image.pageWidth : width);
      const pageHeight = formatPdfNumber(image.pageHeight > 0 ? image.pageHeight : height);
      const imageName = `Im${index + 1}`;
      const imageBytes = image.bytes instanceof Uint8Array ? image.bytes : new Uint8Array(image.bytes);
      const content = `q\n${pageWidth} 0 0 ${pageHeight} 0 0 cm\n/${imageName} Do\nQ\n`;

      addObject(pageId, [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /${imageName} ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`,
      ]);
      addObject(imageId, [
        `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${imageBytes.length} >>\nstream\n`,
        imageBytes,
        '\nendstream',
      ]);
      addObject(contentId, [`<< /Length ${content.length} >>\nstream\n${content}endstream`]);
    });

    const xrefOffset = position;
    const size = 3 + images.length * 3;
    add(`xref\n0 ${size}\n`);
    add('0000000000 65535 f \n');

    for (let id = 1; id < size; id += 1) {
      add(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
    }

    add(`trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

    return concatBytes(chunks);
  }

  const core = {
    findPdfCandidates,
    selectPdfUrl,
    buildDownloadFilename,
    buildQuestionPaperFilename,
    buildDownloadState,
    collectQuestionImages,
    createPdfFromJpegs,
    extractTestId,
    extractSubjectCode,
    getLabelDepth,
    isLikelyQuestionImage,
    paginateBlocks,
    isLikelyCodeTantraPdf,
    cleanResultTitle,
    sanitizePart,
  };

  root.CodeTantraPdfCore = core;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = core;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
