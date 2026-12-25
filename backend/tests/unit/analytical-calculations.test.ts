import { describe, expect, it } from 'vitest';
import {
  calculateCalibrationRegression,
  calculateExpandedUncertainty,
  calculateInternalStandardCalibration,
  calculatePrecisionStats,
  calculateSpikeRecoveryPercent,
  calculateStandardAddition,
  quantifyFromCalibration,
  quantifyInternalStandard,
} from '../../src/modules/analytical-chemistry/analytical-calculations.js';

describe('Y21.6 — Analytical Chemistry Scientific Calculations', () => {
  it('computes exact OLS calibration curve, R^2, and ICH Q2(R1) LOD/LOQ', () => {
    const res = calculateCalibrationRegression(
      [
        { level: 'S1', concentration: 1, response: 100 },
        { level: 'S2', concentration: 5, response: 500 },
        { level: 'S3', concentration: 10, response: 1000 },
        { level: 'S4', concentration: 20, response: 2000 },
      ],
      'linear_ols'
    );
    expect(res.slope).toBeCloseTo(100, 6);
    expect(res.intercept).toBeCloseTo(0, 6);
    expect(res.rSquared).toBeCloseTo(1, 6);
    expect(res.calculatedLod).toBeCloseTo(0, 6);
    expect(res.calculatedLoq).toBeCloseTo(0, 6);
  });

  it('computes weighted 1/x and 1/x^2 calibration regression and rejects non-positive x', () => {
    const res = calculateCalibrationRegression(
      [
        { concentration: 1, response: 102 },
        { concentration: 5, response: 498 },
        { concentration: 10, response: 1005 },
        { concentration: 20, response: 1995 },
      ],
      'weighted_1_x2'
    );
    expect(res.slope).toBeGreaterThan(99);
    expect(res.slope).toBeLessThan(101);
    expect(res.calculatedLod).toBeGreaterThan(0);
    expect(res.calculatedLoq).toBeCloseTo(res.calculatedLod! * (10 / 3.3), 6);

    expect(() =>
      calculateCalibrationRegression(
        [
          { concentration: 0, response: 0 },
          { concentration: 5, response: 500 },
          { concentration: 10, response: 1000 },
        ],
        'weighted_1_x'
      )
    ).toThrow(/konsantrasyon > 0/i);
  });

  it('computes quantification with dilution correction, spike recovery, %RSD precision, and expanded uncertainty', () => {
    const q = quantifyFromCalibration({
      rawSignal: 550,
      slope: 100,
      intercept: 50,
      dilutionFactor: 4,
    });
    expect(q.measuredConcentration).toBeCloseTo(5, 6);
    expect(q.dilutionCorrectedConcentration).toBeCloseTo(20, 6);

    const rec = calculateSpikeRecoveryPercent({
      spikedConcentration: 14.8,
      unspikedConcentration: 5.0,
      addedConcentration: 10.0,
    });
    expect(rec).toBeCloseTo(98.0, 4);

    const prec = calculatePrecisionStats([10.0, 10.2, 9.8]);
    expect(prec.mean).toBeCloseTo(10.0, 6);
    expect(prec.sd).toBeCloseTo(0.2, 6);
    expect(prec.rsdPercent).toBeCloseTo(2.0, 6);

    const unc = calculateExpandedUncertainty({
      uRepeatability: 0.3,
      uCalibration: 0.4,
      coverageFactor: 2,
    });
    expect(unc.combinedUncertainty).toBeCloseTo(0.5, 6);
    expect(unc.expandedUncertainty).toBeCloseTo(1.0, 6);
  });

  it('Y21.6.1: verifies weighted regression independent reference values, replicate standards, residuals, and unit-consistent LOD/LOQ', () => {
    // Replicate standards with 1/x weighting:
    // x = [1, 1, 2, 2, 4, 4], y = [2.1, 1.9, 4.2, 3.8, 8.1, 7.9]
    // Independent hand calculation:
    // w = [1, 1, 0.5, 0.5, 0.25, 0.25], sumW = 3.5
    // sum(w*x) = 1+1+1+1+1+1 = 6 -> meanX_w = 6 / 3.5 = 12/7
    // sum(w*y) = 2.1+1.9 + 0.5*(4.2+3.8) + 0.25*(8.1+7.9) = 4 + 4 + 4 = 12 -> meanY_w = 12 / 3.5 = 24/7
    // Since meanY_w / meanX_w = 2 and each level's average y = 2*x, slope = 2.0, intercept = 0.0!
    const points = [
      { concentration: 1, response: 2.1 },
      { concentration: 1, response: 1.9 },
      { concentration: 2, response: 4.2 },
      { concentration: 2, response: 3.8 },
      { concentration: 4, response: 8.1 },
      { concentration: 4, response: 7.9 },
    ];
    const res = calculateCalibrationRegression(points, 'weighted_1_x');
    expect(res.slope).toBeCloseTo(2.0, 10);
    expect(res.intercept).toBeCloseTo(0.0, 10);
    expect(res.residuals).toHaveLength(6);
    // Unweighted residuals are [+0.1, -0.1, +0.2, -0.2, +0.1, -0.1]
    // sum(e^2) = 0.01 + 0.01 + 0.04 + 0.04 + 0.01 + 0.01 = 0.12
    // residualSd = sqrt(0.12 / 4) = sqrt(0.03)
    const expectedResidualSd = Math.sqrt(0.03);
    expect(res.residualSd).toBeCloseTo(expectedResidualSd, 10);
    expect(res.calculatedLod).toBeCloseTo((3.3 * expectedResidualSd) / 2.0, 10);
    expect(res.calculatedLoq).toBeCloseTo((10.0 * expectedResidualSd) / 2.0, 10);
    expect(res.slopeSe).toBeGreaterThan(0);
    expect(res.interceptSe).toBeGreaterThan(0);
    expect(res.minConcentration).toBe(1);
    expect(res.maxConcentration).toBe(4);
    expect(res.maxRelativeResidualPercent).toBeCloseTo(5.26315789, 5);
  });

  it('Y21.6.1: flags out-of-range / negative quantification and rejects invalid inputs', () => {
    expect(
      quantifyFromCalibration({
        rawSignal: 10,
        slope: 100,
        intercept: 50,
        dilutionFactor: 2,
        calibrationRange: { min: 1, max: 20 },
      }).outOfRange
    ).toBe('below_zero');

    expect(
      quantifyFromCalibration({
        rawSignal: 100,
        slope: 100,
        intercept: 50,
        dilutionFactor: 2,
        calibrationRange: { min: 1, max: 20 },
      }).outOfRange
    ).toBe('below_range');

    expect(
      quantifyFromCalibration({
        rawSignal: 2500,
        slope: 100,
        intercept: 50,
        dilutionFactor: 2,
        calibrationRange: { min: 1, max: 20 },
      }).outOfRange
    ).toBe('above_range');

    expect(() =>
      calculateCalibrationRegression(
        [
          { concentration: -1, response: 10 },
          { concentration: 5, response: 50 },
          { concentration: 10, response: 100 },
        ],
        'linear_ols'
      )
    ).toThrow(/negatif|>= 0/i);

    expect(() =>
      calculateCalibrationRegression(
        [
          { concentration: 5, response: 50 },
          { concentration: 5, response: 52 },
          { concentration: 5, response: 48 },
        ],
        'linear_ols'
      )
    ).toThrow(/farklı olmalıdır/i);

    expect(() =>
      quantifyFromCalibration({ rawSignal: Number.NaN, slope: 100, intercept: 0, dilutionFactor: 1 })
    ).toThrow(/sonlu/i);

    expect(() =>
      quantifyFromCalibration({ rawSignal: 100, slope: 0, intercept: 0, dilutionFactor: 1 })
    ).toThrow(/0 olamaz/i);

    expect(() => calculatePrecisionStats([10, Number.POSITIVE_INFINITY])).toThrow(/sonlu/i);
    expect(() => calculateExpandedUncertainty({ uRepeatability: -0.1 })).toThrow(/negatif/i);
    expect(() => calculateExpandedUncertainty({ uRepeatability: 0.2, coverageFactor: 0 })).toThrow(/0’dan büyük/i);
  });

  it('Y21.6.2: computes standard addition (constant & variable volume), x-intercept, volume/dilution correction, and rejects invalid curves', () => {
    // Constant volume: V0 = 10 mL -> Vf = 50 mL, DF = 2
    // True C_meas = 5 mg/L, slope = 20, intercept = 100 -> Y = 20 * C_added + 100
    // Sample conc = 5 * (50 / 10) * 2 = 50 mg/L
    const saConst = calculateStandardAddition({
      mode: 'constant_volume',
      sampleVolumeMl: 10,
      finalVolumeMl: 50,
      dilutionFactor: 2,
      points: [
        { concentration: 0, response: 100 },
        { concentration: 5, response: 200 },
        { concentration: 10, response: 300 },
        { concentration: 15, response: 400 },
      ],
    });
    expect(saConst.slope).toBeCloseTo(20, 8);
    expect(saConst.intercept).toBeCloseTo(100, 8);
    expect(saConst.xIntercept).toBeCloseTo(-5, 8);
    expect(saConst.measuredConcentration).toBeCloseTo(5, 8);
    expect(saConst.volumeCorrectionFactor).toBeCloseTo(5, 8);
    expect(saConst.sampleConcentration).toBeCloseTo(50, 8);
    expect(saConst.outOfRange).toBe('in_range');

    // Variable volume: V0 = 10 mL, C_std = 100 mg/L, V_std = [0, 0.5, 1.0, 2.0] mL
    // V_i = [10, 10.5, 11.0, 12.0], C_added_norm = [0, 5, 10, 20]
    // True C_0 = 5 mg/L, slope = 20 -> Y_corr = 20 * C_added_norm + 100
    // Raw signals Y_i = Y_corr * (V0 / V_i)
    const saVar = calculateStandardAddition({
      mode: 'variable_volume',
      sampleVolumeMl: 10,
      standardConcentration: 100,
      dilutionFactor: 3,
      points: [
        { concentration: 0, addedStandardVolumeMl: 0, response: 100 * (10 / 10) },
        { concentration: 5, addedStandardVolumeMl: 0.5, response: 200 * (10 / 10.5) },
        { concentration: 10, addedStandardVolumeMl: 1.0, response: 300 * (10 / 11.0) },
        { concentration: 20, addedStandardVolumeMl: 2.0, response: 500 * (10 / 12.0) },
      ],
    });
    expect(saVar.slope).toBeCloseTo(20, 8);
    expect(saVar.intercept).toBeCloseTo(100, 8);
    expect(saVar.xIntercept).toBeCloseTo(-5, 8);
    expect(saVar.measuredConcentration).toBeCloseTo(5, 8);
    expect(saVar.sampleConcentration).toBeCloseTo(15, 8);

    // Out of range: above_range when C_meas > max added conc, below_zero when intercept < 0
    const above = calculateStandardAddition({
      points: [
        { concentration: 0, response: 100 },
        { concentration: 1, response: 110 },
        { concentration: 2, response: 120 },
      ],
    });
    expect(above.outOfRange).toBe('above_range');

    const belowZero = calculateStandardAddition({
      points: [
        { concentration: 5, response: 40 },
        { concentration: 10, response: 90 },
        { concentration: 15, response: 140 },
      ],
    });
    expect(belowZero.outOfRange).toBe('below_zero');

    // Reject zero/negative slope, insufficient points, negative concentration
    expect(() =>
      calculateStandardAddition({
        points: [
          { concentration: 0, response: 100 },
          { concentration: 5, response: 100 },
          { concentration: 10, response: 100 },
        ],
      })
    ).toThrow(/pozitif/i);

    expect(() =>
      calculateStandardAddition({
        points: [
          { concentration: 0, response: 200 },
          { concentration: 5, response: 150 },
          { concentration: 10, response: 100 },
        ],
      })
    ).toThrow(/pozitif/i);

    expect(() =>
      calculateStandardAddition({
        points: [
          { concentration: 0, response: 100 },
          { concentration: 5, response: 200 },
        ],
      })
    ).toThrow(/en az 3/i);

    expect(() =>
      calculateStandardAddition({
        points: [
          { concentration: -1, response: 80 },
          { concentration: 5, response: 200 },
          { concentration: 10, response: 300 },
        ],
      })
    ).toThrow(/negatif|>= 0/i);
  });

  it('Y21.6.2: computes internal standard calibration & quantification and rejects invalid IS signals/data', () => {
    // C_IS = 10 mg/L, F = 2.0, intercept = 0 -> R = 2.0 * (C_analyte / C_IS)
    const isCal = calculateInternalStandardCalibration(
      [
        { concentration: 5, response: 100, internalStandardSignal: 100 },
        { concentration: 10, response: 200, internalStandardSignal: 100 },
        { concentration: 20, response: 400, internalStandardSignal: 100 },
        { concentration: 40, response: 800, internalStandardSignal: 100 },
      ],
      10
    );
    expect(isCal.slope).toBeCloseTo(2.0, 8);
    expect(isCal.intercept).toBeCloseTo(0.0, 8);
    expect(isCal.rSquared).toBeCloseTo(1.0, 8);
    expect(isCal.signalRatios).toEqual([1, 2, 4, 8]);

    // Sample: analyteSignal = 300, IS signal = 150 -> R = 2.0 -> Q = 1.0 -> C_meas = 10, DF 4 -> 40
    const q = quantifyInternalStandard({
      analyteSignal: 300,
      internalStandardSignal: 150,
      internalStandardConcentration: 10,
      slope: isCal.slope,
      intercept: isCal.intercept,
      dilutionFactor: 4,
      calibrationRatioRange: { min: isCal.minConcentration, max: isCal.maxConcentration },
    });
    expect(q.signalRatio).toBeCloseTo(2.0, 8);
    expect(q.measuredConcentration).toBeCloseTo(10, 8);
    expect(q.dilutionCorrectedConcentration).toBeCloseTo(40, 8);
    expect(q.outOfRange).toBe('in_range');

    // Reject zero/negative IS signal, negative analyte signal, missing IS data
    expect(() =>
      calculateInternalStandardCalibration(
        [
          { concentration: 5, response: 100, internalStandardSignal: 0 },
          { concentration: 10, response: 200, internalStandardSignal: 100 },
          { concentration: 20, response: 400, internalStandardSignal: 100 },
        ],
        10
      )
    ).toThrow(/0 veya negatif/i);

    expect(() =>
      calculateInternalStandardCalibration(
        [
          { concentration: 5, response: -10, internalStandardSignal: 100 },
          { concentration: 10, response: 200, internalStandardSignal: 100 },
          { concentration: 20, response: 400, internalStandardSignal: 100 },
        ],
        10
      )
    ).toThrow(/negatif|>= 0/i);

    expect(() =>
      calculateInternalStandardCalibration(
        [
          { concentration: 5, response: 100 },
          { concentration: 10, response: 200, internalStandardSignal: 100 },
          { concentration: 20, response: 400, internalStandardSignal: 100 },
        ],
        10
      )
    ).toThrow(/zorunludur/i);

    expect(() =>
      quantifyInternalStandard({
        analyteSignal: 100,
        internalStandardSignal: 0,
        internalStandardConcentration: 10,
        slope: 2,
        intercept: 0,
        dilutionFactor: 1,
      })
    ).toThrow(/0 veya negatif/i);
  });

  it('Y21.6.3: verifies independent hand-calculated standard addition reference (x-intercept & Miller-Miller SE), inconsistent volume rejection, and variable-C_IS internal standard', () => {
    // Independent hand-calculated dataset:
    // x = [0, 2, 4, 6], y = [11, 19, 29, 37] -> m = 4.4, b = 10.8, s_yx = sqrt(0.4)
    // C_meas = 27/11, V0 = 5 mL -> Vf = 25 mL (5x), DF = 2 -> C_sample = 270/11
    const sa = calculateStandardAddition({
      mode: 'constant_volume',
      sampleVolumeMl: 5,
      finalVolumeMl: 25,
      dilutionFactor: 2,
      points: [
        { concentration: 0, response: 11 },
        { concentration: 2, response: 19 },
        { concentration: 4, response: 29 },
        { concentration: 6, response: 37 },
      ],
    });
    const expectedSyx = Math.sqrt(0.4);
    const expectedSe = (expectedSyx / 4.4) * Math.sqrt(0.25 + (24 * 24) / (4.4 * 4.4 * 20));
    expect(sa.slope).toBeCloseTo(4.4, 10);
    expect(sa.intercept).toBeCloseTo(10.8, 10);
    expect(sa.xIntercept).toBeCloseTo(-27 / 11, 10);
    expect(sa.measuredConcentration).toBeCloseTo(27 / 11, 10);
    expect(sa.sampleConcentration).toBeCloseTo(270 / 11, 10);
    expect(sa.concentrationSe).toBeCloseTo(expectedSe, 10);
    expect(sa.sampleConcentrationSe).toBeCloseTo(expectedSe * 10, 10);

    // Reject inconsistent totalVolumeMl vs V0 + addedStandardVolumeMl
    expect(() =>
      calculateStandardAddition({
        mode: 'variable_volume',
        sampleVolumeMl: 10,
        standardConcentration: 100,
        points: [
          { concentration: 0, addedStandardVolumeMl: 0, totalVolumeMl: 10, response: 100 },
          { concentration: 5, addedStandardVolumeMl: 1, totalVolumeMl: 15, response: 200 },
          { concentration: 10, addedStandardVolumeMl: 2, totalVolumeMl: 12, response: 300 },
        ],
      })
    ).toThrow(/tutarlı olmalıdır/i);

    // Internal standard with varying C_IS across standards
    const isCal = calculateInternalStandardCalibration([
      { concentration: 4, response: 80, internalStandardSignal: 100, internalStandardConcentration: 2 }, // Q=2, R=0.8
      { concentration: 12, response: 240, internalStandardSignal: 100, internalStandardConcentration: 4 }, // Q=3, R=2.4 -> wait: if R=0.4*Q, 2->0.8, 3->1.2
      { concentration: 20, response: 400, internalStandardSignal: 100, internalStandardConcentration: 5 }, // Q=4, R=4.0 -> let's use exact linear R = 0.5*Q + 0.1
    ].map((p, i) => ({
      ...p,
      response: (0.5 * (p.concentration / p.internalStandardConcentration) + 0.1) * p.internalStandardSignal,
    })));
    expect(isCal.slope).toBeCloseTo(0.5, 10);
    expect(isCal.intercept).toBeCloseTo(0.1, 10);
  });
});
