import { expect, test } from "@destack/test";
import { Digest } from "@destack/schema";
import { BuildLayerTable, type BuildLayerFile } from "./layer.ts";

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

test("find linked table files", () => {
    // write a thousand files in shuffled order, with multibyte paths
    const placed: BuildLayerFile[] = Array.from({ length: 1000 }, (_, index) => ({
        digest: digestOf(index),
        size: index * 13,
        addressing: "path",
        path: `build-${String(index % 7)}/src/ünïcode/${String(index)}.js`,
    }));
    const shuffled = placed.toSorted((left, right) => (left.size % 97) - (right.size % 97));
    const files = new BuildLayerTable(BuildLayerTable.encode(shuffled), "path");

    // expect each file's path and size back, and nothing for digests outside the table
    const found = placed.map((file) => files.find(file.digest));
    const outside = [1000, 1001, 1002].map((seed) => files.find(digestOf(seed)));
    expect({ found, outside }).toEqual({
        found: placed,
        outside: [undefined, undefined, undefined],
    });
});

test("find files by digest", () => {
    // write a table of three files found by their digests
    const placed: BuildLayerFile[] = [0, 1, 2].map((seed) => ({
        digest: digestOf(seed),
        size: seed + 1,
        addressing: "digest",
    }));
    const bytes = BuildLayerTable.encode(placed);
    const files = new BuildLayerTable(bytes, "digest");

    // expect the count and the rows alone, and each file by its digest
    expect({
        bytes: bytes.byteLength,
        found: placed.map((file) => files.find(file.digest)),
        empty: new BuildLayerTable(new Uint8Array(), "path").find(digestOf(0)),
    }).toEqual({
        bytes: 4 + 3 * 40,
        found: placed,
        empty: undefined,
    });
});
