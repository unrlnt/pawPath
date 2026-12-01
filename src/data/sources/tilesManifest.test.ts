import { describe, expect, it } from 'vitest';

import { isNewerManifestFormat, parseManifest } from './tilesManifest';

const at = 'https://pawpath.example/tiles/manifest.json';

describe('tiles manifest', () => {
  it('reads the per-tile template relative to the manifest', () => {
    expect(
      parseManifest({ tiles: 'v/20261130-0706/{z}/{x}/{y}.pbf', schema: 'abc', builtAt: '2026-11-30T07:07:59Z' }, at),
    ).toEqual({
      url: 'https://pawpath.example/tiles/v/20261130-0706/{z}/{x}/{y}.pbf',
      schema: 'abc',
      builtAt: '2026-11-30T07:07:59Z',
    });
  });

  it('still reads an older .pmtiles manifest', () => {
    expect(parseManifest({ url: 'pawpath-20261123-1951.pmtiles' }, at)?.url).toBe(
      'https://pawpath.example/tiles/pawpath-20261123-1951.pmtiles',
    );
  });

  it('accepts an absolute template on another host (a mirror)', () => {
    expect(parseManifest({ tiles: 'https://cdn.example/t/{z}/{x}/{y}.pbf' }, at)?.url).toBe(
      'https://cdn.example/t/{z}/{x}/{y}.pbf',
    );
  });

  it('refuses a manifest that does not say where the tiles are', () => {
    expect(parseManifest({ builtAt: 'x' }, at)).toBeUndefined();
    expect(parseManifest(null, at)).toBeUndefined();
  });

  it('reads format 2 and earlier manifests without a format', () => {
    expect(parseManifest({ format: 2, tiles: 'v/1/{z}/{x}/{y}.pbf' }, at)).toBeDefined();
    expect(isNewerManifestFormat({ url: 'a.pmtiles' })).toBe(false);
  });

  it('treats a newer format as unreadable (the app is outdated)', () => {
    expect(isNewerManifestFormat({ format: 3, tiles: 'v/1/{z}/{x}/{y}.pbf' })).toBe(true);
    expect(parseManifest({ format: 3, tiles: 'v/1/{z}/{x}/{y}.pbf' }, at)).toBeUndefined();
  });
});
