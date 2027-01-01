import { expect, onTestFinished, test, vi } from "@destack/test";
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

test("read the icons of a package once", async () => {
    // serve a square of another package, and record what fails
    const read = vi.fn(async (owner: PackageVersion) => [
        { package: owner, name: "square", drawing: SQUARE },
    ]);
    const reported = vi.spyOn(globalThis, "reportError").mockImplementation(() => undefined);
    onTestFinished(() => reported.mockRestore());
    const library = new IconLibrary([{ package: APP, name: "square", drawing: SQUARE }], read);
    const [own, next, other, unknown] = [
        { package: APP, name: "square" },
        { package: { ...APP, version: "2026.10.0" }, name: "square" },
        { package: OTHER, name: "square" },
        { package: OTHER, name: "circle" },
    ];
    const before = [own, next, other].map((icon) => library.isLoaded(icon));

    // load each twice, the unknown one blank
    const icons = [own, next, other, unknown];
    await Promise.all([...icons, ...icons].map((icon) => library.load(icon)));

    expect({
        before,
        symbols: icons.map((icon) => library.symbol(icon)),
        reads: read.mock.calls,
        reported: reported.mock.calls,
    }).toEqual({
        before: [true, false, false],
        symbols: [
            `<symbol id="square" viewBox="0 0 24 24">${SQUARE.body}</symbol>`,
            `<symbol id="square" viewBox="0 0 24 24">${SQUARE.body}</symbol>`,
            `<symbol id="square" viewBox="0 0 24 24">${SQUARE.body}</symbol>`,
            '<symbol id="circle" viewBox="0 0 24 24"></symbol>',
        ],
        reads: [[next.package], [OTHER]],
        reported: [[new TypeError("icon 'circle' of '@example/other' is not declared")]],
    });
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

test("load a rare icon after the common ones", async () => {
    // load a common icon, then a rare one
    const library = new IconLibrary([]);
    const icons = ["plus", "croissant", "fill/croissant"] as const;
    const loaded = [icons.map((icon) => library.isLoaded(icon))];
    for (const icon of icons) {
        await library.load(icon);
        loaded.push(icons.map((each) => library.isLoaded(each)));
    }

    // find each symbol in its file
    const symbols = icons.map((icon) => library.symbol(icon).split(">")[0]);
    expect({ loaded, symbols }).toEqual({
        loaded: [
            [false, false, false],
            [true, false, false],
            [true, true, false],
            [true, true, true],
        ],
        symbols: [
            '<symbol id="plus" viewBox="0 0 24 24"',
            '<symbol id="croissant" viewBox="0 0 24 24"',
            '<symbol id="croissant" viewBox="0 0 24 24"',
        ],
    });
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
