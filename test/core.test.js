const test = require('node:test');
const assert = require('node:assert/strict');

const core = require('../src/core.js');

test('selects the newest PDF resource from performance entries', () => {
  const entries = [
    { name: 'https://vit.codetantra.com/js/pdfjs/pdf.min.js', startTime: 10 },
    { name: 'https://ct-public-bucket.s3.ap-south-1.amazonaws.com/dmi/t-off/1472/81239/old.pdf?X-Amz-Expires=899', startTime: 20 },
    { name: 'https://ct-public-bucket.s3.ap-south-1.amazonaws.com/dmi/t-off/1472/81239/new.pdf?X-Amz-Expires=899', startTime: 40 },
    { name: 'https://example.com/not-the-answer.pdf', startTime: 50 },
  ];

  assert.equal(
    core.selectPdfUrl(entries),
    'https://ct-public-bucket.s3.ap-south-1.amazonaws.com/dmi/t-off/1472/81239/new.pdf?X-Amz-Expires=899'
  );
});

test('removes duplicate PDF resources while preserving newest-first order', () => {
  const repeated = 'https://ct-public-bucket.s3.ap-south-1.amazonaws.com/dmi/t-off/1472/81239/script.pdf?X-Amz-Signature=abc';
  const entries = [
    { name: repeated, startTime: 20 },
    { name: repeated, startTime: 40 },
    { name: 'https://ct-public-bucket.s3.ap-south-1.amazonaws.com/dmi/t-off/1472/81239/annotated.pdf?X-Amz-Signature=def', startTime: 30 },
  ];

  assert.deepEqual(core.findPdfCandidates(entries), [
    repeated,
    'https://ct-public-bucket.s3.ap-south-1.amazonaws.com/dmi/t-off/1472/81239/annotated.pdf?X-Amz-Signature=def',
  ]);
});

test('builds a filesystem-safe answer sheet filename', () => {
  assert.equal(
    core.buildDownloadFilename({
      title: 'FAT_VL2025260502752_BITE301L_KRISHNAMOORTHY N_APR26 [#81239] / DIVYAM AGRAWAL',
      responseLabel: 'Evaluator 1: Annotated Response',
      testId: '81239',
    }),
    'CodeTantra-81239-Evaluator-1-Annotated-Response-FAT_VL2025260502752_BITE301L_KRISHNAMOORTHY-N_APR26.pdf'
  );
});

test('extracts the test id from a CodeTantra result URL', () => {
  assert.equal(core.extractTestId('https://vit.codetantra.com/secure/tests/mr.jsp?tsi=81239'), '81239');
});

test('builds the download request state for the active result page', () => {
  const state = core.buildDownloadState({
    entries: [
      { name: 'https://ct-public-bucket.s3.ap-south-1.amazonaws.com/dmi/t-off/1472/81239/script.pdf?X-Amz-Signature=abc', startTime: 80 },
    ],
    pageUrl: 'https://vit.codetantra.com/secure/tests/mr.jsp?tsi=81239',
    title: 'FAT_VL2025260502752_BITE301L_KRISHNAMOORTHY N_APR26 [#81239]\nDIVYAM AGRAWAL [24BIT0423] - divyam.agrawal2024@vitstudent.ac.in',
    responseLabel: 'Original Response',
  });

  assert.deepEqual(state, {
    ok: true,
    url: 'https://ct-public-bucket.s3.ap-south-1.amazonaws.com/dmi/t-off/1472/81239/script.pdf?X-Amz-Signature=abc',
    filename: 'CodeTantra-81239-Original-Response-FAT_VL2025260502752_BITE301L_KRISHNAMOORTHY-N_APR26.pdf',
  });
});

test('builds an annotated render state with a cleaned label filename', () => {
  const state = core.buildDownloadState({
    entries: [
      { name: 'https://ct-public-bucket.s3.ap-south-1.amazonaws.com/dmi/t-off/1472/81239/script.pdf?X-Amz-Signature=abc', startTime: 80 },
    ],
    pageUrl: 'https://vit.codetantra.com/secure/tests/mr.jsp?tsi=81239',
    title: 'FAT_VL2025260502752_BITE301L_KRISHNAMOORTHY N_APR26 [#81239]',
    responseLabel: 'Evaluator 1: Annotated\n                                            Response',
    downloadMode: 'annotated',
    hasAnnotations: true,
  });

  assert.deepEqual(state, {
    ok: true,
    mode: 'annotated',
    filename: 'CodeTantra-81239-Evaluator-1-Annotated-Response-FAT_VL2025260502752_BITE301L_KRISHNAMOORTHY-N_APR26.pdf',
  });
});

test('reports when annotated export is requested without annotation data', () => {
  assert.deepEqual(
    core.buildDownloadState({
      entries: [
        { name: 'https://ct-public-bucket.s3.ap-south-1.amazonaws.com/dmi/t-off/1472/81239/script.pdf?X-Amz-Signature=abc', startTime: 80 },
      ],
      pageUrl: 'https://vit.codetantra.com/secure/tests/mr.jsp?tsi=81239',
      title: 'FAT [#81239]',
      responseLabel: 'Evaluator 1: Annotated Response',
      downloadMode: 'annotated',
      hasAnnotations: false,
    }),
    {
      ok: false,
      message: 'No annotated response data was found on this result page.',
    }
  );
});

test('creates a PDF document from JPEG page images', () => {
  const pdfBytes = core.createPdfFromJpegs([
    {
      bytes: Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
      width: 10,
      height: 20,
    },
    {
      bytes: Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
      width: 30,
      height: 40,
    },
  ]);
  const pdfText = Buffer.from(pdfBytes).toString('latin1');

  assert.match(pdfText, /^%PDF-1\.4/);
  assert.match(pdfText, /\/Count 2/);
  assert.match(pdfText, /\/Width 10/);
  assert.match(pdfText, /\/Height 40/);
  assert.match(pdfText, /\/Filter \/DCTDecode/);
  assert.match(pdfText, /%%EOF/);
});

test('reports when no active answer PDF has been loaded yet', () => {
  assert.deepEqual(
    core.buildDownloadState({
      entries: [{ name: 'https://vit.codetantra.com/js/pdfjs/pdf.min.js', startTime: 1 }],
      pageUrl: 'https://vit.codetantra.com/secure/tests/mr.jsp?tsi=81239',
      title: 'My Results',
      responseLabel: 'Original Response',
    }),
    {
      ok: false,
      message: 'No answer PDF found yet. Wait for the Answer Script viewer to load, then try again.',
    }
  );
});
