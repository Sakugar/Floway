import { describe, expect, test } from 'vitest';

import { computeTrafficShares, smoothWeights } from '../src/weights.ts';

describe('Weight smoothing', () => {
  test('empty weights return empty array', () => {
    expect(smoothWeights([])).toEqual([]);
  });

  test('all-zero weights smooth to 100 each', () => {
    expect(smoothWeights([0, 0, 0])).toEqual([100, 100, 100]);
    expect(smoothWeights([0, 0])).toEqual([100, 100]);
  });

  test('average < 10 multiplies all weights by 100', () => {
    expect(smoothWeights([1, 2, 3])).toEqual([100, 200, 300]);
    expect(smoothWeights([0, 5, 10])).toEqual([0, 500, 1000]);
    expect(smoothWeights([1, 3])).toEqual([100, 300]);
  });

  test('average >= 10 preserves weights', () => {
    expect(smoothWeights([10, 20, 30])).toEqual([10, 20, 30]);
    expect(smoothWeights([5, 15])).toEqual([5, 15]);
  });
});

describe('Traffic shares calculation', () => {
  test('empty members return empty array', () => {
    expect(computeTrafficShares([])).toEqual([]);
  });

  test('all-zero weights yield equal shares', () => {
    const members = [
      { enabled: true, weight: 0 },
      { enabled: true, weight: 0 },
    ];
    expect(computeTrafficShares(members)).toEqual([0.5, 0.5]);
  });

  test('weights 1 and 3 yield 25% and 75%', () => {
    const members = [
      { enabled: true, weight: 1 },
      { enabled: true, weight: 3 },
    ];
    expect(computeTrafficShares(members)).toEqual([0.25, 0.75]);
  });

  test('disabled members receive 0 share', () => {
    const members = [
      { enabled: false, weight: 100 },
      { enabled: true, weight: 1 },
      { enabled: true, weight: 3 },
    ];
    expect(computeTrafficShares(members)).toEqual([0, 0.25, 0.75]);
  });

  test('all disabled members receive 0 share', () => {
    const members = [
      { enabled: false, weight: 10 },
      { enabled: false, weight: 20 },
    ];
    expect(computeTrafficShares(members)).toEqual([0, 0]);
  });
});
