import { expect, test } from "@destack/test";
import { Digest } from "@destack/schema";
import { BuildLayer, BuildLayerTable, type BuildLayerFile } from "./layer.ts";

/** Draw a digest from a seed, as a layer keys its files. */
function digestOf(seed: number): Digest {
    // spread the seed over 32 bytes by a multiplicative hash
    const bytes = new Uint8Array(32);
    let state = seed * 2_654_435_761 + 1;
    for (let index = 0; index < bytes.length; index += 1) {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        bytes[index] = state % 256;
    }

    return Digest.parse(bytes.toHex());
}

test("find files by digest", () => {
    // write a thousand files in shuffled order
    const placed: BuildLayerFile[] = Array.from({ length: 1000 }, (_, index) => ({
        digest: digestOf(index),
        size: index * 13,
    }));
    const shuffled = placed.toSorted((left, right) => (left.size % 97) - (right.size % 97));
    const bytes = BuildLayerTable.encode(shuffled);
    const files = new BuildLayerTable(bytes);

    // expect the count and the rows alone, each file back, and none outside the table or in an empty one
    expect({
        bytes: bytes.byteLength,
        found: placed.map((file) => files.find(file.digest)),
        outside: [1000, 1001].map((seed) => files.find(digestOf(seed))),
        empty: new BuildLayerTable(new Uint8Array()).find(digestOf(0)),
    }).toEqual({
        bytes: 4 + 1000 * 36,
        found: placed,
        outside: [undefined, undefined],
        empty: undefined,
    });
});

test("tell native files from others", () => {
    // take an addon, each system's libraries, and files named alike
    const paths = [
        "binding.darwin-arm64.node",
        "lib/libdestack.dylib",
        "destack.dll",
        "libdestack.so.1.2",
        "node.js",
        "browser/dll.css",
        "also",
    ];

    expect(paths.filter((path) => BuildLayer.isNative(path))).toEqual(paths.slice(0, 4));
});
