import { expect, test } from "@destack/test";
import { BORN_SPACE, ids, TestSpace } from "./space.ts";

test("name fixture worlds apart by the options shaping them", () => {
    // name the born space's world with no options, the same ones again, and other ones
    const [plain, again, notRunner, hosting] = [
        {},
        {},
        { roles: ["host"] as const },
        { isServingHostnames: false },
    ].map((options) => TestSpace.fixture(options, BORN_SPACE).name);

    // share one name for equal options, and another for each option that shapes the world
    expect({
        isEqual: plain === again,
        distinct: new Set([plain, notRunner, hosting]).size,
    }).toEqual({ isEqual: true, distinct: 3 });
});

test("refuse a fixture world an option making another world", () => {
    // name a fixture world for another account
    expect(() => TestSpace.fixture({ account: ids.account }, BORN_SPACE)).toThrow(
        new TypeError("fixture world is invalid: option 'account' makes another world"),
    );
});
