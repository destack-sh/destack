import { expect, test } from "@destack/test";
import { markup, render } from "@destack/view/test";
import { Tile, TileGroup, TileMedia, TileTitle } from "./index.ts";

test("render tiles in a group", () => {
    const { container } = render(() => (
        <TileGroup>
            <Tile href="/tasks">
                <TileMedia>!</TileMedia>
                <TileTitle>Tasks</TileTitle>
            </Tile>
        </TileGroup>
    ));

    expect(markup(container)).toBe(
        '<div data-slot="tile-group"><a data-slot="tile" href="/tasks"><span data-slot="tile-media">!</span>' +
            '<span data-slot="tile-title">Tasks</span></a></div>',
    );
});
