/** Read the value a map has for a key it must have, refusing a missing one by its name. */
export function found<Key, Value>(map: ReadonlyMap<Key, Value>, key: Key): Value {
    const value = map.get(key);
    if (value === undefined) {
        const named = typeof key === "string" || typeof key === "number" ? String(key) : "unnamed";
        throw new RangeError(`a map of ${map.size} entries is missing required key '${named}'`);
    }

    return value;
}
