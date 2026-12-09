import { expect, test } from "@destack/test";
import { Bunfig } from "./bunfig.ts";

test("route Destack scopes, keeping other settings", () => {
    // start from a bunfig with settings and a route of another registry
    const text = [
        'preload = ["./preload.ts"]',
        "",
        "[install.scopes]",
        '"@npm" = "https://npm.example/"',
        "",
    ].join("\n");
    const bunfig = new Bunfig(text);

    // route two scopes, then one, then none
    const two = bunfig.with(["@ben", "@ada", "@ben"]);
    const one = two.with(["@ben"]);
    const none = one.with([]);

    // expect the routes sorted below the header, the other lines kept
    expect({
        scopes: [bunfig.scopes, two.scopes, one.scopes, none.scopes],
        two: two.text,
        one: one.text,
        none: none.text,
        fresh: new Bunfig("").with(["@ada"]).text,
    }).toEqual({
        scopes: [[], ["@ada", "@ben"], ["@ben"], []],
        two: [
            'preload = ["./preload.ts"]',
            "",
            "[install.scopes]",
            '"@ada" = { url = "$DESTACK_REGISTRY" }',
            '"@ben" = { url = "$DESTACK_REGISTRY" }',
            '"@npm" = "https://npm.example/"',
            "",
        ].join("\n"),
        one: [
            'preload = ["./preload.ts"]',
            "",
            "[install.scopes]",
            '"@ben" = { url = "$DESTACK_REGISTRY" }',
            '"@npm" = "https://npm.example/"',
            "",
        ].join("\n"),
        none: text,
        fresh: '[install.scopes]\n"@ada" = { url = "$DESTACK_REGISTRY" }\n',
    });
});
