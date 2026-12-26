'use strict';

// Check the same URLs and signature a client sees without a GitHub account.
// A mismatch stops the publisher before any old release is removed.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { downloadPackage, fetchAsset, verifyUpdate } = require('../updates.cjs');
const config = require('../update-config.json');
const expected = verifyUpdate(require('../release/update.json'), config);

async function checkFeed(repository) {
  const url = 'https://github.com/' + repository + '/releases/latest/download/update.json';
  const response = await fetchAsset(url, AbortSignal.timeout(30000));
  const offer = verifyUpdate(await response.json(), config);
  for (const field of ['version', 'label', 'size', 'sha256']) {
    assert.equal(offer[field], expected[field], 'Unexpected public ' + field);
  }
  return offer;
}

async function verifyPublication() {
  const offer = await checkFeed(config.repository);
  // Older clients follow the GitHub redirect from the original release feed.
  await checkFeed(config.repository + '-Downloads');
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'turkcord-verify-'));
  const zip = path.join(folder, 'release.zip');
  try {
    await downloadPackage(config, offer, zip, () => {});
    console.log('Verified public Windows ZIP and signed release record for ' + offer.label);
  } finally {
    await fs.unlink(zip).catch(() => {});
    await fs.rmdir(folder);
  }
}

verifyPublication().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
