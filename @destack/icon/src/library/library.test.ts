import { expect, test } from "@destack/test";
import { PackageVersion } from "@destack/package";
import { IconLibrary } from "./library.ts";

/** The package declaring the icon. */
const APP = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-00000000000c",
    name: "@example/app",
    version: "2026.9.0",
});

/** Another package, which declares none. */
const OTHER = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-00000000000d",
    name: "@example/other",
    version: "2026.9.0",
});

/** A drawing whose regular weight is a square, empty in the rest. */
const SQUARE = {
    thin: "",
    light: "",
    regular: '<rect width="256" height="256"/>',
    bold: "",
    fill: "",
    duotone: "",
};

test("draw declared icons by reference", () => {
    // find an icon by its package and name, and refuse one no package declares
    const library = new IconLibrary([{ package: APP, name: "square", weights: SQUARE }]);

    expect(library.get({ package: APP, name: "square" })).toBe(SQUARE);
    expect(() => library.get({ package: OTHER, name: "square" })).toThrow(
        new TypeError("icon 'square' of '@example/other' is not declared"),
    );
});
