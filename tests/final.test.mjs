import test from "node:test";
import assert from "node:assert/strict";
import {
  isFiniteNumber,
  summarizeMetrics,
} from "../risk/nullsafe.mjs";
import {
  formatRiskScore,
  scoreRisk,
} from "../risk/risk-score.mjs";
import {
  createFetchGuard,
  RequestTimeoutError,
} from "../risk/fetchguard.mjs";

for (let value = 0; value <= 99; value += 1) {
  test(`finite score value ${value} is retained`, () => {
    const result = scoreRisk([{ id: "case", value }]);
    assert.equal(result.value, value);
    assert.equal(result.validCount, 1);
    assert.equal(result.coverage, 1);
  });
}

test("100th generated score example retains 100", () => {
  const result = scoreRisk([{ id: "case", value: 100 }]);
  assert.equal(result.value, 100);
  assert.equal(result.validCount, 1);
});

test("isFiniteNumber accepts finite numbers", () => {
  assert.equal(isFiniteNumber(0), true);
  assert.equal(isFiniteNumber(-3.5), true);
});

test("isFiniteNumber rejects coercible and non-finite values", () => {
  for (const value of [null, undefined, "3", NaN, Infinity, -Infinity, 1n, Symbol("x")]) {
    assert.equal(isFiniteNumber(value), false);
  }
});

test("null and undefined remain missing instead of becoming zero", () => {
  const result = summarizeMetrics([
    { id: "null", value: null },
    { id: "undefined", value: undefined },
  ]);
  assert.equal(result.value, null);
  assert.equal(result.reason, "no-valid-data");
  assert.equal(result.validCount, 0);
  assert.equal(result.missingCount, 2);
  assert.equal(result.metrics[0].missingReason, "missing-value");
  assert.equal(result.metrics[1].missingReason, "missing-value");
});

test("legal zero is included in the score", () => {
  const result = scoreRisk([{ id: "zero", value: 0 }]);
  assert.equal(result.value, 0);
  assert.equal(result.metrics[0].included, true);
  assert.equal(result.metrics[0].missingReason, null);
});

test("a real score of 50 stays 50", () => {
  assert.equal(formatRiskScore(scoreRisk([{ value: 50 }])), "50.0");
});

test("one of two equally weighted values meets the 50 percent threshold", () => {
  const result = scoreRisk([{ value: 80 }, { value: null }]);
  assert.equal(result.value, 80);
  assert.equal(result.coverage, 0.5);
  assert.equal(result.countCoverage, 0.5);
});

test("coverage is weighted rather than based only on metric count", () => {
  const result = scoreRisk([
    { value: 80, weight: 9 },
    { value: null, weight: 1 },
  ]);
  assert.equal(result.value, 80);
  assert.equal(result.coverage, 0.9);
  assert.equal(result.countCoverage, 0.5);
});

test("insufficient weighted coverage withholds the score", () => {
  const result = scoreRisk([
    { value: 80, weight: 1 },
    { value: null, weight: 3 },
  ]);
  assert.equal(result.value, null);
  assert.equal(result.reason, "insufficient-coverage");
  assert.equal(result.coverage, 0.25);
});

test("zero weight is excluded from coverage", () => {
  const result = scoreRisk([
    { value: 40, weight: 1 },
    { value: null, weight: 0 },
  ]);
  assert.equal(result.value, 40);
  assert.equal(result.eligibleCount, 1);
  assert.equal(result.coverage, 1);
  assert.equal(result.metrics[1].missingReason, "zero-weight");
});

test("negative and non-finite weights are ineligible", () => {
  const result = scoreRisk([
    { value: 90, weight: -1 },
    { value: 70, weight: Infinity },
    { value: 60, weight: NaN },
  ]);
  assert.equal(result.value, null);
  assert.equal(result.eligibleCount, 0);
  assert.ok(result.metrics.every((metric) => metric.missingReason === "invalid-weight"));
});

test("strings and booleans are not coerced into numeric scores", () => {
  const result = scoreRisk([
    { value: "80" },
    { value: true },
  ]);
  assert.equal(result.value, null);
  assert.equal(result.metrics[0].missingReason, "non-finite-value");
  assert.equal(result.metrics[1].missingReason, "non-finite-value");
});

test("non-finite numbers and out of range values are missing", () => {
  const result = scoreRisk([
    { value: NaN },
    { value: Infinity },
    { value: -1 },
    { value: 101 },
  ]);
  assert.equal(result.value, null);
  assert.equal(result.validCount, 0);
  assert.equal(result.metrics[2].missingReason, "out-of-range");
  assert.equal(result.metrics[3].missingReason, "out-of-range");
});

test("invalid metric values remain available in diagnostics", () => {
  const marker = Symbol("marker");
  const result = scoreRisk([{ id: "raw", value: marker }]);
  assert.equal(result.metrics[0].value, marker);
  assert.equal(result.metrics[0].missingReason, "non-finite-value");
});

test("normalized weights sum to one for included metrics", () => {
  const result = scoreRisk([
    { value: 10, weight: 1 },
    { value: 30, weight: 3 },
  ]);
  assert.equal(result.value, 25);
  assert.equal(result.metrics[0].normalizedWeight, 0.25);
  assert.equal(result.metrics[1].normalizedWeight, 0.75);
});

test("very large finite weights do not overflow the mean", () => {
  const result = scoreRisk([
    { value: 20, weight: Number.MAX_VALUE },
    { value: 80, weight: Number.MAX_VALUE },
  ]);
  assert.equal(result.value, 50);
  assert.equal(result.coverage, 1);
});

test("very small weights retain their weighted mean", () => {
  const result = scoreRisk([
    { value: 20, weight: Number.MIN_VALUE },
    { value: 80, weight: Number.MIN_VALUE },
  ]);
  assert.equal(result.value, 50);
});

test("custom ranges are applied and returned as a copy", () => {
  const range = [-10, 10];
  const result = scoreRisk([{ value: -10 }, { value: 10 }], { range });
  assert.equal(result.value, 0);
  assert.notEqual(result.range, range);
  assert.deepEqual(result.range, [-10, 10]);
});

test("custom minimum coverage is honored", () => {
  const result = scoreRisk(
    [{ value: 80 }, { value: null }],
    { minCoverage: 0.75 },
  );
  assert.equal(result.value, null);
  assert.equal(result.reason, "insufficient-coverage");
});

test("minimum coverage zero still requires one valid metric", () => {
  const result = scoreRisk([{ value: null }], { minCoverage: 0 });
  assert.equal(result.value, null);
  assert.equal(result.reason, "no-valid-data");
});

test("empty input has null coverage and no score", () => {
  const result = scoreRisk([]);
  assert.equal(result.value, null);
  assert.equal(result.coverage, null);
  assert.equal(result.countCoverage, null);
  assert.equal(result.totalCount, 0);
});

test("formatRiskScore renders missing data instead of a numeric fallback", () => {
  assert.equal(formatRiskScore(scoreRisk([{ value: null }])), "数据不足");
});

test("formatRiskScore supports requested decimal precision", () => {
  assert.equal(formatRiskScore(scoreRisk([{ value: 12.345 }]), 2), "12.35");
});

test("formatRiskScore rejects non-summary inputs", () => {
  for (const value of [null, undefined, [], {}, "50"]) {
    assert.throws(() => formatRiskScore(value), TypeError);
  }
});

test("formatRiskScore rejects invalid precision", () => {
  for (const digits of [-1, 1.5, 101, NaN, Infinity]) {
    assert.throws(() => formatRiskScore({ value: 50 }, digits), RangeError);
  }
});

test("summarizeMetrics validates its input array and options object", () => {
  assert.throws(() => summarizeMetrics(null), TypeError);
  assert.throws(() => summarizeMetrics({}), TypeError);
  assert.throws(() => summarizeMetrics([], null), TypeError);
  assert.throws(() => summarizeMetrics([], []), TypeError);
});

test("summarizeMetrics rejects malformed ranges", () => {
  for (const range of [[], [0], [0, 0], [1, 0], [0, Infinity], "0,100"]) {
    assert.throws(() => summarizeMetrics([], { range }), RangeError);
  }
});

test("summarizeMetrics rejects invalid coverage thresholds", () => {
  for (const minCoverage of [-0.1, 1.1, NaN, Infinity, "0.5"]) {
    assert.throws(() => summarizeMetrics([], { minCoverage }), RangeError);
  }
});

test("summarizeMetrics requires every metric to be an object", () => {
  for (const metric of [null, undefined, [], 1, "metric"]) {
    assert.throws(() => summarizeMetrics([metric]), TypeError);
  }
});

test("summaries do not mutate the supplied metrics", () => {
  const input = [{ id: "a", value: 10 }, { id: "b", value: null }];
  const before = structuredClone(input);
  summarizeMetrics(input);
  assert.deepEqual(input, before);
});

test("object values with hostile coercion hooks are not coerced", () => {
  let coercions = 0;
  const value = {
    [Symbol.toPrimitive]() {
      coercions += 1;
      throw new Error("must not coerce");
    },
  };
  const result = scoreRisk([{ value }]);
  assert.equal(result.value, null);
  assert.equal(result.metrics[0].missingReason, "non-finite-value");
  assert.equal(coercions, 0);
});

class ManualScheduler {
  constructor() {
    this.nextId = 1;
    this.jobs = new Map();
  }

  setTimeout(callback, delay) {
    const id = this.nextId++;
    this.jobs.set(id, { callback, delay });
    return id;
  }

  clearTimeout(id) {
    this.jobs.delete(id);
  }

  fire(id) {
    const job = this.jobs.get(id);
    if (!job) return false;
    this.jobs.delete(id);
    job.callback();
    return true;
  }

  firstJob() {
    return this.jobs.entries().next().value;
  }
}

test("fetch guard begins idle with an immutable state", () => {
  const guard = createFetchGuard({ timeoutMs: null });
  assert.equal(guard.state.status, "idle");
  assert.equal(guard.state.requestId, 0);
  assert.equal(Object.isFrozen(guard.state), true);
});

test("fetch guard publishes loading then success", async () => {
  const states = [];
  const guard = createFetchGuard({
    timeoutMs: null,
    onState: (state) => states.push(state.status),
  });
  const result = await guard.run(() => 42);
  assert.equal(result.status, "success");
  assert.equal(result.data, 42);
  assert.deepEqual(states, ["loading", "success"]);
  assert.equal(guard.state.status, "success");
});

test("fetch guard normalizes task rejection into an error state", async () => {
  const guard = createFetchGuard({ timeoutMs: null });
  const result = await guard.run(() => Promise.reject(new Error("broken")));
  assert.equal(result.status, "error");
  assert.equal(result.error.message, "broken");
  assert.equal(guard.state.status, "error");
});

test("fetch guard normalizes a non-Error rejection", async () => {
  const guard = createFetchGuard({ timeoutMs: null });
  const result = await guard.run(() => Promise.reject("broken"));
  assert.equal(result.status, "error");
  assert.equal(result.error.message, "broken");
  assert.equal(result.error.cause, "broken");
});

test("fetch guard catches synchronous task errors", async () => {
  const guard = createFetchGuard({ timeoutMs: null });
  const result = await guard.run(() => {
    throw new Error("sync failure");
  });
  assert.equal(result.status, "error");
  assert.equal(result.error.message, "sync failure");
});

test("a newer request immediately settles the previous request as superseded", async () => {
  let releaseOld;
  const guard = createFetchGuard({ timeoutMs: null });
  const old = guard.run(() => new Promise((resolve) => {
    releaseOld = resolve;
  }));
  const newer = guard.run(() => "new");
  const oldResult = await old;
  const newResult = await newer;
  assert.equal(oldResult.status, "superseded");
  assert.equal(newResult.data, "new");
  releaseOld("stale");
  await Promise.resolve();
  assert.equal(guard.state.data, "new");
});

test("superseding a request aborts its signal", async () => {
  let oldSignal;
  const guard = createFetchGuard({ timeoutMs: null });
  const old = guard.run(({ signal }) => {
    oldSignal = signal;
    return new Promise(() => {});
  });
  guard.run(() => "new");
  assert.equal(oldSignal.aborted, true);
  assert.equal((await old).status, "superseded");
});

test("a late rejection cannot replace the current request state", async () => {
  let rejectOld;
  const guard = createFetchGuard({ timeoutMs: null });
  const old = guard.run(() => new Promise((resolve, reject) => {
    rejectOld = reject;
  }));
  const newer = guard.run(() => "fresh");
  await newer;
  rejectOld(new Error("stale failure"));
  assert.equal((await old).status, "superseded");
  await Promise.resolve();
  assert.equal(guard.state.data, "fresh");
});

test("timeout settles the task and aborts its signal", async () => {
  const scheduler = new ManualScheduler();
  let signal;
  const guard = createFetchGuard({ scheduler, timeoutMs: 25 });
  const pending = guard.run(({ signal: taskSignal }) => {
    signal = taskSignal;
    return new Promise(() => {});
  });
  const [timerId, timer] = scheduler.firstJob();
  assert.equal(timer.delay, 25);
  scheduler.fire(timerId);
  const result = await pending;
  assert.equal(result.status, "timeout");
  assert.ok(result.error instanceof RequestTimeoutError);
  assert.equal(signal.aborted, true);
  assert.equal(guard.state.status, "timeout");
});

test("per-request timeout overrides the default timeout", async () => {
  const scheduler = new ManualScheduler();
  const guard = createFetchGuard({ scheduler, timeoutMs: 100 });
  const pending = guard.run(() => new Promise(() => {}), { timeoutMs: 7 });
  const [timerId, timer] = scheduler.firstJob();
  assert.equal(timer.delay, 7);
  scheduler.fire(timerId);
  assert.equal((await pending).status, "timeout");
});

test("null timeout disables the deadline", async () => {
  const scheduler = new ManualScheduler();
  const guard = createFetchGuard({ scheduler, timeoutMs: 5 });
  const pending = guard.run(() => "done", { timeoutMs: null });
  assert.equal(scheduler.jobs.size, 0);
  assert.equal((await pending).status, "success");
});

test("cancel settles the active request and aborts it", async () => {
  let signal;
  const guard = createFetchGuard({ timeoutMs: null });
  const pending = guard.run(({ signal: taskSignal }) => {
    signal = taskSignal;
    return new Promise(() => {});
  });
  assert.equal(guard.cancel(), true);
  assert.equal(signal.aborted, true);
  assert.equal((await pending).status, "cancelled");
  assert.equal(guard.cancel(), false);
});

test("reset cancels active work and returns to idle", async () => {
  const guard = createFetchGuard({ timeoutMs: null });
  const pending = guard.run(() => new Promise(() => {}));
  const resetState = guard.reset();
  assert.equal((await pending).status, "cancelled");
  assert.equal(resetState.status, "idle");
  assert.equal(guard.state.status, "idle");
});

test("reset preserves a request started by an abort listener", async () => {
  const guard = createFetchGuard({ timeoutMs: null });
  let nested;
  const pending = guard.run(({ signal }) => {
    signal.addEventListener("abort", () => {
      nested = guard.run(() => "started during reset");
    });
    return new Promise(() => {});
  });

  const resetState = guard.reset();
  assert.equal((await pending).status, "cancelled");
  assert.equal(resetState.status, "loading");
  assert.equal(guard.state.status, "loading");
  assert.equal((await nested).data, "started during reset");
  assert.equal(guard.state.status, "success");
});

test("dispose settles active work and is idempotent", async () => {
  const guard = createFetchGuard({ timeoutMs: null });
  const pending = guard.run(() => new Promise(() => {}));
  assert.equal(guard.dispose(), true);
  assert.equal(guard.dispose(), false);
  assert.equal((await pending).status, "disposed");
  assert.equal(guard.state.status, "disposed");
  assert.equal(guard.disposed, true);
});

test("run and reset throw after disposal", () => {
  const guard = createFetchGuard({ timeoutMs: null });
  guard.dispose();
  assert.throws(() => guard.run(() => 1), /disposed/i);
  assert.throws(() => guard.reset(), /disposed/i);
});

test("cancel after disposal returns false", () => {
  const guard = createFetchGuard({ timeoutMs: null });
  guard.dispose();
  assert.equal(guard.cancel(), false);
});

test("observer errors are reported and do not break settlement", async () => {
  const reported = [];
  const guard = createFetchGuard({
    timeoutMs: null,
    onState() {
      throw new Error("observer failed");
    },
    onObserverError(error) {
      reported.push(error.message);
    },
  });
  const result = await guard.run(() => "ok");
  assert.equal(result.status, "success");
  assert.deepEqual(reported, ["observer failed", "observer failed"]);
});

test("observer error handler errors are swallowed", async () => {
  const guard = createFetchGuard({
    timeoutMs: null,
    onState() {
      throw new Error("observer failed");
    },
    onObserverError() {
      throw new Error("reporter failed");
    },
  });
  assert.equal((await guard.run(() => "ok")).data, "ok");
});

test("a reentrant state observer can start a newer request safely", async () => {
  let guard;
  let nested;
  guard = createFetchGuard({
    timeoutMs: null,
    onState(state) {
      if (state.status === "loading" && state.requestId === 1) {
        nested = guard.run(() => "nested");
      }
    },
  });
  const first = guard.run(() => "first");
  assert.equal((await first).status, "superseded");
  assert.equal((await nested).data, "nested");
  assert.equal(guard.state.data, "nested");
});

test("scheduler timeout validation covers type, bounds, and null", () => {
  for (const timeoutMs of [-1, 1.5, NaN, Infinity, "10", 2_147_483_648]) {
    assert.throws(() => createFetchGuard({ timeoutMs }), RangeError);
  }
  assert.doesNotThrow(() => createFetchGuard({ timeoutMs: null }));
  assert.doesNotThrow(() => createFetchGuard({ timeoutMs: 0 }));
});

test("fetch guard validates callbacks and scheduler", () => {
  assert.throws(() => createFetchGuard({ onState: 1 }), TypeError);
  assert.throws(() => createFetchGuard({ onObserverError: null }), TypeError);
  assert.throws(() => createFetchGuard({ scheduler: null }), TypeError);
  assert.throws(() => createFetchGuard({ scheduler: {} }), TypeError);
});

test("run validates task and options", () => {
  const guard = createFetchGuard({ timeoutMs: null });
  assert.throws(() => guard.run(1), TypeError);
  assert.throws(() => guard.run(() => 1, null), TypeError);
  assert.throws(() => guard.run(() => 1, { timeoutMs: -1 }), RangeError);
});

test("timer is cleared after successful completion", async () => {
  const scheduler = new ManualScheduler();
  const guard = createFetchGuard({ scheduler, timeoutMs: 50 });
  const result = await guard.run(() => "ok");
  assert.equal(result.status, "success");
  assert.equal(scheduler.jobs.size, 0);
});

test("timer is cleared after cancellation", async () => {
  const scheduler = new ManualScheduler();
  const guard = createFetchGuard({ scheduler, timeoutMs: 50 });
  const pending = guard.run(() => new Promise(() => {}));
  assert.equal(scheduler.jobs.size, 1);
  guard.cancel();
  assert.equal(scheduler.jobs.size, 0);
  assert.equal((await pending).status, "cancelled");
});

test("reset reports idle after cancelling the active task", async () => {
  const states = [];
  const guard = createFetchGuard({
    timeoutMs: null,
    onState: (state) => states.push(state.status),
  });
  const pending = guard.run(() => new Promise(() => {}));
  guard.reset();
  await pending;
  assert.deepEqual(states, ["loading", "cancelled", "idle"]);
});

test("dispose without active work publishes disposed state", () => {
  const guard = createFetchGuard({ timeoutMs: null });
  assert.equal(guard.dispose(), true);
  assert.equal(guard.state.status, "disposed");
});

test("state snapshots expose no task data outside success", async () => {
  const guard = createFetchGuard({ timeoutMs: null });
  const pending = guard.run(() => new Promise(() => {}));
  assert.equal(guard.state.data, null);
  guard.cancel();
  assert.equal((await pending).data, null);
});

test("success state supports null task data", async () => {
  const guard = createFetchGuard({ timeoutMs: null });
  const result = await guard.run(() => null);
  assert.equal(result.status, "success");
  assert.equal(result.data, null);
});

test("guard handles a timeout scheduler that invokes the callback synchronously", async () => {
  const scheduler = {
    setTimeout(callback) {
      callback();
      return 1;
    },
    clearTimeout() {},
  };
  const guard = createFetchGuard({ scheduler, timeoutMs: 0 });
  const result = await guard.run(() => "too late");
  assert.equal(result.status, "timeout");
  assert.equal(guard.state.status, "timeout");
});

test("a hostile then getter becomes a settled task error", async () => {
  const guard = createFetchGuard({ timeoutMs: null });
  const taskValue = Object.defineProperty({}, "then", {
    get() {
      throw new Error("hostile then getter");
    },
  });
  const result = await guard.run(() => taskValue);
  assert.equal(result.status, "error");
  assert.equal(result.error.message, "hostile then getter");
  assert.equal(guard.state.status, "error");
});

test("a thenable that attempts double settlement only settles once", async () => {
  const guard = createFetchGuard({ timeoutMs: null });
  const result = await guard.run(() => ({
    then(resolve, reject) {
      resolve("first result");
      reject(new Error("late rejection"));
    },
  }));
  assert.equal(result.status, "success");
  assert.equal(result.data, "first result");
  assert.equal(guard.state.data, "first result");
});

test("reset defers a synchronous failure from an abort-started request", async () => {
  const guard = createFetchGuard({ timeoutMs: null });
  const failure = new Error("nested synchronous failure");
  let nested;
  const pending = guard.run(({ signal }) => {
    signal.addEventListener("abort", () => {
      nested = guard.run(() => {
        throw failure;
      });
    });
    return new Promise(() => {});
  });

  const resetState = guard.reset();
  assert.equal(resetState.status, "loading");
  assert.equal(resetState.requestId, 2);
  assert.equal((await pending).status, "cancelled");
  assert.equal(guard.state, resetState);
  assert.equal(guard.state.status, "loading");

  const result = await nested;
  assert.equal(result.status, "error");
  assert.equal(result.error, failure);
  assert.equal(result.reason, "error");
  assert.equal(guard.state, result);
});

test("reset preserves loading for a request started by its cancellation observer", async () => {
  const states = [];
  let nested;
  let guard;
  guard = createFetchGuard({
    timeoutMs: null,
    onState(state) {
      states.push(`${state.requestId}:${state.status}`);
      if (
        state.requestId === 1 &&
        state.status === "cancelled" &&
        state.reason === "reset"
      ) {
        nested = guard.run(() => "observer replacement");
      }
    },
  });
  const pending = guard.run(() => new Promise(() => {}));

  const resetState = guard.reset();
  assert.equal(resetState.status, "loading");
  assert.equal(resetState.requestId, 2);
  assert.equal((await pending).status, "cancelled");
  assert.equal(guard.state, resetState);
  assert.deepEqual(states, ["1:loading", "1:cancelled", "2:loading"]);

  const result = await nested;
  assert.equal(result.status, "success");
  assert.equal(result.data, "observer replacement");
  assert.equal(guard.state, result);
  assert.deepEqual(states, [
    "1:loading",
    "1:cancelled",
    "2:loading",
    "2:success",
  ]);
});

test("superseding an abort-started request cannot revive it after reset", async () => {
  const scheduler = new ManualScheduler();
  const states = [];
  const guard = createFetchGuard({
    scheduler,
    timeoutMs: 50,
    onState: (state) => states.push(`${state.requestId}:${state.status}`),
  });
  let nested;
  let nestedSignal;
  const pending = guard.run(({ signal }) => {
    signal.addEventListener("abort", () => {
      nested = guard.run(({ signal: replacementSignal }) => {
        nestedSignal = replacementSignal;
        return "obsolete replacement";
      });
    });
    return new Promise(() => {});
  });

  const resetState = guard.reset();
  assert.equal(resetState.status, "loading");
  assert.equal(resetState.requestId, 2);
  assert.equal(scheduler.jobs.size, 1);

  const newest = guard.run(() => "winner");
  assert.equal(nestedSignal.aborted, true);
  assert.equal((await pending).status, "cancelled");
  assert.equal((await nested).status, "superseded");
  const result = await newest;
  assert.equal(result.status, "success");
  assert.equal(result.data, "winner");
  await Promise.resolve();
  assert.equal(guard.state, result);
  assert.equal(guard.state.data, "winner");
  assert.equal(scheduler.jobs.size, 0);
  assert.deepEqual(states, [
    "1:loading",
    "2:loading",
    "3:loading",
    "3:success",
  ]);
});

test("reset preserves disposal performed by an abort listener", async () => {
  const guard = createFetchGuard({ timeoutMs: null });
  let disposalResult;
  const pending = guard.run(({ signal }) => {
    signal.addEventListener("abort", () => {
      disposalResult = guard.dispose();
    });
    return new Promise(() => {});
  });

  const resetState = guard.reset();
  assert.equal(disposalResult, true);
  assert.equal(resetState.status, "disposed");
  assert.equal(resetState.reason, "disposed");
  assert.equal(guard.state, resetState);
  assert.equal(guard.disposed, true);
  assert.equal((await pending).status, "cancelled");
  assert.equal(guard.state, resetState);
  assert.equal(guard.cancel(), false);
  assert.equal(guard.dispose(), false);
  assert.throws(() => guard.run(() => "forbidden"), /disposed/i);
  assert.throws(() => guard.reset(), /disposed/i);
});

// Additional final-review adversarial cases; all source cases above are retained.

test("nested reset in an abort listener preserves replacement and unwinds reset depth", async () => {
  const scheduler = new ManualScheduler();
  const states = [];
  const guard = createFetchGuard({
    scheduler,
    timeoutMs: 50,
    onState: (state) => states.push(`${state.requestId}:${state.status}`),
  });
  let innerReset;
  let nested;
  const pending = guard.run(({ signal }) => {
    signal.addEventListener("abort", () => {
      innerReset = guard.reset();
      nested = guard.run(() => "nested reset replacement");
    });
    return new Promise(() => {});
  });

  const resetState = guard.reset();
  assert.equal(innerReset.status, "idle");
  assert.equal(innerReset.requestId, 1);
  assert.equal(resetState.status, "loading");
  assert.equal(resetState.requestId, 2);
  assert.equal(scheduler.jobs.size, 1);
  const oldResult = await pending;
  assert.equal(oldResult.status, "cancelled");
  assert.equal(oldResult.reason, "reset");
  assert.equal(guard.state, resetState);
  const result = await nested;
  assert.equal(result.status, "success");
  assert.equal(result.data, "nested reset replacement");
  assert.equal(guard.state, result);
  assert.equal(scheduler.jobs.size, 0);
  assert.deepEqual(states, [
    "1:loading",
    "1:idle",
    "2:loading",
    "2:success",
  ]);

  const failure = new Error("after nested reset");
  const afterReset = guard.run(() => {
    throw failure;
  });
  assert.equal(guard.state.status, "error");
  assert.equal(guard.state.requestId, 3);
  assert.equal((await afterReset).error, failure);
  assert.equal(scheduler.jobs.size, 0);
});

test("reset preserves disposal from its cancellation observer and ignores late work", async () => {
  const scheduler = new ManualScheduler();
  const states = [];
  let guard;
  let release;
  let signal;
  let disposalResult;
  guard = createFetchGuard({
    scheduler,
    timeoutMs: 50,
    onState(state) {
      states.push(`${state.requestId}:${state.status}`);
      if (state.status === "cancelled" && state.reason === "reset") {
        disposalResult = guard.dispose();
      }
    },
  });
  const pending = guard.run(({ signal: taskSignal }) => {
    signal = taskSignal;
    return new Promise((resolve) => {
      release = resolve;
    });
  });

  const resetState = guard.reset();
  assert.equal(disposalResult, true);
  assert.equal(resetState.status, "disposed");
  assert.equal(resetState.reason, "disposed");
  assert.equal(guard.state, resetState);
  assert.equal(guard.disposed, true);
  assert.equal(signal.aborted, true);
  assert.equal(scheduler.jobs.size, 0);
  const result = await pending;
  assert.equal(result.status, "cancelled");
  assert.equal(result.reason, "reset");
  release("late completion");
  await Promise.resolve();
  assert.equal(guard.state, resetState);
  assert.deepEqual(states, ["1:loading", "1:cancelled", "1:disposed"]);
  assert.equal(guard.dispose(), false);
  assert.equal(guard.cancel(), false);
});

test("an abort listener can cancel its reset replacement before deferred completion", async () => {
  const scheduler = new ManualScheduler();
  const states = [];
  const guard = createFetchGuard({
    scheduler,
    timeoutMs: 50,
    onState: (state) => states.push(`${state.requestId}:${state.status}`),
  });
  let nested;
  let nestedSignal;
  let cancellationResult;
  const pending = guard.run(({ signal }) => {
    signal.addEventListener("abort", () => {
      nested = guard.run(({ signal: replacementSignal }) => {
        nestedSignal = replacementSignal;
        return "must not revive";
      });
      cancellationResult = guard.cancel();
    });
    return new Promise(() => {});
  });

  const resetState = guard.reset();
  assert.equal(cancellationResult, true);
  assert.equal(resetState.status, "cancelled");
  assert.equal(resetState.reason, "cancelled");
  assert.equal(resetState.requestId, 2);
  assert.equal(nestedSignal.aborted, true);
  assert.equal(scheduler.jobs.size, 0);
  assert.equal((await pending).reason, "reset");
  const result = await nested;
  assert.equal(result.status, "cancelled");
  assert.equal(result.reason, "cancelled");
  assert.equal(result.data, null);
  await Promise.resolve();
  assert.equal(guard.state, resetState);
  assert.equal(guard.state, result);
  assert.equal(guard.cancel(), false);
  assert.deepEqual(states, ["1:loading", "2:loading", "2:cancelled"]);
});

test("a cleared old deadline cannot affect a reset replacement or repeat its timeout", async () => {
  const scheduler = new ManualScheduler();
  const states = [];
  const guard = createFetchGuard({
    scheduler,
    timeoutMs: 50,
    onState: (state) => states.push(`${state.requestId}:${state.status}`),
  });
  let nested;
  let nestedSignal;
  let releaseReplacement;
  const pending = guard.run(({ signal }) => {
    signal.addEventListener("abort", () => {
      nested = guard.run(({ signal: replacementSignal }) => {
        nestedSignal = replacementSignal;
        return new Promise((resolve) => {
          releaseReplacement = resolve;
        });
      });
    });
    return new Promise(() => {});
  });
  const [oldTimerId, oldTimer] = scheduler.firstJob();

  const resetState = guard.reset();
  const [replacementTimerId, replacementTimer] = scheduler.firstJob();
  assert.notEqual(replacementTimerId, oldTimerId);
  assert.equal(scheduler.jobs.has(oldTimerId), false);
  assert.equal(resetState.status, "loading");
  assert.equal(resetState.requestId, 2);
  oldTimer.callback();
  assert.equal(guard.state, resetState);
  assert.equal(nestedSignal.aborted, false);
  assert.equal(scheduler.jobs.size, 1);
  assert.equal(scheduler.fire(replacementTimerId), true);
  replacementTimer.callback();

  assert.equal((await pending).status, "cancelled");
  const result = await nested;
  assert.equal(result.status, "timeout");
  assert.equal(result.requestId, 2);
  assert.ok(result.error instanceof RequestTimeoutError);
  assert.equal(result.error.timeoutMs, 50);
  assert.equal(nestedSignal.aborted, true);
  assert.equal(scheduler.jobs.size, 0);
  assert.equal(scheduler.fire(replacementTimerId), false);
  releaseReplacement("too late");
  for (let tick = 0; tick < 4; tick += 1) await Promise.resolve();
  assert.equal(guard.state, result);
  assert.equal(scheduler.jobs.size, 0);
  assert.deepEqual(states, ["1:loading", "2:loading", "2:timeout"]);
});

test("disposal reentered from successful timer cleanup remains terminal", async () => {
  const scheduler = new ManualScheduler();
  const states = [];
  let guard;
  let disposalResult;
  let clearCalls = 0;
  scheduler.clearTimeout = function (id) {
    this.jobs.delete(id);
    clearCalls += 1;
    disposalResult = guard.dispose();
  };
  guard = createFetchGuard({
    scheduler,
    timeoutMs: 50,
    onState: (state) => states.push(state.status),
  });

  const result = await guard.run(() => "settled before cleanup");
  assert.equal(result.status, "success");
  assert.equal(result.data, "settled before cleanup");
  assert.equal(result.requestId, 1);
  assert.equal(disposalResult, true);
  assert.equal(guard.disposed, true);
  assert.equal(guard.state.status, "disposed");
  assert.equal(guard.state.reason, "disposed");
  assert.equal(guard.state.requestId, 1);
  assert.notEqual(guard.state, result);
  assert.equal(clearCalls, 1);
  assert.equal(scheduler.jobs.size, 0);
  assert.deepEqual(states, ["loading", "disposed"]);
  assert.equal(guard.dispose(), false);
  assert.equal(guard.cancel(), false);
  assert.throws(() => guard.run(() => "forbidden"), /disposed/i);
});

test("a throwing timer cleanup can report and dispose during reset without losing disposed", async () => {
  const scheduler = new ManualScheduler();
  const failure = new Error("cleanup failed after removing timer");
  const reports = [];
  const states = [];
  let guard;
  let signal;
  let disposalResult;
  scheduler.clearTimeout = function (id) {
    this.jobs.delete(id);
    throw failure;
  };
  guard = createFetchGuard({
    scheduler,
    timeoutMs: 50,
    onState: (state) => states.push(state.status),
    onObserverError(error, observedState) {
      reports.push({ error, observedState });
      disposalResult = guard.dispose();
    },
  });
  const pending = guard.run(({ signal: taskSignal }) => {
    signal = taskSignal;
    return new Promise(() => {});
  });
  const [, oldTimer] = scheduler.firstJob();

  const resetState = guard.reset();
  oldTimer.callback();
  assert.equal(disposalResult, true);
  assert.equal(resetState.status, "disposed");
  assert.equal(resetState.reason, "disposed");
  assert.equal(guard.state, resetState);
  assert.equal(guard.disposed, true);
  assert.equal(signal.aborted, true);
  assert.equal(scheduler.jobs.size, 0);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].error, failure);
  assert.equal(reports[0].observedState.status, "cancelled");
  assert.equal(reports[0].observedState.reason, "reset");
  assert.equal(reports[0].observedState.requestId, 1);
  assert.equal(Object.isFrozen(reports[0].observedState), true);
  const result = await pending;
  assert.equal(result.status, "cancelled");
  assert.equal(result.reason, "reset");
  assert.equal(result.error, null);
  assert.equal(guard.state, resetState);
  assert.deepEqual(states, ["loading", "disposed"]);
  assert.equal(guard.cancel(), false);
  assert.equal(guard.dispose(), false);
});
