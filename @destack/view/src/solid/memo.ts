import * as solid from "solid-js";
import type { ComputeFunction, MemoOptions, SourceAccessor } from "solid-js";

/** Derive a value that waits as its loading value. */
export function createMemo<Value>(
    compute: ComputeFunction<NoInfer<Value>, Value>,
    options: MemoOptions<Value> & { loadingValue: Value },
): SourceAccessor<Value>;
/** Derive a value, comparing it only with a value before, as a failed run leaves none. */
export function createMemo<Value>(
    compute: ComputeFunction<undefined | NoInfer<Value>, Value>,
    options?: MemoOptions<Value>,
): SourceAccessor<Value>;
/** Derive a value over both forms. */
export function createMemo<Value>(
    compute: ComputeFunction<undefined | NoInfer<Value>, Value>,
    options?: MemoOptions<Value>,
): SourceAccessor<Value> {
    // compare as given without a comparison of the caller's
    const equals = options?.equals;
    if (typeof equals !== "function") {
        return solid.createMemo(compute, options);
    }

    // NOTE #Cleanup: drop once Solid skips `equals` after a failed first run
    return solid.createMemo(compute, {
        ...options,
        equals: (before: Value, after: Value) =>
            before === undefined ? after === undefined : equals(before, after),
    });
}
