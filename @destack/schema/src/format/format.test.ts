import { expect, test } from "@destack/test";
import * as z from "zod";
import { toJsonSchema } from "../json/schema.ts";
import { Format } from "./format.ts";

/** The seed of the generated formats. */
const GENERATOR_SEED = 20_261_208;

/** The generated formats, enough to draw every name shape with every range width. */
const GENERATED_FORMATS = 500;

/** The packages the generated formats draw from: plain, dashed and ending in a number. */
const DOMAINS = ["@destack/build", "@acme/full-text", "@a/b2"];

/** The names the generated formats draw from: plain, dashed and ending in a number. */
const NAMES = ["manifest", "frame", "full-text", "layer2", "a"];

test("write, offer and select each number of a format's range", () => {
    // declare formats over drawn names and ranges
    const random = seeded(GENERATOR_SEED);
    const mismatched = Array.from({ length: GENERATED_FORMATS }, () => {
        // read each number of the range from its tag in a field, and select it from its protocol
        const domain = DOMAINS[Math.floor(random() * DOMAINS.length)] ?? "@destack/build";
        const name = NAMES[Math.floor(random() * NAMES.length)] ?? "manifest";
        const oldest = Math.floor(random() * 40);
        const current = oldest + Math.floor(random() * 4);
        const format = new Format(domain, name, { current, oldest });
        const { stem } = format;
        const numbers = Array.from({ length: current - oldest + 1 }, (_, index) => oldest + index);
        const read = numbers.map((number) => [
            format.field().safeParse(`${stem}/${number}`).data,
            format.select([`${stem}.${oldest - 1}`, `${stem}.${number}`]),
        ]);

        // refuse the numbers beside the range, and each writing where the other belongs
        const refused = [
            format.field().safeParse(`${stem}/${current + 1}`).success,
            format.field().safeParse(`${stem}/${oldest - 1}`).success,
            format.field().safeParse(format.protocol).success,
            refusal(() => format.select([`${stem}.${current + 1}`])).length === 0,
            refusal(() => format.select([format.tag])).length === 0,
        ];

        // list a format that reads or refuses otherwise
        const found = {
            read,
            refused,
            own: [format.tag, format.protocol],
            offered: format.protocols,
        };
        const expected = {
            read: numbers.map((number) => [`${stem}/${number}`, `${stem}.${number}`]),
            refused: refused.map(() => false),
            own: [`${stem}/${current}`, `${stem}.${current}`],
            offered: numbers.toReversed().map((number) => `${stem}.${number}`),
        };

        return JSON.stringify(found) === JSON.stringify(expected) ? [] : [{ found, expected }];
    }).flat();
    expect(mismatched).toEqual([]);
});

test("compare a tag with the range", () => {
    // compare tags below, within and above a range, and of another format
    const format = new Format("@destack/build", "bundle", { current: 3, oldest: 2 });
    const compared = [
        "destack.build.bundle/1",
        "destack.build.bundle/2",
        "destack.build.bundle/3",
        "destack.build.bundle/4",
        "destack.build.manifest/3",
        "destack.build.bundle/x",
        3,
    ].map((tag) => format.compare(tag));

    // expect each place, and none for another format or a malformed tag
    expect(compared).toEqual([
        "older",
        "readable",
        "readable",
        "newer",
        undefined,
        undefined,
        undefined,
    ]);
});

test("refuse a value of another format, out of range, malformed or missing", () => {
    // read tags and protocols as a manifest format reading 8 to 10
    const format = new Format("@destack/package", "manifest", { current: 10, oldest: 8 });
    const artifact = z.strictObject({ format: format.field() });
    const refused = (value: unknown) =>
        artifact.safeParse({ format: value }).error?.issues.map((issue) => issue.message);
    const tags = "this reads 'destack.package.manifest/8' to 'destack.package.manifest/10'";
    const protocols = "this reads 'destack.package.manifest.8' to 'destack.package.manifest.10'";

    // expect each refusal's whole text, and the field's path in an artifact
    expect({
        other: refused("destack.view.frame/2"),
        older: refused("destack.package.manifest/7"),
        newer: refused("destack.package.manifest/11"),
        malformed: refused("manifest 10"),
        padded: refused("destack.package.manifest/010"),
        protocol: refused("destack.package.manifest.10"),
        missing: refused(undefined),
        selected: format.select([
            "destack.refusal",
            "destack.package.manifest.8",
            "destack.package.manifest.9",
        ]),
        unselected: refusal(() =>
            format.select([
                "destack.bearer.c2VjcmV0",
                "destack.package.manifest.7",
                "destack.package.manifest.11",
            ]),
        ),
        unoffered: refusal(() =>
            format.select(["destack.bearer.c2VjcmV0", "destack.view.frame.9"]),
        ),
        field: artifact.safeParse({ format: "destack.package.manifest/7" }).error?.issues,
        accepted: artifact.parse({ format: "destack.package.manifest/9" }),
        described: toJsonSchema(artifact),
    }).toEqual({
        other: [`format 'destack.view.frame/2' is invalid: ${tags}`],
        older: [`format 'destack.package.manifest/7' is not supported: ${tags}`],
        newer: [`format 'destack.package.manifest/11' is not supported: ${tags}`],
        malformed: [`format 'manifest 10' is invalid: ${tags}`],
        padded: [`format 'destack.package.manifest/010' is invalid: ${tags}`],
        protocol: [`format 'destack.package.manifest.10' is invalid: ${tags}`],
        missing: [`format 'destack.package.manifest' is required: ${tags}`],
        selected: "destack.package.manifest.9",
        unselected: [
            `format 'destack.package.manifest.7, destack.package.manifest.11' is not supported: ${protocols}`,
        ],
        unoffered: [`format 'destack.package.manifest' is required: ${protocols}`],
        field: [
            {
                code: "invalid_value",
                values: [
                    "destack.package.manifest/8",
                    "destack.package.manifest/9",
                    "destack.package.manifest/10",
                ],
                path: ["format"],
                message: `format 'destack.package.manifest/7' is not supported: ${tags}`,
            },
        ],
        accepted: { format: "destack.package.manifest/9" },
        described: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
            properties: {
                format: {
                    type: "string",
                    enum: [
                        "destack.package.manifest/8",
                        "destack.package.manifest/9",
                        "destack.package.manifest/10",
                    ],
                },
            },
            required: ["format"],
            additionalProperties: false,
        },
    });
});

/** List the message a reading refuses with, none for an accepted one. */
function refusal(accept: () => unknown): string[] {
    try {
        accept();

        return [];
    } catch (error) {
        return [error instanceof TypeError ? error.message : String(error)];
    }
}

/** Draw numbers below one from a seed, the same ones each run. */
function seeded(seed: number): () => number {
    let state = seed >>> 0;

    return () => {
        state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;

        return state / 2 ** 32;
    };
}
