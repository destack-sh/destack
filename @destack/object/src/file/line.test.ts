import { Localization } from "@destack/locale";
import { expect, test } from "@destack/test";
import { ObjectFile } from "./index.ts";

/** English, without the marks that isolate a value's direction. */
const ENGLISH = Localization.of("en", [], { timeZone: "UTC", bidiIsolation: "none" });

test("write files on one line", () => {
    // write an image and a plain file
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
