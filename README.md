# CodeTantra Answer PDF Downloader

Chrome/Edge extension for downloading the answer script PDF that CodeTantra already loads in a result page.

Author: Divyam Agrawal

## Install

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked**.
4. Select this folder: `C:\Users\ludic\Desktop\Codetantra paper to pdf`.

## Use

1. Log in to CodeTantra normally.
2. Open a result page like `https://vit.codetantra.com/secure/tests/mr.jsp?tsi=81239`.
3. Wait for the **Answer Script** PDF viewer to show the first page.
4. Click **Download Original PDF** or **Download Annotated PDF** on the page. The toolbar popup has the same two buttons.

Original PDFs are saved under `Downloads/CodeTantra/`. Annotated PDFs are generated from the visible CodeTantra PDF plus evaluator annotation data and are saved with the selected response type in the filename.

## Notes

- The extension does not store login credentials.
- It does not bypass CodeTantra access checks. Original export downloads the signed PDF URL that the logged-in result page has already loaded.
- Annotated export is image-based because CodeTantra stores evaluator marks as a canvas annotation layer, not as a separate PDF file.
- Signed PDF URLs expire, so refresh the result page if the download fails after the page has been open for a while.

## Release Build

Run:

```powershell
npm run dist
```

The release ZIP is written to `dist/`, which is intentionally gitignored.
