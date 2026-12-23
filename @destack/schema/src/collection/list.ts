/** The offset basis of 32-bit FNV-1a, from the FNV specification. */
const FNV_OFFSET = 0x81_1c_9d_c5;

/** The prime of 32-bit FNV-1a, from the FNV specification. */
const FNV_PRIME = 0x01_00_01_93;

/** Pair the items of two aligned lists, refusing lists of different lengths. */
export function zip<Left, Right>(left: readonly Left[], right: readonly Right[]): [Left, Right][] {
    // require equal lengths
    if (left.length !== right.length) {
        throw new RangeError(
            `aligned lists have different lengths: ${left.length} and ${right.length}`,
        );
    }

    // walk both lists together
    const pairs: [Left, Right][] = [];
    const rights = right[Symbol.iterator]();
    for (const item of left) {
        const next = rights.next();
        if (next.done === true) {
            throw new RangeError("an aligned list ended early");
        }
        pairs.push([item, next.value]);
    }

    return pairs;
}

/** Read the item at an index, from the end for a negative one, refusing a missing one. */
export function nth<Item>(list: readonly Item[], index: number): Item {
    const item = list.at(index);
    if (item === undefined) {
        throw new RangeError(`a list of ${list.length} items has no item ${index}`);
    }

    return item;
}

/** Report whether two lists have the same items in the same order. */
export function isSameList<Item>(one: readonly Item[], other: readonly Item[]): boolean {
    return one.length === other.length && one.every((item, index) => item === other[index]);
}

/** Pick the item of a key by its hash. */
export function pick<Item>(list: readonly Item[], key: string): Item {
    // hash the key's code units with 32-bit FNV-1a
    let hash = FNV_OFFSET;
    for (let index = 0; index < key.length; index++) {
        hash = Math.imul(hash ^ key.charCodeAt(index), FNV_PRIME);
    }

    return nth(list, (hash >>> 0) % list.length);
}
