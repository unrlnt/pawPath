import { describe, expect, it } from 'vitest';

import { nearestLineM } from './edit';
import type { LngLat } from './route';

// An east–west footway in Almere; 1 m north ≈ 0.000009° of latitude.
const path: LngLat[] = [
  [5.2640, 52.3500],
  [5.2660, 52.3500],
];
const north = (m: number): LngLat => [5.265, 52.35 + m / 111_320];

describe('distance from the report cross to a path line', () => {
  it('finds a cross right on the line', () => {
    expect(nearestLineM(north(0), [path], 2)).toBeCloseTo(0, 1);
  });
  it('measures a cross beside the line', () => {
    expect(nearestLineM(north(1.5), [path], 2)).toBeCloseTo(1.5, 1);
  });
  it('says nothing when the cross is clear of every line', () => {
    expect(nearestLineM(north(3), [path], 2)).toBeUndefined();
    expect(nearestLineM(north(0), [], 2)).toBeUndefined();
  });
  it('takes the nearest of several lines', () => {
    const other: LngLat[] = [
      [5.2650, 52.34999],
      [5.2650, 52.35002],
    ]; // crosses the point
    expect(nearestLineM(north(1), [path, other], 2)).toBeCloseTo(0, 1);
  });
  it('ignores a line beyond the end of a segment', () => {
    expect(nearestLineM([5.2662, 52.35], [path], 2)).toBeUndefined(); // ~14 m past the end
  });
});
