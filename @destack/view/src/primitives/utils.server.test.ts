import { expect, test } from "@destack/test";
import { createHydratableSignal } from "./utils.ts";

test("render server signal values", () => {
    const [signal] = createHydratableSignal("server", () => "client");

    expect(signal()).toBe("server");
});
