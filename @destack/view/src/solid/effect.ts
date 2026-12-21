import * as solid from "solid-js";
import type { ComputeFunction, EffectBundle, EffectFunction, EffectOptions } from "solid-js";

/** Run an effect after its compute, its compute failing to the nearest boundary by default. */
export function createEffect<const Value>(
    compute: ComputeFunction<undefined | NoInfer<Value>, Value>,
    effect: EffectFunction<NoInfer<Value>, Value> | EffectBundle<NoInfer<Value>, Value>,
    options?: EffectOptions,
): void {
    // give a bare effect the error arm of render effects: the nearest boundary
    const bundle = typeof effect === "function" ? { effect, error: escalate } : effect;
    solid.createEffect(compute, bundle, options);
}

/** Throw a failure on from an effect's error arm, which hands it to the nearest boundary. */
function escalate(error: unknown): never {
    throw error;
}
