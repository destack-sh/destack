import { expect, test } from "@destack/test";
import { IconSheetName } from "./icon.ts";
import { IconLibrary } from "../library/library.ts";
import { IconSprite } from "./sprite.ts";

/** Read the ids of a sprite's symbols, and the ids its masks refer to. */
function ids(markup: string): { readonly symbols: string[]; readonly masks: string[] } {
    return {
        symbols: [...markup.matchAll(/<symbol id="([^"]+)"/gu)].map((match) => match[1] ?? ""),
        masks: [...markup.matchAll(/url\(#([^)]+)\)/gu)].map((match) => match[1] ?? ""),
    };
}

test("write each drawn icon's symbol once, its ids prefixed by sheet", async () => {
    // load every sheet
    const library = new IconLibrary([]);
    await Promise.all(IconSheetName.options.map(async (sheet) => await library.load(sheet)));

    // draw a core icon twice and a filled one, write, then draw an app icon and write again
    const sprite = new IconSprite(library);
    const used = [sprite.use("nut"), sprite.use("fill/air-vent"), sprite.use("nut")];
    const first = ids(sprite.write());
    sprite.use("app/tasks");
    const second = ids(sprite.write());

    expect({ used, first, second, third: sprite.write() }).toEqual({
        used: ["icon-nut", "icon-fill-air-vent", "icon-nut"],
        first: {
            symbols: ["icon-nut", "icon-fill-air-vent"],
            masks: ["icon-fill-air-vent-cut-air-vent"],
        },
        second: { symbols: ["icon-app-tasks"], masks: [] },
        third: "",
    });
});
