import assert from 'node:assert/strict';

// Recorded SHA-256 at 230e906 and the exact version changing only the GL
// renderer label. Do not accept the historical value for any other source.
const rendererLabelChange = {
  workload: [
    '98c4418a7aed0157934415c14dd57fd27ed8700d272b7291b97a8c40589492bd',
    '861e79493d9a095823bc449e9c90f6971a0b4fbb0ae63e7c68cb9e966d829d13'
  ],
  sustained: [
    '12cf5cc029c437c9e4c79f9a4b2f919b97254c607f3dc2e924ac9660cfc2354e',
    '3cd91cd99dc597512dd625500f51cdfd3e0f40f33166a53e05ee3fa8ed3e2bdf'
  ],
  visibility: [
    '897a807e4150eec064ffae47ab3237c71500983bb70094df97e34f6d913ce892',
    'bf87c06da1b989170123648fd7b39a9b2b65bdd96905192340852e88833b0cc9'
  ]
};

export function checkWorkloadDigest(name, manifest, current) {
  const recorded = manifest[name + 'Digest'];
  const [previous, updated] = rendererLabelChange[name];
  if (!Object.hasOwn(manifest, 'rendererSource') && recorded === previous && current === updated) return;
  assert.equal(recorded, current, name + ' workload content changed');
}
