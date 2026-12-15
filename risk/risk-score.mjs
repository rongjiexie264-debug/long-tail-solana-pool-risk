import { summarizeMetrics } from "./nullsafe.mjs";

/**
 * Produce a risk score summary from weighted metrics.
 *
 * Metrics have the shape { id?, value, weight? }. The default range is 0–100,
 * with a minimum weighted coverage of 50 percent.
 */
export function scoreRisk(metrics, options = {}) {
  return summarizeMetrics(metrics, options);
}

/**
 * Render a score summary without turning missing data into a number.
 * digits follows Number.prototype.toFixed and must be an integer from 0 to 100.
 */
export function formatRiskScore(summary, digits = 1) {
  if (
    summary === null ||
    typeof summary !== "object" ||
    Array.isArray(summary) ||
    !Object.prototype.hasOwnProperty.call(summary, "value")
  ) {
    throw new TypeError("summary must be a risk score summary");
  }
  if (!Number.isInteger(digits) || digits < 0 || digits > 100) {
    throw new RangeError("digits must be an integer from 0 to 100");
  }
  return summary.value === null ? "数据不足" : summary.value.toFixed(digits);
}

export default scoreRisk;
