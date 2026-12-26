import { expect, test } from "@destack/test";
import { Errored } from "@destack/view";
import { defineRoutes, defineView } from "@destack/view/declare";
import { render } from "@destack/view/test";
import { FrameContext } from "../frame/context.ts";
import { term } from "../test/term.ts";
import { wiki } from "../test/wiki.ts";
import { PanelMenuListing } from "./listing.tsx";

/** A wiki whose sidebar lists the layouts of its terms. */
const view = defineView({
    name: "dictionary",
    title: wiki.title,
    objects: wiki.objects,
    routes: [
        defineRoutes(term, { list: async () => ({ default: () => null }), layouts: "sidebar" })
            .list,
    ],
    component: async () => ({ default: () => null }),
});

test("refuse content below layouts in the sidebar", () => {
    const { container } = render(() => (
        <Errored fallback={(error) => String(error())}>
            <FrameContext value={view}>
                <PanelMenuListing type={term}>Terms</PanelMenuListing>
            </FrameContext>
        </Errored>
    ));

    expect(container.textContent).toBe(
        "TypeError: the layouts of 'term' are in the sidebar, so nothing nests below",
    );
});
