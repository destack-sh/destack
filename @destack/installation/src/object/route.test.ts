import { expect, test } from "@destack/test";
import { Route } from "./route.ts";

test("match a path at its exact route, then at each prefix", () => {
    expect(Route.paths("/blog/hello")).toEqual([
        ["/blog/hello", "exact"],
        ["/blog/hello", "prefix"],
        ["/blog", "prefix"],
        ["/", "prefix"],
    ]);
});

test("match a page's code at the page's route", () => {
    // serve the code below a page at the page's routes, as the page links it below its mount
    expect({
        view: Route.paths("/welcome/.destack/chunk/a.js"),
        root: Route.paths("/.destack/asset/type.woff2"),
    }).toEqual({
        view: [
            ["/welcome", "exact"],
            ["/welcome", "prefix"],
            ["/", "prefix"],
        ],
        root: [
            ["/", "exact"],
            ["/", "prefix"],
        ],
    });
});
