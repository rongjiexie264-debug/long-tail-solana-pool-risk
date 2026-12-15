export function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function requireObject(value, name) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object`);
  }
}

function validateRange(range) {
  if (
    !Array.isArray(range) ||
    range.length !== 2 ||
    !isFiniteNumber(range[0]) ||
    !isFiniteNumber(range[1]) ||
    range[0] >= range[1]
  ) {
    throw new RangeError("range must contain two finite, increasing numbers");
  }
  return [range[0], range[1]];
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function createSum() {
  return { sum: 0, correction: 0 };
}

function addToSum(accumulator, value) {
  const previous = accumulator.sum;
  const next = previous + value;
  if (Math.abs(previous) >= Math.abs(value)) {
    accumulator.correction += (previous - next) + value;
  } else {
    accumulator.correction += (value - next) + previous;
  }
  accumulator.sum = next;
}

function sumValue(accumulator) {
  return accumulator.sum + accumulator.correction;
}

function inspectMetric(metric, index, range) {
  requireObject(metric, `metrics[${index}]`);
  const suppliedWeight = metric.weight;
  const weight = suppliedWeight === undefined ? 1 : suppliedWeight;
  const value = metric.value;
  let eligible = true;
  let missingReason = null;

  if (!isFiniteNumber(weight) || weight < 0) {
    eligible = false;
    missingReason = "invalid-weight";
  } else if (weight === 0) {
    eligible = false;
    missingReason = "zero-weight";
  }

  if (eligible) {
    if (value === null || value === undefined) {
      missingReason = "missing-value";
    } else if (!isFiniteNumber(value)) {
      missingReason = "non-finite-value";
    } else if (value < range[0] || value > range[1]) {
      missingReason = "out-of-range";
    }
  }

  return {
    id: metric.id,
    value,
    weight,
    eligible,
    valid: eligible && missingReason === null,
    missingReason,
  };
}

/**
 * Calculate a weighted mean while preserving missing values.
 *
 * Positive finite weights enter the coverage denominator. Only finite,
 * in-range numeric values enter the score. The score is published only when
 * at least one valid metric exists and weighted coverage reaches minCoverage.
 * countCoverage is diagnostic and does not gate publication.
 */
export function summarizeMetrics(metrics, options = {}) {
  if (!Array.isArray(metrics)) {
    throw new TypeError("metrics must be an array");
  }
  requireObject(options, "options");

  const range = validateRange(
    options.range === undefined ? [0, 100] : options.range,
  );
  const minCoverage = options.minCoverage === undefined
    ? 0.5
    : options.minCoverage;

  if (
    !isFiniteNumber(minCoverage) ||
    minCoverage < 0 ||
    minCoverage > 1
  ) {
    throw new RangeError("minCoverage must be a finite number from 0 to 1");
  }

  const inspected = [];
  let eligibleCount = 0;
  let validCount = 0;
  let maximumEligibleWeight = 0;
  let maximumValidWeight = 0;
  let valueScale = 0;
  let minimumValue = Infinity;
  let maximumValue = -Infinity;

  for (let index = 0; index < metrics.length; index += 1) {
    const metric = inspectMetric(metrics[index], index, range);
    inspected.push(metric);
    if (!metric.eligible) continue;

    eligibleCount += 1;
    maximumEligibleWeight = Math.max(maximumEligibleWeight, metric.weight);
    if (!metric.valid) continue;

    validCount += 1;
    maximumValidWeight = Math.max(maximumValidWeight, metric.weight);
    valueScale = Math.max(valueScale, Math.abs(metric.value));
    minimumValue = Math.min(minimumValue, metric.value);
    maximumValue = Math.max(maximumValue, metric.value);
  }

  const eligibleWeightSum = createSum();
  const coveredWeightSum = createSum();
  const uncoveredWeightSum = createSum();
  const validWeightSum = createSum();
  const scaledValueSum = createSum();

  for (const metric of inspected) {
    if (!metric.eligible) continue;

    const coverageWeight = metric.weight / maximumEligibleWeight;
    addToSum(eligibleWeightSum, coverageWeight);
    if (!metric.valid) {
      addToSum(uncoveredWeightSum, coverageWeight);
      continue;
    }

    addToSum(coveredWeightSum, coverageWeight);
    const scoreWeight = metric.weight / maximumValidWeight;
    addToSum(validWeightSum, scoreWeight);
    if (valueScale > 0) {
      addToSum(
        scaledValueSum,
        (metric.value / valueScale) * scoreWeight,
      );
    }
  }

  const scaledEligibleWeight = sumValue(eligibleWeightSum);
  const scaledCoveredWeight = sumValue(coveredWeightSum);
  const scaledUncoveredWeight = sumValue(uncoveredWeightSum);
  const scaledValidWeight = sumValue(validWeightSum);
  const coverage = eligibleCount === 0
    ? null
    : clamp(
      scaledCoveredWeight <= scaledUncoveredWeight
        ? scaledCoveredWeight / scaledEligibleWeight
        : 1 - scaledUncoveredWeight / scaledEligibleWeight,
      0,
      1,
    );
  const countCoverage = eligibleCount === 0
    ? null
    : validCount / eligibleCount;

  const normalizedMetrics = inspected.map((metric) => ({
    id: metric.id,
    value: metric.value,
    weight: metric.weight,
    eligible: metric.eligible,
    included: metric.valid,
    missingReason: metric.missingReason,
    normalizedWeight: metric.valid
      ? (metric.weight / maximumValidWeight) / scaledValidWeight
      : 0,
  }));

  let value = null;
  let reason = null;
  if (validCount === 0) {
    reason = "no-valid-data";
  } else if (coverage < minCoverage) {
    reason = "insufficient-coverage";
  } else {
    const scaledMean = valueScale === 0
      ? 0
      : clamp(sumValue(scaledValueSum) / scaledValidWeight, -1, 1);
    value = clamp(scaledMean * valueScale, minimumValue, maximumValue);
  }

  return {
    value,
    reason,
    range,
    minCoverage,
    totalCount: metrics.length,
    eligibleCount,
    validCount,
    missingCount: eligibleCount - validCount,
    coverage,
    countCoverage,
    metrics: normalizedMetrics,
  };
}

export default summarizeMetrics;
