const buttons = Array.from(document.querySelectorAll('[data-mode]'));
const statusNode = document.getElementById('status');

function setStatus(message, tone) {
  statusNode.textContent = message;
  statusNode.className = tone || '';
}

function setBusy(isBusy) {
  buttons.forEach((button) => {
    button.disabled = isBusy;
  });
}

function sendDownloadMessage(tabId, mode) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, { type: 'CT_DOWNLOAD_ACTIVE_PDF', mode }, (response) => {
      const error = chrome.runtime.lastError;

      if (error) {
        resolve({
          ok: false,
          message: 'Open the CodeTantra result page first, then try again.',
        });
        return;
      }

      resolve(response || { ok: false, message: 'No response from the CodeTantra page.' });
    });
  });
}

buttons.forEach((button) => button.addEventListener('click', async () => {
  setBusy(true);
  setStatus('Checking the active tab...', '');

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab || !tab.id) {
    setBusy(false);
    setStatus('Could not find the active tab.', 'error');
    return;
  }

  const response = await sendDownloadMessage(tab.id, button.dataset.mode);
  setBusy(false);

  if (!response.ok) {
    setStatus(response.message || 'Could not start the download.', 'warn');
    return;
  }

  setStatus(`Saved ${response.filename}`, 'ok');
}));
