/** Read the value a map has for a key it must have, refusing a missing one. */
export function found<Key, Value>(map: ReadonlyMap<Key, Value>, key: Key): Value {
    const value = map.get(key);

    // refuse a missing key, quoting one that reads as text
    if (value === undefined && (typeof key === "string" || typeof key === "number")) {
        throw new RangeError(`a map of ${map.size} entries is missing required key '${key}'`);
    }
    // refuse any other missing key
    else if (value === undefined) {
        throw new RangeError(`a map of ${map.size} entries is missing a required key`);
    }

    return value;
}
