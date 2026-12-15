const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

export class RequestTimeoutError extends Error {
  constructor(timeoutMs) {
    super(`Request timed out after ${timeoutMs} ms`);
    this.name = "TimeoutError";
    this.code = "ETIMEDOUT";
    this.timeoutMs = timeoutMs;
  }
}

function requireObject(value, name) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object`);
  }
}

function checkTimeout(timeoutMs) {
  if (
    timeoutMs !== null &&
    (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 0 ||
      timeoutMs > MAX_TIMEOUT_MS
    )
  ) {
    throw new RangeError(
      `timeoutMs must be null or an integer from 0 to ${MAX_TIMEOUT_MS}`,
    );
  }
  return timeoutMs;
}

function normalizeError(value) {
  if (value instanceof Error) return value;
  let message;
  try {
    message = String(value);
  } catch {
    message = "Request failed with a non-Error value";
  }
  return new Error(message, { cause: value });
}

function abortError(reason) {
  const error = new Error(`Request ${reason}`);
  error.name = "AbortError";
  error.code = "ABORT_ERR";
  return error;
}

function snapshot(requestId, status, payload = {}) {
  return Object.freeze({
    requestId,
    status,
    data: status === "success" ? payload.data : null,
    error: payload.error ?? null,
    reason: payload.reason ?? null,
  });
}

/**
 * Latest request wins. Publish UI state only through onState.
 *
 * run(task, { timeoutMs }) calls task({ signal, requestId }).
 * Task failures resolve with status "error"; invalid arguments throw.
 * Superseded tasks settle immediately, even when their work hangs.
 * null disables the deadline; 0 schedules timeout on the next timer dispatch.
 *
 * cancel returns a boolean. reset returns idle unless a cancellation callback
 * starts a newer request or disposes the guard; that newer state is preserved.
 * Tasks started during reset still run synchronously, but their task outcomes
 * cross an extra promise reaction before settlement. This lets a caller await
 * the old cancellation and observe the replacement's loading state before an
 * immediate task result completes. Explicit cancellation and deadlines remain
 * able to settle the replacement first.
 * Settlement commits state and resolves the result before timer cleanup,
 * because scheduler hooks and observer error handlers can also reenter.
 * dispose returns true once, then false. run and reset throw after disposal.
 * scheduler injection allows deterministic tests with no wall-clock waits.
 */
export function createFetchGuard(options = {}) {
  requireObject(options, "options");
  const defaultTimeout = checkTimeout(
    options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs,
  );
  const onState = options.onState === undefined ? () => {} : options.onState;
  const onObserverError = options.onObserverError === undefined
    ? () => {}
    : options.onObserverError;

  if (typeof onState !== "function") {
    throw new TypeError("onState must be a function");
  }
  if (typeof onObserverError !== "function") {
    throw new TypeError("onObserverError must be a function");
  }

  const scheduler = options.scheduler === undefined
    ? globalThis
    : options.scheduler;
  if (
    scheduler === null ||
    typeof scheduler !== "object" ||
    typeof scheduler.setTimeout !== "function" ||
    typeof scheduler.clearTimeout !== "function"
  ) {
    throw new TypeError("scheduler must provide setTimeout and clearTimeout");
  }

  const setTimer = scheduler.setTimeout.bind(scheduler);
  const clearTimer = scheduler.clearTimeout.bind(scheduler);
  let sequence = 0;
  let active = null;
  let disposed = false;
  let resetDepth = 0;
  let state = snapshot(0, "idle");

  function reportObserverError(error, observedState) {
    try {
      onObserverError(error, observedState);
    } catch {
      // Observer failures must not interrupt settlement or cleanup.
    }
  }

  function clearTimerSafely(handle) {
    try {
      clearTimer(handle);
    } catch (error) {
      reportObserverError(error, state);
    }
  }

  function notifyIfCurrent(nextState) {
    if (state !== nextState) return;
    try {
      onState(nextState);
    } catch (error) {
      reportObserverError(error, nextState);
    }
  }

  function finish(record, status, payload = {}, shouldAbort = false) {
    if (record.done) return false;
    record.done = true;

    const hadTimer = record.hasTimer;
    const timer = record.timer;
    record.hasTimer = false;
    record.timer = null;

    const result = snapshot(record.requestId, status, payload);
    const ownsCurrentState = active === record && sequence === record.requestId;
    if (ownsCurrentState) {
      active = null;
      state = result;
    }
    record.resolve(result);

    // Cleanup is user-controlled through scheduler injection. Commit settlement
    // first so a cleanup hook can dispose or start work without finding a done
    // record still active, or having its newer state overwritten on return.
    if (hadTimer) clearTimerSafely(timer);

    if (shouldAbort && !record.controller.signal.aborted) {
      record.controller.abort(
        result.error ?? abortError(result.reason ?? status),
      );
    }

    // Cleanup hooks and abort listeners can synchronously change the state.
    if (ownsCurrentState) notifyIfCurrent(result);
    return true;
  }

  function isCurrent(record) {
    return (
      !record.done &&
      !disposed &&
      active === record &&
      sequence === record.requestId
    );
  }

  function nextSequence() {
    if (sequence === Number.MAX_SAFE_INTEGER) {
      throw new RangeError("request sequence exhausted");
    }
    sequence += 1;
    return sequence;
  }

  function run(task, runOptions = {}) {
    if (disposed) throw new Error("Fetch guard is disposed");
    if (typeof task !== "function") {
      throw new TypeError("task must be a function");
    }
    requireObject(runOptions, "run options");
    const timeoutMs = checkTimeout(
      runOptions.timeoutMs === undefined
        ? defaultTimeout
        : runOptions.timeoutMs,
    );
    const deferTaskCompletion = resetDepth > 0;

    const controller = new AbortController();
    const requestId = nextSequence();
    let resolveResult;
    const resultPromise = new Promise((resolve) => {
      resolveResult = resolve;
    });
    const record = {
      requestId,
      controller,
      resolve: resolveResult,
      done: false,
      timer: null,
      hasTimer: false,
    };

    const previous = active;
    active = record;
    const loading = snapshot(requestId, "loading");
    state = loading;

    if (previous !== null) {
      finish(previous, "superseded", { reason: "superseded" }, true);
    }
    notifyIfCurrent(loading);

    // A state observer or an abort listener can reenter run().
    if (!isCurrent(record)) return resultPromise;

    if (timeoutMs !== null) {
      let handle;
      try {
        handle = setTimer(() => {
          finish(
            record,
            "timeout",
            {
              error: new RequestTimeoutError(timeoutMs),
              reason: "timeout",
            },
            true,
          );
        }, timeoutMs);
      } catch (error) {
        finish(record, "error", { error: normalizeError(error), reason: "error" });
        return resultPromise;
      }

      if (record.done) {
        // Support schedulers that invoke a zero-delay callback synchronously.
        clearTimerSafely(handle);
        return resultPromise;
      }
      record.timer = handle;
      record.hasTimer = true;
    }

    if (!isCurrent(record)) return resultPromise;

    let work;
    try {
      work = task({ signal: controller.signal, requestId });
    } catch (error) {
      if (!deferTaskCompletion) {
        finish(record, "error", { error: normalizeError(error), reason: "error" });
        return resultPromise;
      }
      // A synchronous failure is a task outcome too. Keep the same boundary
      // as successful values for requests started inside reset callbacks.
      work = Promise.reject(error);
    }

    // Without this extra reaction, an abort listener's immediate result can
    // publish success before the reset caller resumes from awaiting the old,
    // already-cancelled request. Invoke the task synchronously, but consume its
    // outcome after that continuation has had an opportunity to observe loading.
    const completion = deferTaskCompletion
      ? Promise.resolve().then(() => work)
      : Promise.resolve(work);

    completion.then(
      (data) => finish(record, "success", { data }),
      (error) => finish(
        record,
        "error",
        { error: normalizeError(error), reason: "error" },
      ),
    );
    return resultPromise;
  }

  function cancel() {
    if (disposed || active === null) return false;
    return finish(
      active,
      "cancelled",
      { reason: "cancelled" },
      true,
    );
  }

  function reset() {
    if (disposed) throw new Error("Fetch guard is disposed");
    const sequenceAtStart = sequence;
    resetDepth += 1;

    try {
      if (active !== null) {
        finish(
          active,
          "cancelled",
          { reason: "reset" },
          true,
        );
      }

      // Callbacks may start a newer request or dispose the guard without
      // advancing the sequence. Preserve either state rather than publishing idle.
      if (disposed || sequence !== sequenceAtStart || active !== null) return state;

      state = snapshot(sequence, "idle");
      notifyIfCurrent(state);
      return state;
    } finally {
      // A depth counter also covers nested reset calls and always unwinds.
      resetDepth -= 1;
    }
  }

  function dispose() {
    if (disposed) return false;
    disposed = true;
    if (active !== null) {
      finish(
        active,
        "disposed",
        { reason: "disposed" },
        true,
      );
    } else {
      state = snapshot(sequence, "disposed", { reason: "disposed" });
      notifyIfCurrent(state);
    }
    return true;
  }

  return {
    run,
    cancel,
    reset,
    dispose,
    get state() {
      return state;
    },
    get disposed() {
      return disposed;
    },
  };
}

export default createFetchGuard;
