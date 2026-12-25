import { describe, expect, it } from 'vitest';
import { sanitizeCsvCell } from '../../src/modules/datasets/datasets.csv.js';
import {
  computeDescriptiveStats,
  computeQuantileType7,
} from '../../src/modules/datasets/datasets.summary.js';

describe('datasets.summary — Pure descriptive statistics & CSV safety', () => {
  it('handles n = 0 with missing values cleanly', () => {
    const stats = computeDescriptiveStats([], 4, { lowerBound: 0, upperBound: 100 });
    expect(stats).toEqual({
      n: 0,
      missingCount: 4,
      mean: null,
      sd: null,
      se: null,
      median: null,
      q1: null,
      q3: null,
      iqr: null,
      min: null,
      max: null,
      cvPercent: null,
      outOfRangeCount: 0,
    });
  });

  it('handles n = 1 (sd, se, cvPercent must be null)', () => {
    const stats = computeDescriptiveStats([42.5], 1, { lowerBound: 50, upperBound: 100 });
    expect(stats.n).toBe(1);
    expect(stats.missingCount).toBe(1);
    expect(stats.mean).toBe(42.5);
    expect(stats.sd).toBeNull();
    expect(stats.se).toBeNull();
    expect(stats.cvPercent).toBeNull();
    expect(stats.median).toBe(42.5);
    expect(stats.q1).toBe(42.5);
    expect(stats.q3).toBe(42.5);
    expect(stats.iqr).toBe(0);
    expect(stats.min).toBe(42.5);
    expect(stats.max).toBe(42.5);
    expect(stats.outOfRangeCount).toBe(1);
  });

  it('returns cvPercent = null when mean === 0', () => {
    const stats = computeDescriptiveStats([-5, 5], 0);
    expect(stats.n).toBe(2);
    expect(stats.mean).toBe(0);
    expect(stats.sd).toBeCloseTo(Math.sqrt(50), 10);
    expect(stats.se).toBeCloseTo(5, 10);
    expect(stats.cvPercent).toBeNull();
  });

  it('computes sample SD (n-1), SE, R Type-7 quartiles/IQR, CV%, and tolerance out-of-range count', () => {
    // [1, 2, 3, 4]: mean=2.5, sample var=5/3, sd=sqrt(5/3), se=sd/2
    // R Type-7 quantiles: Q1=1.75, Median=2.5, Q3=3.25, IQR=1.5
    const stats = computeDescriptiveStats([4, 1, 3, 2], 2, { lowerBound: 1.5, upperBound: 3.5 });
    expect(stats.n).toBe(4);
    expect(stats.missingCount).toBe(2);
    expect(stats.mean).toBeCloseTo(2.5, 10);
    expect(stats.sd).toBeCloseTo(Math.sqrt(5 / 3), 10);
    expect(stats.se).toBeCloseTo(Math.sqrt(5 / 3) / 2, 10);
    expect(stats.q1).toBeCloseTo(1.75, 10);
    expect(stats.median).toBeCloseTo(2.5, 10);
    expect(stats.q3).toBeCloseTo(3.25, 10);
    expect(stats.iqr).toBeCloseTo(1.5, 10);
    expect(stats.min).toBe(1);
    expect(stats.max).toBe(4);
    expect(stats.cvPercent).toBeCloseTo((Math.sqrt(5 / 3) / 2.5) * 100, 10);
    // 1 < 1.5 and 4 > 3.5 => 2 out of range
    expect(stats.outOfRangeCount).toBe(2);
  });

  it('matches R Type-7 quantile for odd-length sorted arrays', () => {
    const arr = [10, 20, 30, 40, 50];
    expect(computeQuantileType7(arr, 0.25)).toBe(20);
    expect(computeQuantileType7(arr, 0.5)).toBe(30);
    expect(computeQuantileType7(arr, 0.75)).toBe(40);
  });

  it('protects CSV/TSV cells from formula injection while preserving negative numbers intact', () => {
    // Negative numbers MUST NOT be altered
    expect(sanitizeCsvCell(-12.4, ',')).toBe('-12.4');
    expect(sanitizeCsvCell('-12.4', ',')).toBe('-12.4');
    expect(sanitizeCsvCell('-0.005', ',')).toBe('-0.005');
    expect(sanitizeCsvCell('-1.2e-4', ',')).toBe('-1.2e-4');

    // Formula-leading strings MUST be neutralized with leading single quote
    expect(sanitizeCsvCell('=SUM(A1:A2)', ',')).toBe("'=SUM(A1:A2)");
    expect(sanitizeCsvCell('+1+1', ',')).toBe("'+1+1");
    expect(sanitizeCsvCell('@cmd', ',')).toBe("'@cmd");
    expect(sanitizeCsvCell('-cmd', ',')).toBe("'-cmd");
    expect(sanitizeCsvCell('\tmalicious', ',')).toBe("'\tmalicious");
    expect(sanitizeCsvCell('\rmalicious', ',')).toBe(`"'\rmalicious"`);

    // RFC 4180 quoting with delimiter and double quotes
    expect(sanitizeCsvCell('a, "b"', ',')).toBe('"a, ""b"""');
    expect(sanitizeCsvCell('col1\tcol2', '\t')).toBe('"col1\tcol2"');
  });
});
