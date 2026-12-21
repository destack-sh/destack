import * as solid from "solid-js";
import type { ComputeFunction, EffectBundle, EffectFunction, EffectOptions } from "solid-js";

/** Run an effect, failing its compute to the nearest boundary. */
export function createEffect<const Value>(
    compute: ComputeFunction<undefined | NoInfer<Value>, Value>,
    effect: EffectFunction<NoInfer<Value>, Value> | EffectBundle<NoInfer<Value>, Value>,
    options?: EffectOptions,
): void {
    // fail a bare effect to the boundary
    const bundle = typeof effect === "function" ? { effect, error: escalate } : effect;
    solid.createEffect(compute, bundle, options);
}

/** Rethrow an effect's failure to the nearest boundary. */
function escalate(error: unknown): never {
    throw error;
}
