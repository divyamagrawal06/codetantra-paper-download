chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== 'CT_DOWNLOAD_PDF') {
    return false;
  }

  if (!message.url || !message.filename) {
    sendResponse({ ok: false, error: 'Missing PDF URL or filename.' });
    return false;
  }

  chrome.downloads.download(
    {
      url: message.url,
      filename: `CodeTantra/${message.filename}`,
      conflictAction: 'uniquify',
      saveAs: false,
    },
    (downloadId) => {
      const error = chrome.runtime.lastError;

      if (error) {
        sendResponse({ ok: false, error: error.message });
        return;
      }

      sendResponse({ ok: true, downloadId });
    }
  );

  return true;
});
