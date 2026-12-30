import { expect, test } from "@destack/test";
import { renderOnServer } from "../test/hydration.ts";

/** The server's HTML of the fixture, on an environment that refuses the display. */
const rendered = await renderOnServer("src/motion/motion.fixture.tsx");

test("render reduced motion on the server", () => {
    expect(rendered).toEqual({ MotionState: "<p _hk=0000001001>moving</p>" });
});
