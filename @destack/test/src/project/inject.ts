import * as vitest from "vitest";
import type { ProvidedContext } from "vitest";

/** Read a value the run's setup provides to a test. */
export function inject<Key extends keyof ProvidedContext>(key: Key): ProvidedContext[Key] {
    return vitest.inject(key);
}
