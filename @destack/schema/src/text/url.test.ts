import { expect, test } from "@destack/test";
import { fromJsonSchema, toJsonSchema } from "../json/schema.ts";
import { Url } from "./url.ts";

test("take only web addresses over http or https", () => {
    const addresses = [
        "https://destack.app/pages",
        "http://localhost:4100",
        "javascript:alert(1)",
        "data:text/html,page",
        "mailto:mail@destack.test",
        "destack.app",
    ];

    // refuse a scheme that runs script or leaves the web, also through its JSON Schema
    const described = fromJsonSchema(toJsonSchema(Url));
    expect(
        addresses.map((address) => [
            address,
            Url.safeParse(address).success && described.safeParse(address).success,
            Url.safeParse(address).success === described.safeParse(address).success,
        ]),
    ).toEqual([
        ["https://destack.app/pages", true, true],
        ["http://localhost:4100", true, true],
        ["javascript:alert(1)", false, true],
        ["data:text/html,page", false, true],
        ["mailto:mail@destack.test", false, true],
        ["destack.app", false, true],
    ]);
});
