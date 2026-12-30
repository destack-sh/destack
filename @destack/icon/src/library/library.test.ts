import { expect, test } from "@destack/test";
import { PackageVersion } from "@destack/package";
import { present } from "@destack/schema";
import { Emblem, EMBLEMS } from "../emblem/index.ts";
import { CatalogIconName } from "../name/name.ts";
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

/** A drawing of a square. */
const SQUARE = { body: '<rect x="3" y="3" width="18" height="18"/>' };

test("draw declared icons by reference", () => {
    // find an icon by its package and name, and refuse one no package declares
    const library = new IconLibrary([{ package: APP, name: "square", drawing: SQUARE }]);

    expect(library.get({ package: APP, name: "square" })).toBe(SQUARE);
    expect(() => library.get({ package: OTHER, name: "square" })).toThrow(
        new TypeError("icon 'square' of '@example/other' is not declared"),
    );
});

test("read an emblem once its drawings load", async () => {
    const library = new IconLibrary([{ package: APP, name: "square", drawing: SQUARE }]);
    const square = { package: APP, name: "square" };
    const before = library.emblem("bell");

    // read an object of its own, then icons on a card
    await library.loadEmblem("bell");
    await library.loadEmblem("plus");
    const plus = library.emblem("plus")?.drawing.parts.at(-1);

    expect([before, library.emblem("bell"), library.emblem(square), plus]).toEqual([
        undefined,
        new Emblem(present(EMBLEMS.get("bell"), "the emblem of a bell")),
        Emblem.card(SQUARE.body),
        { name: "card", kind: "icon", body: '<path d="M12 5v14M5 12h14"/>' },
    ]);
});

test("draw a stored name without a drawing blank", async () => {
    // read a name of an older catalog, as an installation stores it
    const library = new IconLibrary([]);
    const stored = CatalogIconName.parse("app/tasks");
    await library.loadEmblem(stored);

    expect([library.symbol(stored), library.emblem(stored)]).toEqual([
        '<symbol id="app/tasks" viewBox="0 0 24 24"></symbol>',
        Emblem.card(""),
    ]);
});
