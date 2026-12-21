import { Localization } from "@destack/locale";
import { expect, test } from "@destack/test";
import { FileSize, ObjectFile } from "./index.ts";

/** English, without the marks that isolate a value's direction. */
const ENGLISH = Localization.of("en", [], { timeZone: "UTC", bidiIsolation: "none" });

test("format sizes", () => {
    expect(
        [0, 1, 999, 1000, 999_949, 999_950, 5_000_000_000, 2e15].map((size) =>
            FileSize.write(size, ENGLISH.number),
        ),
    ).toEqual(["0 bytes", "1 byte", "999 bytes", "1 kB", "999.9 kB", "1 MB", "5 GB", "2,000 TB"]);
});

test("write files on one line", () => {
    // write an image with its dimensions, and another file without
    const file = { parts: [], size: 135, name: "cover.png", type: "image/png", signature: "" };
    expect([
        ObjectFile.line({ ...file, image: { width: 64, height: 32 } }, ENGLISH),
        ObjectFile.line(
            { ...file, name: "notes.pdf", type: "application/pdf", size: 2_400_000, image: null },
            ENGLISH,
        ),
    ]).toEqual([
        "cover.png · image/png · 64×32 · 135 bytes",
        "notes.pdf · application/pdf · 2.4 MB",
    ]);
});
