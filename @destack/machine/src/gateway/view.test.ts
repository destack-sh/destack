import { expect, test } from "@destack/test";
import { OriginView } from "./view.ts";

/** The universe's origin. */
const UNIVERSE = "https://destack.app";

test("let a page's own space frame it, and nobody the universe's pages", () => {
    // name a host of the page's space, one of another space, and lookalikes of the universe
    const pages = [
        ["https://notes--home--ada.destack.space", "https://home--ada.destack.space"],
        ["https://notes--home--ada.destack.space", "https://home--bob.destack.space"],
        [UNIVERSE, UNIVERSE],
        [UNIVERSE, "https://home--destack.app"],
        [UNIVERSE, "https://notes--home--destack.app"],
    ] as const;
    const ancestors = pages.map(([origin, host]) => {
        const page = new URL("/approval", origin);
        page.searchParams.set("host", host);

        return OriginView.ancestors(page, UNIVERSE);
    });

    expect(ancestors).toEqual([
        "'self' https://home--ada.destack.space",
        "'self'",
        "'none'",
        "'none'",
        "'none'",
    ]);
});
