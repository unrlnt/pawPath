import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { TILE_SCHEMA_ID } from '../data/schemaId';
import type { TilesManifest } from '../data/sources/tilesManifest';
import { chooseServer, coveredAt, parseMirrorRegistry, usableMirror, type MirrorEntry, type Probe } from './mirrors';

const now = Date.parse('2026-11-30T12:00:00Z');
const manifest = (over: Partial<TilesManifest> = {}): TilesManifest => ({
  url: 'https://m.example/tiles/v/20261129-0100/{z}/{x}/{y}.pbf',
  builtAt: '2026-11-29T01:40:00Z',
  schema: TILE_SCHEMA_ID,
  areas: undefined,
  ...over,
});
const NL = [3.3, 50.7, 7.3, 53.6] as const;
const BE = [2.5, 49.5, 6.4, 51.5] as const;
const almere = [5.22, 52.37] as const;
const ghent = [3.72, 51.05] as const;

describe('mirror registry', () => {
  it('the committed src/data/mirrors.json is valid', () => {
    const raw: unknown = JSON.parse(readFileSync(fileURLToPath(new URL('../data/mirrors.json', import.meta.url)), 'utf8'));
    expect(parseMirrorRegistry(raw).errors).toEqual([]);
  });

  it('keeps good entries and names what is wrong with the others', () => {
    const { mirrors, errors } = parseMirrorRegistry({
      mirrors: [
        { id: 'be-example', name: 'Example BE', manifest: 'https://be.example/tiles/manifest.json', areas: [BE], contact: '@someone' },
        { id: 'be-example', name: 'Dup', manifest: 'https://x.example/tiles/manifest.json', areas: [BE], contact: 'x' },
        { id: 'Bad Id', name: '', manifest: 'http://insecure.example/manifest.json', areas: [[5, 5, 4, 4]], contact: '' },
      ],
    });
    expect(mirrors.map((m) => m.id)).toEqual(['be-example']);
    expect(errors).toHaveLength(2);
    expect(errors[1]).toContain('manifest: an https URL');
  });
});

describe('which mirrors may be used', () => {
  it('needs per-tile files, the same schema and a recent build', () => {
    expect(usableMirror(manifest(), now)).toBe(true);
    expect(usableMirror(manifest({ url: 'https://m.example/tiles/a.pmtiles' }), now)).toBe(false);
    expect(usableMirror(manifest({ schema: 'something-older' }), now)).toBe(false);
    expect(usableMirror(manifest({ builtAt: '2026-11-01T00:00:00Z' }), now)).toBe(false);
  });
});

describe('choosing a server', () => {
  const main: Probe = { id: 'main', ms: 120, manifest: manifest({ areas: [NL] }) };
  const nlMirror = (ms: number): Probe => ({ id: 'nl-mirror', ms, manifest: manifest({ areas: [NL] }) });
  const beMirror: Probe = { id: 'be-mirror', ms: 400, manifest: manifest({ areas: [BE] }) };

  it('uses the main server when no mirror covers the walker', () => {
    expect(chooseServer(almere, main, [beMirror])).toBe('main');
  });
  it('prefers a covering mirror unless it is clearly slower', () => {
    expect(chooseServer(almere, main, [nlMirror(200)])).toBe('nl-mirror');
    expect(chooseServer(almere, main, [nlMirror(400)])).toBe('main');
  });
  it('uses a slow mirror where the main server has no data', () => {
    expect(chooseServer(ghent, { ...main, manifest: manifest({ areas: [[4.0, 52.0, 7.3, 53.6]] }) }, [beMirror])).toBe('be-mirror');
  });
  it('picks the fastest of several covering mirrors', () => {
    expect(chooseServer(almere, main, [nlMirror(260), { ...nlMirror(90), id: 'nl-fast' }])).toBe('nl-fast');
  });
  it('assumes an older main build (no areas) covers everywhere', () => {
    expect(chooseServer(almere, { ...main, manifest: manifest({ areas: undefined }) }, [nlMirror(600)])).toBe('main');
  });
  it('uses the registry areas when a mirror manifest has none', () => {
    const regOnly: Probe = { id: 'reg', ms: 100, manifest: manifest({ areas: undefined }), areas: [NL] };
    expect(chooseServer(almere, main, [regOnly])).toBe('reg');
    expect(chooseServer([5.57, 50.63], main, [regOnly])).toBe('main'); // Liège: outside the NL box
  });
});

const liege = [5.57, 50.63] as const; // outside the NL box, inside BE

describe('whether the map has data here', () => {
  const main: Probe = { id: 'main', ms: 120, manifest: manifest({ areas: [NL] }) };
  const be: MirrorEntry = { id: 'be-mirror', name: 'BE', manifest: 'https://be.example/tiles/manifest.json', areas: [BE], contact: '@be' };
  const none = new Set<string>();

  it('says nothing before the main manifest is known', () => {
    expect(coveredAt(liege, undefined, [], none)).toBeUndefined();
  });
  it('is covered inside the main server areas', () => {
    expect(coveredAt(almere, main, [], none)).toBe(true);
  });
  it('is not covered where no server has data', () => {
    expect(coveredAt(liege, main, [], none)).toBe(false);
    expect(coveredAt([-74.07, 4.71], main, [be], none)).toBe(false); // Bogotá
  });
  it('is covered by a registered mirror, unless that mirror is unavailable', () => {
    expect(coveredAt(liege, main, [be], none)).toBe(true);
    expect(coveredAt(liege, main, [be], new Set(['be-mirror']))).toBe(false);
  });
  it('treats an older main build without areas as covering everywhere', () => {
    expect(coveredAt([-74.07, 4.71], { ...main, manifest: manifest({ areas: undefined }) }, [], none)).toBe(true);
  });
});
