import { expect, test } from "@destack/test";
import { IconSheetName } from "./icon.ts";
import { IconLibrary } from "../library/library.ts";
import { IconSprite } from "./sprite.ts";

/** Read the ids of appended symbols, and the ids their masks refer to. */
function ids(markup: readonly string[]): { readonly symbols: string[]; readonly masks: string[] } {
    const joined = markup.join("");

    return {
        symbols: [...joined.matchAll(/<symbol id="([^"]+)"/gu)].map((match) => match[1] ?? ""),
        masks: [...joined.matchAll(/url\(#([^)]+)\)/gu)].map((match) => match[1] ?? ""),
    };
}

test("append each drawn icon's symbol once, its ids prefixed by sheet", async () => {
    // load every sheet, and hold a page that already has the app icon's symbol
    const library = new IconLibrary([]);
    await Promise.all(IconSheetName.options.map(async (sheet) => await library.load(sheet)));
    const appended: string[] = [];
    const sprite = new IconSprite(library, {
        has: (id) => id === "icon-app-tasks",
        append: (symbol) => appended.push(symbol),
    });

    // draw a core icon twice, a filled one and the app icon the page holds
    const used = (["nut", "fill/air-vent", "nut", "app/tasks"] as const).map((icon) =>
        sprite.use(icon),
    );

    expect({ used, appended: ids(appended) }).toEqual({
        used: ["icon-nut", "icon-fill-air-vent", "icon-nut", "icon-app-tasks"],
        appended: {
            symbols: ["icon-nut", "icon-fill-air-vent"],
            masks: ["icon-fill-air-vent-cut-air-vent"],
        },
    });
});

test("append a symbol once its sheet loads", async () => {
    // draw an icon of a sheet not loaded yet, then wait for its sheet
    const library = new IconLibrary([]);
    const appended: string[] = [];
    const sprite = new IconSprite(library, {
        has: () => false,
        append: (symbol) => appended.push(symbol),
    });
    sprite.use("bell");
    const before = appended.length;
    await library.load("core");

    expect({ before, after: ids(appended).symbols }).toEqual({ before: 0, after: ["icon-bell"] });
});
