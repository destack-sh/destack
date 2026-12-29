import { expect, test } from "@destack/test";
import { canonicalize, JsonValue } from "./json.ts";

test("count the bytes of JSON text", () => {
    // count at least the bytes of values without escaped characters
    const values: JsonValue[] = [
        null,
        false,
        -1.7976931348623157e308,
        "",
        "ä€😀",
        [],
        {},
        [[1, 2], ["a"]],
        { title: "Bread", rows: [{ "a€": null }, { rank: 0 }] },
    ];
    const sizes = values.map((value) => [
        JsonValue.bytes(value),
        new TextEncoder().encode(JSON.stringify(value)).length,
    ]);
    expect(sizes.filter(([counted = 0, written = 0]) => counted < written)).toEqual([]);

    // count half of an escaped character
    const escaped = "\u0001".repeat(1000);
    expect([JsonValue.bytes(escaped), JSON.stringify(escaped).length]).toEqual([3006, 6002]);
});

test("serialize canonical JSON", () => {
    // sort keys at every depth and leave out undefined fields
    const value = { beta: [1, { delta: true, gamma: null }], alpha: "x", skipped: undefined };
    expect(canonicalize(value)).toBe('{"alpha":"x","beta":[1,{"delta":true,"gamma":null}]}');
});

test("compare JSON values structurally", () => {
    // match equal objects regardless of key order and undefined fields
    expect(
        JsonValue.equals(
            { beta: [1, { delta: true, gamma: null }], alpha: "x", skipped: undefined },
            { alpha: "x", beta: [1, { gamma: null, delta: true }] },
        ),
    ).toBe(true);
    expect(JsonValue.equals(0, -0)).toBe(true);

    // distinguish differing scalars, lengths, keys and non-plain objects
    expect(JsonValue.equals({ first: 1 }, { first: 1, second: 2 })).toBe(false);
    expect(JsonValue.equals([1, 2], [1, 2, 3])).toBe(false);
    expect(JsonValue.equals([1], { 0: 1 })).toBe(false);
    expect(JsonValue.equals(new Date(0), new Date(0))).toBe(false);
});

test("tell empty values from others", () => {
    const values = [undefined, null, "", [], 0, false, " ", {}, [null]];

    expect(values.filter((value) => JsonValue.isEmpty(value))).toEqual([undefined, null, "", []]);
});

test("refuse values JSON cannot represent", () => {
    // refuse non-finite numbers, class instances and functions
    expect(() => canonicalize(Number.NaN)).toThrow(new TypeError("value is not JSON: 'number'"));
    expect(() => canonicalize({ at: new Date(0) })).toThrow(
        new TypeError("value is not JSON: 'Date'"),
    );
    expect(() => canonicalize([() => 1])).toThrow(new TypeError("value is not JSON: 'function'"));
});
