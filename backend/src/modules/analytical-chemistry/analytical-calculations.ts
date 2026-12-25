import { AppError } from '../../security/errors.js';

export type CalibrationRegressionType =
  | 'linear_ols'
  | 'weighted_1_x'
  | 'weighted_1_x2'
  | 'standard_addition'
  | 'internal_standard';

export type StandardAdditionMode = 'constant_volume' | 'variable_volume';

export interface CalibrationStandardPoint {
  level?: string | undefined;
  concentration: number;
  response: number;
  weight?: number | undefined;
  /** Required for internal_standard calibration: internal standard signal (> 0). */
  internalStandardSignal?: number | undefined;
  /** Required for internal_standard calibration: internal standard concentration (> 0). */
  internalStandardConcentration?: number | undefined;
  /** Optional for variable_volume standard addition: volume of added standard (mL). */
  addedStandardVolumeMl?: number | undefined;
  /** Optional for variable_volume standard addition: total solution volume (mL). */
  totalVolumeMl?: number | undefined;
}

export interface CalibrationRegressionResult {
  regressionType: CalibrationRegressionType;
  nPoints: number;
  slope: number;
  intercept: number;
  slopeSe: number;
  interceptSe: number;
  rSquared: number;
  /** Unweighted residual standard deviation s_{y/x} in signal units (Y). */
  residualSd: number;
  /** Weighted residual standard deviation sqrt(sum(w_i * e_i^2) / (n - 2)). */
  weightedResidualSd: number;
  residuals: number[];
  maxRelativeResidualPercent: number | null;
  minConcentration: number;
  maxConcentration: number;
  calculatedLod: number | null;
  calculatedLoq: number | null;
}

export interface StandardAdditionResult extends CalibrationRegressionResult {
  mode: StandardAdditionMode;
  /** Negative x-intercept: x_int = -intercept / slope. */
  xIntercept: number;
  /** Concentration in the measured/aliquot solution: C_meas = intercept / slope. */
  measuredConcentration: number;
  /** Sample concentration corrected for volume & dilution factor. */
  sampleConcentration: number;
  /** Standard error of C_meas (Miller & Miller x-intercept SE). */
  concentrationSe: number;
  /** Standard error of C_sample = concentrationSe * volumeCorrectionFactor * dilutionFactor. */
  sampleConcentrationSe: number;
  volumeCorrectionFactor: number;
  dilutionFactor: number;
  outOfRange: 'in_range' | 'below_zero' | 'above_range';
}

export interface InternalStandardCalibrationResult extends CalibrationRegressionResult {
  signalRatios: number[];
  concentrationRatios: number[];
  internalStandardConcentrations: number[];
}

/**
 * Computes OLS or weighted (1/x, 1/x^2) linear calibration curve.
 *
 * Regression parameters (slope, intercept, SEs) use WLS formulas:
 *   beta_1 = sum(w_i (x_i - x_bar_w)(y_i - y_bar_w)) / sum(w_i (x_i - x_bar_w)^2)
 *   beta_0 = y_bar_w - beta_1 * x_bar_w
 *
 * ICH Q2(R1)/Q2(R2) calibration-curve LOD and LOQ:
 *   LOD = 3.3 * s_{y/x} / |slope|,  LOQ = 10.0 * s_{y/x} / |slope|
 * where s_{y/x} is the unweighted residual standard deviation in signal units (Y)
 * so that LOD/LOQ always preserve concentration units (C), even under 1/x or 1/x^2 weighting.
 */
export function calculateCalibrationRegression(
  points: CalibrationStandardPoint[],
  regressionType: CalibrationRegressionType = 'linear_ols'
): CalibrationRegressionResult {
  if (points.length < 3) {
    throw new AppError(
      400,
      'INSUFFICIENT_CALIBRATION_POINTS',
      'Kalibrasyon regresyonu için en az 3 standart noktası gereklidir.'
    );
  }

  const weights = points.map((pt) => {
    if (!Number.isFinite(pt.concentration) || !Number.isFinite(pt.response)) {
      throw new AppError(400, 'INVALID_CALIBRATION_POINT', 'Standart noktaları geçerli sonlu sayılar olmalıdır.');
    }
    if (pt.concentration < 0) {
      throw new AppError(400, 'NEGATIVE_CALIBRATION_CONCENTRATION', 'Standart konsantrasyonu negatif olamaz.');
    }
    if (regressionType === 'weighted_1_x') {
      if (pt.concentration <= 0) {
        throw new AppError(400, 'WEIGHTED_REGRESSION_POSITIVE_X', '1/x ağırlıklı regresyon için konsantrasyon > 0 olmalıdır.');
      }
      return 1 / pt.concentration;
    }
    if (regressionType === 'weighted_1_x2') {
      if (pt.concentration <= 0) {
        throw new AppError(400, 'WEIGHTED_REGRESSION_POSITIVE_X', '1/x^2 ağırlıklı regresyon için konsantrasyon > 0 olmalıdır.');
      }
      return 1 / (pt.concentration * pt.concentration);
    }
    if (pt.weight !== undefined) {
      if (!Number.isFinite(pt.weight) || pt.weight <= 0) {
        throw new AppError(400, 'INVALID_CALIBRATION_WEIGHT', 'Standart nokta ağırlığı pozitif sonlu bir sayı olmalıdır.');
      }
      return pt.weight;
    }
    return 1;
  });

  const sumW = weights.reduce((acc, w) => acc + w, 0);
  const meanX = points.reduce((acc, p, i) => acc + weights[i]! * p.concentration, 0) / sumW;
  const meanY = points.reduce((acc, p, i) => acc + weights[i]! * p.response, 0) / sumW;

  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  let minConcentration = Infinity;
  let maxConcentration = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const w = weights[i]!;
    const x = points[i]!.concentration;
    const dx = x - meanX;
    const dy = points[i]!.response - meanY;
    sxx += w * dx * dx;
    sxy += w * dx * dy;
    syy += w * dy * dy;
    if (x < minConcentration) minConcentration = x;
    if (x > maxConcentration) maxConcentration = x;
  }

  if (sxx === 0) {
    throw new AppError(400, 'DEGENERATE_CALIBRATION_CURVE', 'Standart konsantrasyonları birbirinden farklı olmalıdır.');
  }

  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;

  let sseWeighted = 0;
  let sseUnweighted = 0;
  const residuals: number[] = [];
  let maxRelResidual: number | null = null;

  for (let i = 0; i < points.length; i++) {
    const pred = slope * points[i]!.concentration + intercept;
    const resid = points[i]!.response - pred;
    residuals.push(resid);
    sseWeighted += weights[i]! * resid * resid;
    sseUnweighted += resid * resid;
    if (points[i]!.response !== 0) {
      const relPct = (Math.abs(resid) / Math.abs(points[i]!.response)) * 100;
      if (maxRelResidual === null || relPct > maxRelResidual) {
        maxRelResidual = relPct;
      }
    }
  }

  const dof = points.length - 2;
  const rSquared = syy > 0 ? Math.max(0, Math.min(1, 1 - sseWeighted / syy)) : 1;
  const weightedResidualSd = Math.sqrt(sseWeighted / dof);
  const residualSd = Math.sqrt(sseUnweighted / dof);
  const slopeSe = weightedResidualSd / Math.sqrt(sxx);
  const interceptSe = weightedResidualSd * Math.sqrt(1 / sumW + (meanX * meanX) / sxx);
  const calculatedLod = slope !== 0 ? (3.3 * residualSd) / Math.abs(slope) : null;
  const calculatedLoq = slope !== 0 ? (10.0 * residualSd) / Math.abs(slope) : null;

  return {
    regressionType,
    nPoints: points.length,
    slope,
    intercept,
    slopeSe,
    interceptSe,
    rSquared,
    residualSd,
    weightedResidualSd,
    residuals,
    maxRelativeResidualPercent: maxRelResidual,
    minConcentration,
    maxConcentration,
    calculatedLod,
    calculatedLoq,
  };
}

/**
 * Standard Addition Calibration & Quantification.
 *
 * Supports two distinct physical models:
 * 1. `constant_volume`:
 *    Equal aliquots of sample (V_0) are spiked with varying standard additions and
 *    brought to a constant final volume (V_f).
 *    Regression: Y = m * C_added + b.
 *    Measured concentration in final volume: C_meas = -x_int = b / m.
 *    Sample concentration: C_sample = C_meas * (V_f / V_0) * DF.
 *
 * 2. `variable_volume`:
 *    A sample of initial volume V_0 receives direct standard additions V_std,i
 *    (total volume V_i = V_0 + V_std,i, or explicit totalVolumeMl).
 *    Signals are volume-corrected: Y_corr,i = Y_i * (V_i / V_0).
 *    Added concentration normalized to V_0: C_added,norm,i = (C_std * V_std,i) / V_0
 *    (or provided directly as `concentration` when `totalVolumeMl` is given).
 *    Regression: Y_corr = m * C_added,norm + b.
 *    Concentration in original aliquot V_0: C_meas = b / m.
 *    Sample concentration: C_sample = C_meas * DF.
 */
export function calculateStandardAddition(input: {
  points: CalibrationStandardPoint[];
  mode?: StandardAdditionMode | undefined;
  sampleVolumeMl?: number | undefined;
  finalVolumeMl?: number | undefined;
  standardConcentration?: number | undefined;
  dilutionFactor?: number | undefined;
}): StandardAdditionResult {
  const mode = input.mode ?? 'constant_volume';
  const df = input.dilutionFactor ?? 1;
  if (!Number.isFinite(df) || df <= 0) {
    throw new AppError(400, 'INVALID_DILUTION_FACTOR', 'Seyreltme faktörü 0’dan büyük olmalıdır.');
  }
  if (input.points.length < 3) {
    throw new AppError(
      400,
      'INSUFFICIENT_CALIBRATION_POINTS',
      'Standart ekleme regresyonu için en az 3 ölçüm noktası (ör. 0 + 2 ekleme seviyesi) gereklidir.'
    );
  }

  let volumeCorrectionFactor = 1;
  const normalizedPoints: CalibrationStandardPoint[] = [];

  if (mode === 'constant_volume') {
    if (input.sampleVolumeMl !== undefined || input.finalVolumeMl !== undefined) {
      if (
        input.sampleVolumeMl === undefined ||
        input.finalVolumeMl === undefined ||
        !Number.isFinite(input.sampleVolumeMl) ||
        !Number.isFinite(input.finalVolumeMl) ||
        input.sampleVolumeMl <= 0 ||
        input.finalVolumeMl <= 0
      ) {
        throw new AppError(400, 'INVALID_VOLUME_PARAMETERS', 'Sabit hacim modunda V_0 ve V_f pozitif sonlu sayılar olmalıdır.');
      }
      if (input.finalVolumeMl < input.sampleVolumeMl) {
        throw new AppError(400, 'INVALID_VOLUME_PARAMETERS', 'Son hacim (V_f) numune hacminden (V_0) küçük olamaz.');
      }
      volumeCorrectionFactor = input.finalVolumeMl / input.sampleVolumeMl;
    }

    for (const pt of input.points) {
      if (!Number.isFinite(pt.concentration) || !Number.isFinite(pt.response)) {
        throw new AppError(400, 'INVALID_CALIBRATION_POINT', 'Standart ekleme noktaları geçerli sonlu sayılar olmalıdır.');
      }
      if (pt.concentration < 0) {
        throw new AppError(400, 'NEGATIVE_CALIBRATION_CONCENTRATION', 'Eklenen standart konsantrasyonu negatif olamaz.');
      }
      if (pt.response < 0) {
        throw new AppError(400, 'NEGATIVE_SIGNAL', 'Analitik sinyal negatif olamaz.');
      }
      normalizedPoints.push({ level: pt.level, concentration: pt.concentration, response: pt.response });
    }
  } else {
    // variable_volume mode
    if (input.sampleVolumeMl === undefined || !Number.isFinite(input.sampleVolumeMl) || input.sampleVolumeMl <= 0) {
      throw new AppError(400, 'INVALID_VOLUME_PARAMETERS', 'Değişen hacim modunda başlangıç numune hacmi (V_0 > 0) zorunludur.');
    }
    const v0 = input.sampleVolumeMl;
    for (const pt of input.points) {
      if (!Number.isFinite(pt.response) || pt.response < 0) {
        throw new AppError(400, 'NEGATIVE_SIGNAL', 'Analitik sinyal geçerli ve negatif olmayan bir sayı olmalıdır.');
      }
      let totalVol = pt.totalVolumeMl;
      if (pt.addedStandardVolumeMl !== undefined) {
        if (!Number.isFinite(pt.addedStandardVolumeMl) || pt.addedStandardVolumeMl < 0) {
          throw new AppError(400, 'INVALID_VOLUME_PARAMETERS', 'Eklenen standart hacmi negatif olamaz.');
        }
        const expectedTotal = v0 + pt.addedStandardVolumeMl;
        if (totalVol !== undefined && Math.abs(totalVol - expectedTotal) > 1e-6) {
          throw new AppError(400, 'INVALID_VOLUME_PARAMETERS', 'Toplam hacim (V_i), numune hacmi (V_0) + eklenen standart hacmi (V_std) toplamıyla tutarlı olmalıdır.');
        }
        totalVol = expectedTotal;
      }
      if (totalVol === undefined || !Number.isFinite(totalVol) || totalVol < v0) {
        throw new AppError(400, 'INVALID_VOLUME_PARAMETERS', 'Değişen hacim modunda her nokta için toplam hacim (V_i >= V_0) veya eklenen hacim (V_std >= 0) gereklidir.');
      }

      let xAddedNorm = pt.concentration;
      if (pt.addedStandardVolumeMl !== undefined && input.standardConcentration !== undefined) {
        if (!Number.isFinite(input.standardConcentration) || input.standardConcentration <= 0) {
          throw new AppError(400, 'INVALID_CALIBRATION_POINT', 'Stok standart konsantrasyonu > 0 olmalıdır.');
        }
        xAddedNorm = (input.standardConcentration * pt.addedStandardVolumeMl) / v0;
      }
      if (!Number.isFinite(xAddedNorm) || xAddedNorm < 0) {
        throw new AppError(400, 'NEGATIVE_CALIBRATION_CONCENTRATION', 'Eklenen standart konsantrasyonu negatif olamaz.');
      }

      const correctedResponse = pt.response * (totalVol / v0);
      normalizedPoints.push({ level: pt.level, concentration: xAddedNorm, response: correctedResponse });
    }
  }

  const reg = calculateCalibrationRegression(normalizedPoints, 'linear_ols');
  if (reg.slope <= 0) {
    throw new AppError(400, 'NON_POSITIVE_CALIBRATION_SLOPE', 'Standart ekleme regresyon eğimi pozitif (> 0) olmalıdır.');
  }

  const xIntercept = -reg.intercept / reg.slope;
  const measuredConcentration = reg.intercept / reg.slope;
  const sampleConcentration = measuredConcentration * volumeCorrectionFactor * df;

  const meanX = normalizedPoints.reduce((acc, p) => acc + p.concentration, 0) / normalizedPoints.length;
  const meanY = normalizedPoints.reduce((acc, p) => acc + p.response, 0) / normalizedPoints.length;
  const sxx = normalizedPoints.reduce((acc, p) => acc + (p.concentration - meanX) ** 2, 0);
  const concentrationSe =
    (reg.residualSd / reg.slope) *
    Math.sqrt(1 / normalizedPoints.length + (meanY * meanY) / (reg.slope * reg.slope * sxx));
  const sampleConcentrationSe = concentrationSe * volumeCorrectionFactor * df;

  let outOfRange: 'in_range' | 'below_zero' | 'above_range' = 'in_range';
  if (measuredConcentration < 0) {
    outOfRange = 'below_zero';
  } else if (reg.maxConcentration > 0 && measuredConcentration > reg.maxConcentration) {
    outOfRange = 'above_range';
  }

  return {
    ...reg,
    regressionType: 'standard_addition',
    mode,
    xIntercept,
    measuredConcentration,
    sampleConcentration,
    concentrationSe,
    sampleConcentrationSe,
    volumeCorrectionFactor,
    dilutionFactor: df,
    outOfRange,
  };
}

/**
 * Internal Standard Calibration:
 *   Response ratio:       R_i = S_analyte,i / S_IS,i
 *   Concentration ratio:  Q_i = C_analyte,i / C_IS,i
 *   Regression:           R = F * Q + b  (F > 0 required)
 */
export function calculateInternalStandardCalibration(
  points: CalibrationStandardPoint[],
  defaultInternalStandardConcentration?: number | undefined
): InternalStandardCalibrationResult {
  if (points.length < 3) {
    throw new AppError(
      400,
      'INSUFFICIENT_CALIBRATION_POINTS',
      'İç standart kalibrasyonu için en az 3 standart noktası gereklidir.'
    );
  }

  const signalRatios: number[] = [];
  const concentrationRatios: number[] = [];
  const isConcentrations: number[] = [];
  const ratioPoints: CalibrationStandardPoint[] = [];

  for (const pt of points) {
    if (!Number.isFinite(pt.concentration) || pt.concentration < 0) {
      throw new AppError(400, 'NEGATIVE_CALIBRATION_CONCENTRATION', 'Analit standart konsantrasyonu geçerli ve >= 0 olmalıdır.');
    }
    if (!Number.isFinite(pt.response) || pt.response < 0) {
      throw new AppError(400, 'NEGATIVE_SIGNAL', 'Analit sinyali geçerli ve >= 0 olmalıdır.');
    }
    if (pt.internalStandardSignal === undefined || !Number.isFinite(pt.internalStandardSignal)) {
      throw new AppError(400, 'MISSING_INTERNAL_STANDARD_DATA', 'Her kalibrasyon noktasında iç standart sinyali (S_IS) zorunludur.');
    }
    if (pt.internalStandardSignal <= 0) {
      throw new AppError(400, 'INVALID_INTERNAL_STANDARD_SIGNAL', 'İç standart sinyali 0 veya negatif olamaz.');
    }
    const isConc = pt.internalStandardConcentration ?? defaultInternalStandardConcentration;
    if (isConc === undefined || !Number.isFinite(isConc) || isConc <= 0) {
      throw new AppError(400, 'INVALID_INTERNAL_STANDARD_CONCENTRATION', 'İç standart konsantrasyonu (C_IS > 0) zorunludur.');
    }

    const r = pt.response / pt.internalStandardSignal;
    const q = pt.concentration / isConc;
    signalRatios.push(r);
    concentrationRatios.push(q);
    isConcentrations.push(isConc);
    ratioPoints.push({ level: pt.level, concentration: q, response: r });
  }

  const reg = calculateCalibrationRegression(ratioPoints, 'linear_ols');
  if (reg.slope <= 0) {
    throw new AppError(400, 'NON_POSITIVE_CALIBRATION_SLOPE', 'İç standart kalibrasyon eğimi (yanıt faktörü F) pozitif (> 0) olmalıdır.');
  }

  return {
    ...reg,
    regressionType: 'internal_standard',
    signalRatios,
    concentrationRatios,
    internalStandardConcentrations: isConcentrations,
  };
}

export function quantifyInternalStandard(input: {
  analyteSignal: number;
  internalStandardSignal: number;
  internalStandardConcentration: number;
  slope: number;
  intercept: number;
  dilutionFactor: number;
  calibrationRatioRange?: { min: number; max: number } | undefined;
}): {
  signalRatio: number;
  concentrationRatio: number;
  measuredConcentration: number;
  dilutionCorrectedConcentration: number;
  outOfRange: 'in_range' | 'below_zero' | 'below_range' | 'above_range';
} {
  if (
    !Number.isFinite(input.analyteSignal) ||
    !Number.isFinite(input.internalStandardSignal) ||
    !Number.isFinite(input.internalStandardConcentration) ||
    !Number.isFinite(input.slope) ||
    !Number.isFinite(input.intercept) ||
    !Number.isFinite(input.dilutionFactor)
  ) {
    throw new AppError(400, 'INVALID_QUANTIFICATION_INPUT', 'İç standart kantitasyon girdileri geçerli sonlu sayılar olmalıdır.');
  }
  if (input.analyteSignal < 0) {
    throw new AppError(400, 'NEGATIVE_SIGNAL', 'Analit sinyali negatif olamaz.');
  }
  if (input.internalStandardSignal <= 0) {
    throw new AppError(400, 'INVALID_INTERNAL_STANDARD_SIGNAL', 'İç standart sinyali 0 veya negatif olamaz.');
  }
  if (input.internalStandardConcentration <= 0) {
    throw new AppError(400, 'INVALID_INTERNAL_STANDARD_CONCENTRATION', 'İç standart konsantrasyonu > 0 olmalıdır.');
  }
  if (input.slope <= 0) {
    throw new AppError(400, 'NON_POSITIVE_CALIBRATION_SLOPE', 'İç standart kalibrasyon eğimi > 0 olmalıdır.');
  }
  if (input.dilutionFactor <= 0) {
    throw new AppError(400, 'INVALID_DILUTION_FACTOR', 'Seyreltme faktörü 0’dan büyük olmalıdır.');
  }

  const signalRatio = input.analyteSignal / input.internalStandardSignal;
  const concentrationRatio = (signalRatio - input.intercept) / input.slope;
  const measuredConcentration = concentrationRatio * input.internalStandardConcentration;
  const dilutionCorrectedConcentration = measuredConcentration * input.dilutionFactor;

  let outOfRange: 'in_range' | 'below_zero' | 'below_range' | 'above_range' = 'in_range';
  if (measuredConcentration < 0) {
    outOfRange = 'below_zero';
  } else if (input.calibrationRatioRange) {
    if (concentrationRatio < input.calibrationRatioRange.min) {
      outOfRange = 'below_range';
    } else if (concentrationRatio > input.calibrationRatioRange.max) {
      outOfRange = 'above_range';
    }
  }

  return {
    signalRatio,
    concentrationRatio,
    measuredConcentration,
    dilutionCorrectedConcentration,
    outOfRange,
  };
}

export function quantifyFromCalibration(input: {
  rawSignal: number;
  slope: number;
  intercept: number;
  dilutionFactor: number;
  calibrationRange?: { min: number; max: number } | undefined;
}): {
  measuredConcentration: number;
  dilutionCorrectedConcentration: number;
  outOfRange: 'in_range' | 'below_zero' | 'below_range' | 'above_range';
} {
  if (
    !Number.isFinite(input.rawSignal) ||
    !Number.isFinite(input.slope) ||
    !Number.isFinite(input.intercept) ||
    !Number.isFinite(input.dilutionFactor)
  ) {
    throw new AppError(400, 'INVALID_QUANTIFICATION_INPUT', 'Kantitasyon girdileri geçerli sonlu sayılar olmalıdır.');
  }
  if (input.slope === 0) {
    throw new AppError(400, 'ZERO_CALIBRATION_SLOPE', 'Kalibrasyon eğimi (slope) 0 olamaz.');
  }
  if (input.dilutionFactor <= 0) {
    throw new AppError(400, 'INVALID_DILUTION_FACTOR', 'Seyreltme faktörü 0’dan büyük olmalıdır.');
  }
  const measuredConcentration = (input.rawSignal - input.intercept) / input.slope;
  const dilutionCorrectedConcentration = measuredConcentration * input.dilutionFactor;

  let outOfRange: 'in_range' | 'below_zero' | 'below_range' | 'above_range' = 'in_range';
  if (measuredConcentration < 0) {
    outOfRange = 'below_zero';
  } else if (input.calibrationRange) {
    if (measuredConcentration < input.calibrationRange.min) {
      outOfRange = 'below_range';
    } else if (measuredConcentration > input.calibrationRange.max) {
      outOfRange = 'above_range';
    }
  }

  return { measuredConcentration, dilutionCorrectedConcentration, outOfRange };
}

export function calculateSpikeRecoveryPercent(input: {
  spikedConcentration: number;
  unspikedConcentration: number;
  addedConcentration: number;
}): number {
  if (
    !Number.isFinite(input.spikedConcentration) ||
    !Number.isFinite(input.unspikedConcentration) ||
    !Number.isFinite(input.addedConcentration)
  ) {
    throw new AppError(400, 'INVALID_SPIKE_INPUT', 'Spike geri kazanım girdileri geçerli sonlu sayılar olmalıdır.');
  }
  if (input.addedConcentration <= 0) {
    throw new AppError(400, 'INVALID_SPIKE_CONCENTRATION', 'Eklenen spike konsantrasyonu > 0 olmalıdır.');
  }
  return ((input.spikedConcentration - input.unspikedConcentration) / input.addedConcentration) * 100;
}

export function calculatePrecisionStats(values: number[]): {
  n: number;
  mean: number;
  sd: number;
  rsdPercent: number | null;
} {
  if (values.length < 2) {
    throw new AppError(400, 'INSUFFICIENT_REPLICATES', 'Kesinlik (RSD) hesabı için en az 2 ölçüm gereklidir.');
  }
  if (values.some((v) => !Number.isFinite(v))) {
    throw new AppError(400, 'INVALID_PRECISION_VALUE', 'Kesinlik ölçüm değerleri geçerli sonlu sayılar olmalıdır.');
  }
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1);
  const sd = Math.sqrt(variance);
  const rsdPercent = mean !== 0 ? (sd / Math.abs(mean)) * 100 : null;
  return { n: values.length, mean, sd, rsdPercent };
}

/**
 * EURACHEM / CITAC combined expanded uncertainty: U = k * sqrt(u_rep^2 + u_cal^2 + u_ref^2).
 */
export function calculateExpandedUncertainty(input: {
  uRepeatability: number;
  uCalibration?: number | undefined;
  uReference?: number | undefined;
  coverageFactor?: number | undefined;
}): { combinedUncertainty: number; expandedUncertainty: number; coverageFactor: number } {
  const k = input.coverageFactor ?? 2;
  const uCal = input.uCalibration ?? 0;
  const uRef = input.uReference ?? 0;
  if (
    !Number.isFinite(input.uRepeatability) ||
    !Number.isFinite(uCal) ||
    !Number.isFinite(uRef) ||
    !Number.isFinite(k)
  ) {
    throw new AppError(400, 'INVALID_UNCERTAINTY_INPUT', 'Belirsizlik bileşenleri geçerli sonlu sayılar olmalıdır.');
  }
  if (input.uRepeatability < 0 || uCal < 0 || uRef < 0) {
    throw new AppError(400, 'NEGATIVE_UNCERTAINTY_COMPONENT', 'Standart belirsizlik bileşenleri negatif olamaz.');
  }
  if (k <= 0) {
    throw new AppError(400, 'INVALID_COVERAGE_FACTOR', 'Kapsam faktörü (k) 0’dan büyük olmalıdır.');
  }
  const combinedUncertainty = Math.sqrt(input.uRepeatability ** 2 + uCal ** 2 + uRef ** 2);
  return {
    combinedUncertainty,
    expandedUncertainty: k * combinedUncertainty,
    coverageFactor: k,
  };
}
