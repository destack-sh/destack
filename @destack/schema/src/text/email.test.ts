import { expect, test } from "@destack/test";
import { fromJsonSchema, toJsonSchema } from "../json/schema.ts";
import { Email } from "./email.ts";

test("take only email addresses the HTML standard takes", () => {
    const addresses = [
        "mail@destack.test",
        "first.last+tag@sub.destack.test",
        "mail@localhost",
        "mail@",
        "@destack.test",
        "mail destack.test",
        "mail@-destack.test",
    ];

    // refuse a broken address, also through its JSON Schema
    const described = fromJsonSchema(toJsonSchema(Email));
    expect(
        addresses.map((address) => [
            address,
            Email.safeParse(address).success,
            Email.safeParse(address).success === described.safeParse(address).success,
        ]),
    ).toEqual([
        ["mail@destack.test", true, true],
        ["first.last+tag@sub.destack.test", true, true],
        ["mail@localhost", true, true],
        ["mail@", false, true],
        ["@destack.test", false, true],
        ["mail destack.test", false, true],
        ["mail@-destack.test", false, true],
    ]);
});
