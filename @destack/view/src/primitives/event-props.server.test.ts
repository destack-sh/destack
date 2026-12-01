import { expect, test } from "@destack/test";
import { createEventProps } from "./event-props.ts";

test("record nothing on the server", () => {
    const [store, properties] = createEventProps("click", "mousemove");

    expect([typeof properties.onclick, store.click]).toEqual(["function", undefined]);
});
