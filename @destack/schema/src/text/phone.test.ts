import { expect, test } from "@destack/test";
import { fromJsonSchema, toJsonSchema } from "../json/schema.ts";
import { Phone } from "./phone.ts";

test("take phone numbers as people type them", () => {
    const numbers = [
        "+41 44 668 18 00",
        "(555) 010-0199",
        "030/12345",
        "12",
        "+",
        "call me",
        "+41 44 668 18 00 ext",
    ];

    // refuse words and a lone plus, also through its JSON Schema
    const described = fromJsonSchema(toJsonSchema(Phone));
    expect(
        numbers.map((number) => [
            number,
            Phone.safeParse(number).success,
            Phone.safeParse(number).success === described.safeParse(number).success,
        ]),
    ).toEqual([
        ["+41 44 668 18 00", true, true],
        ["(555) 010-0199", true, true],
        ["030/12345", true, true],
        ["12", true, true],
        ["+", false, true],
        ["call me", false, true],
        ["+41 44 668 18 00 ext", false, true],
    ]);
});
