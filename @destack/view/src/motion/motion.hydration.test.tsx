import { expect, test } from "@destack/test";
import { renderOnServer } from "../test/hydration.ts";

test("render reduced motion on the server", async () => {
    // render the fixture on a server render's environment, which refuses the display
    const rendered = await renderOnServer("src/motion/motion.fixture.tsx");

    expect(rendered).toEqual({ MotionState: "<p _hk=0001>moving</p>" });
});
