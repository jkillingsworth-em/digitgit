import { test } from 'node:test';
import assert from 'node:assert/strict';
import { binBarcode, findBin, knownBins } from '../utils/binCodes.ts';

test('bin barcodes read like Sage bin codes', () => {
  assert.equal(binBarcode('WAREHOUSE J', 'ROW-R'), 'J-ROW-R');
  assert.equal(binBarcode('WAREHOUSE J', ''), 'J-DEFAULT');
  assert.equal(binBarcode('B', 'DEFAULT'), 'B-DEFAULT');
  assert.equal(binBarcode('B', 'B7-SH-A'), 'B7-SH-A');
  assert.equal(binBarcode('A', 'S1-SH-C'), 'S1-SH-C');
  assert.equal(binBarcode('WAREHOUSE C', 'C2'), 'C2');
  assert.equal(binBarcode('B', 'OFFICE'), 'B-OFFICE');
});

test('known bins include saved bins, bins in use, and DEFAULT; scans resolve to location + bin', () => {
  const locations = [{ id: 'wh-j', name: 'WAREHOUSE J', subLocations: ['ROW-R'] }, { id: 'prod', name: 'B', subLocations: ['B7-SH-A'] }];
  const stock = [{ locationId: 'wh-j', subLocationDetail: 'loft-2', source: 'OH' }, { locationId: 'prod', subLocationDetail: 'B9-PO', source: 'PO' }];
  const bins = knownBins(locations, stock);
  assert.deepEqual(bins.map(b => b.barcode), ['B-DEFAULT', 'B7-SH-A', 'B9-PO', 'J-DEFAULT', 'J-LOFT-2', 'J-ROW-R']);
  assert.deepEqual(findBin('j - row-r', bins), { locationId: 'wh-j', locationName: 'WAREHOUSE J', bin: 'ROW-R', barcode: 'J-ROW-R' });
  assert.equal(findBin('B7-SH-A', bins)?.locationId, 'prod');
  assert.equal(findBin('563-20-1000', bins), undefined);
});
