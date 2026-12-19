const pendingFilenamesByUrl = new Map();
const pendingFilenamesById = new Map();

function rememberDownload(downloadId, url, filename) {
  if (downloadId && pendingFilenamesByUrl.has(url)) {
    pendingFilenamesById.set(downloadId, filename);
  }
}

function forgetDownload(downloadId, url) {
  if (downloadId) {
    pendingFilenamesById.delete(downloadId);
  }

  if (url) {
    pendingFilenamesByUrl.delete(url);
  }
}

function getSuggestedFilename(item) {
  if (pendingFilenamesById.has(item.id)) {
    return pendingFilenamesById.get(item.id);
  }

  return pendingFilenamesByUrl.get(item.finalUrl) || pendingFilenamesByUrl.get(item.url) || null;
}

function isAllowedQuestionImageUrl(url) {
  try {
    const parsed = new URL(url);

    return (
      parsed.hostname.toLowerCase() === 'ct-public-bucket.s3.ap-south-1.amazonaws.com' &&
      (parsed.pathname.startsWith('/q/') || parsed.pathname.startsWith('/dmi/')) &&
      /\.(?:png|jpe?g|webp)$/i.test(parsed.pathname)
    );
  } catch (_error) {
    return false;
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';

  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }

  return btoa(binary);
}

async function fetchImageDataUrl(url) {
  if (!isAllowedQuestionImageUrl(url)) {
    throw new Error('Refusing to fetch a non-CodeTantra question image.');
  }

  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`Image fetch failed with HTTP ${response.status}.`);
  }

  const contentType = response.headers.get('content-type') || 'image/png';
  const buffer = await response.arrayBuffer();

  return `data:${contentType};base64,${arrayBufferToBase64(buffer)}`;
}

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  const filename = getSuggestedFilename(item);

  if (!filename) {
    return;
  }

  suggest({
    filename,
    conflictAction: 'uniquify',
  });
  forgetDownload(item.id, item.finalUrl || item.url);
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message && message.type === 'CT_FETCH_IMAGE_DATA_URL') {
    fetchImageDataUrl(message.url)
      .then((dataUrl) => sendResponse({ ok: true, dataUrl }))
      .catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (!message || message.type !== 'CT_DOWNLOAD_PDF') {
    return false;
  }

  if (!message.url || !message.filename) {
    sendResponse({ ok: false, error: 'Missing PDF URL or filename.' });
    return false;
  }

  const filename = `CodeTantra/${message.filename}`;
  pendingFilenamesByUrl.set(message.url, filename);

  chrome.downloads.download(
    {
      url: message.url,
      filename,
      conflictAction: 'uniquify',
      saveAs: false,
    },
    (downloadId) => {
      const error = chrome.runtime.lastError;

      if (error) {
        forgetDownload(downloadId, message.url);
        sendResponse({ ok: false, error: error.message });
        return;
      }

      rememberDownload(downloadId, message.url, filename);
      sendResponse({ ok: true, downloadId });
    }
  );

  return true;
});
