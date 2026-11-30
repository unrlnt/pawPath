import { gzipSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { fromProtocolUrl, isTileTemplate, tileUrl, unpackTile } from './tileFiles';

describe('per-tile files', () => {
  it('fills in the template', () => {
    expect(tileUrl('https://h/v/1/{z}/{x}/{y}.pbf', 14, 8455, 5363)).toBe('https://h/v/1/14/8455/5363.pbf');
    expect(isTileTemplate('https://h/v/1/{z}/{x}/{y}.pbf')).toBe(true);
    expect(isTileTemplate('https://h/pawpath-1.pmtiles')).toBe(false);
  });

  it('unpacks gzip, and passes through bytes a host already unpacked', async () => {
    const raw = new TextEncoder().encode('vector tile bytes');
    const packed = gzipSync(raw);
    const out = await unpackTile(packed.buffer.slice(packed.byteOffset, packed.byteOffset + packed.byteLength));
    expect(new TextDecoder().decode(out)).toBe('vector tile bytes');
    expect(new TextDecoder().decode(await unpackTile(raw.buffer))).toBe('vector tile bytes');
  });

  it('reads the protocol URL', () => {
    expect(fromProtocolUrl('pawfiles://https://h/v/1/14/1/2.pbf')).toBe('https://h/v/1/14/1/2.pbf');
  });
});
