import { expect, test } from "@destack/test";
import { markup, render } from "@destack/view/test";
import { Tile, TileMedia, TileTitle } from "./index.ts";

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
