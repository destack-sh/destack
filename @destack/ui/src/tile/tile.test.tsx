import { expect, test } from "@destack/test";
import { markup, render } from "@destack/view/test";
import { ICON_SKIES } from "@destack/icon";
import { Tile, TileMedia, TileSky, TileTitle } from "./index.ts";

test("render a tile", () => {
    const { container } = render(() => (
        <Tile href="/tasks">
            <TileMedia>!</TileMedia>
            <TileTitle>Tasks</TileTitle>
        </Tile>
    ));

    expect(markup(container)).toBe(
        '<a data-slot="tile" href="/tasks"><span data-slot="tile-media">!</span>' +
            '<span data-slot="tile-title">Tasks</span></a>',
    );
});

test("render a tile's colour icon on its sky", () => {
    const { container } = render(() => <TileSky sky={ICON_SKIES.night}>!</TileSky>);

    // draw the sky behind it and size the icon to four fifths of the tile
    expect(markup(container)).toBe(
        '<span data-slot="tile-sky" style="--x-backgroundImage: linear-gradient(180deg, #0b1730, #1d3a5f, #4f7f97); --x-fontSize: calc(calc(var(--destack-size-4) + var(--destack-space-2)) * 0.8);">!</span>',
    );
});
