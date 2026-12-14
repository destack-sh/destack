import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import { Grid } from "./index.ts";

test("fit columns by minimum", () => {
    const { container } = render(() => (
        <>
            <Grid />
            <Grid min="12rem" space="2" />
        </>
    ));
    const grids = [...container.querySelectorAll("[data-slot=grid]")];

    // each grid marks its columns and gap for its styles to read
    expect(grids.map((grid) => grid.getAttribute("style"))).toEqual([
        "--x-gridTemplateColumns: repeat(auto-fill, minmax(min(16rem, 100%), 1fr)); --x-gap: var(--destack-space-4);",
        "--x-gridTemplateColumns: repeat(auto-fill, minmax(min(12rem, 100%), 1fr)); --x-gap: var(--destack-space-2);",
    ]);
});
