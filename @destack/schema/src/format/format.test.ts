import { expect, test } from "@destack/test";
import * as z from "zod";
import type { JsonObject } from "../json/json.ts";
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

test("write, describe and select each number of a format's range", () => {
    // declare formats over drawn names and ranges
    const random = seeded(GENERATOR_SEED);
    const mismatched = Array.from({ length: GENERATED_FORMATS }, () => {
        // read each number of the range from its tag in a field, and select it from its token
        const domain = DOMAINS[Math.floor(random() * DOMAINS.length)] ?? "@destack/build";
        const name = NAMES[Math.floor(random() * NAMES.length)] ?? "manifest";
        const oldest = Math.floor(random() * 40);
        const current = oldest + Math.floor(random() * 4);
        const steps = Object.fromEntries(
            Array.from({ length: current - oldest }, (_, index) => [
                oldest + index,
                (value: JsonObject) => value,
            ]),
        );
        const format = new Format(domain, name, { current, oldest, first: oldest, steps });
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
            format.field().safeParse(format.token).success,
            refusal(() => format.select([`${stem}.${current + 1}`])).length === 0,
            refusal(() => format.select([format.tag])).length === 0,
        ];

        // list a format that reads or refuses otherwise
        const found = { read, refused, own: [format.tag, format.token] };
        const expected = {
            read: numbers.map((number) => [`${stem}/${number}`, `${stem}.${number}`]),
            refused: refused.map(() => false),
            own: [`${stem}/${current}`, `${stem}.${current}`],
        };

        return JSON.stringify(found) === JSON.stringify(expected) ? [] : [{ found, expected }];
    }).flat();
    expect(mismatched).toEqual([]);
});

test("upgrade a value step by step to the current number", () => {
    // declare a note format whose second number adds tags and whose third renames the text
    const steps = {
        1: (note: JsonObject) => ({ ...note, tags: [] }),
        2: ({ text, ...note }: JsonObject) => ({ ...note, body: text ?? null }),
    };
    const notes = new Format("@example/notes", "note", { current: 3, oldest: 1, first: 1, steps });

    // upgrade notes of each number, then one of another format and one out of the range
    expect([
        notes.upgrade({ format: "example.notes.note/1", text: "milk" }),
        notes.upgrade({ format: "example.notes.note/2", text: "eggs", tags: ["shop"] }),
        notes.upgrade({ format: "example.notes.note/3", body: "tea", tags: [] }),
        notes.upgrade({ format: "example.tasks.task/1", text: "call" }),
        notes.upgrade({ format: "example.notes.note/4", body: "jam" }),
    ]).toEqual([
        { format: "example.notes.note/3", body: "milk", tags: [] },
        { format: "example.notes.note/3", body: "eggs", tags: ["shop"] },
        { format: "example.notes.note/3", body: "tea", tags: [] },
        { format: "example.tasks.task/1", text: "call" },
        { format: "example.notes.note/4", body: "jam" },
    ]);

    // refuse a range without a step from each older number, and a step outside it
    expect([
        ...refusal(
            () =>
                new Format("@example/notes", "note", {
                    current: 3,
                    oldest: 1,
                    first: 1,
                    steps: { 1: steps[1] },
                }),
        ),
        ...refusal(
            () =>
                new Format("@example/notes", "note", {
                    current: 1,
                    oldest: 1,
                    first: 1,
                    steps: { 1: steps[1] },
                }),
        ),
    ]).toEqual([
        "format 'example.notes.note/2' is invalid: no step reads it as 'example.notes.note/3'",
        "format 'example.notes.note/1' is invalid: its step is outside the range '1' to '1'",
    ]);
});

test("write a value step by step down to the written number", () => {
    // declare a note format that reads its third number, renaming the text, while writing its second
    const steps = {
        1: (note: JsonObject) => ({ ...note, tags: [] }),
        2: ({ text, ...note }: JsonObject) => ({ ...note, body: text ?? null }),
    };
    const downs = { 3: ({ body, ...note }: JsonObject) => ({ ...note, text: body ?? null }) };
    const notes = new Format("@example/notes", "note", {
        current: 3,
        oldest: 1,
        first: 1,
        written: 2,
        steps,
        downs,
    });

    // write the second number, and read a written note back in the current shape
    const written = notes.write({ format: "example.notes.note/3", body: "milk", tags: [] });
    expect([notes.tag, notes.token, written, notes.upgrade(written)]).toEqual([
        "example.notes.note/2",
        "example.notes.note.3",
        { format: "example.notes.note/2", text: "milk", tags: [] },
        { format: "example.notes.note/3", body: "milk", tags: [] },
    ]);

    // refuse a written number outside the range, a missing step down, and a step down outside them
    const declare = (numbers: { readonly written: number; readonly downs: typeof downs | {} }) =>
        refusal(
            () =>
                new Format("@example/notes", "note", {
                    current: 3,
                    oldest: 1,
                    first: 1,
                    steps,
                    ...numbers,
                }),
        );
    expect([
        ...declare({ written: 0, downs }),
        ...declare({ written: 2, downs: {} }),
        ...declare({ written: 3, downs }),
    ]).toEqual([
        "format 'example.notes.note/0' is invalid: it writes outside the range '1' to '3'",
        "format 'example.notes.note/3' is invalid: no step writes it as 'example.notes.note/2'",
        "format 'example.notes.note/3' is invalid: its step down is outside the range 'example.notes.note/3' to 'example.notes.note/3'",
    ]);
});

test("read the number the release before writes, past the first", () => {
    // refuse reading the third number alone past the first, and accept the second, or a first third
    expect([...declared(3, 1), ...declared(2, 1), ...declared(3, 3)]).toEqual([
        "format 'example.notes.note/3' is invalid: it reads 'example.notes.note/3' and up, not 'example.notes.note/2', which the release before writes",
    ]);
});

test("refuse a value of another format, out of range, malformed or missing", () => {
    // read tags and tokens as a manifest format reading 8 to 10
    const format = new Format("@destack/package", "manifest", {
        current: 10,
        oldest: 8,
        first: 8,
        steps: { 8: (value: JsonObject) => value, 9: (value: JsonObject) => value },
    });
    const artifact = z.strictObject({ format: format.field() });
    const refused = (value: unknown) =>
        artifact.safeParse({ format: value }).error?.issues.map((issue) => issue.message);
    const tags = "this reads 'destack.package.manifest/8' to 'destack.package.manifest/10'";
    const tokens = "this reads 'destack.package.manifest.8' to 'destack.package.manifest.10'";

    // expect each refusal's whole text, and the field's path in an artifact
    expect({
        other: refused("destack.view.frame/2"),
        older: refused("destack.package.manifest/7"),
        newer: refused("destack.package.manifest/11"),
        malformed: refused("manifest 10"),
        padded: refused("destack.package.manifest/010"),
        token: refused("destack.package.manifest.10"),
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
        token: [`format 'destack.package.manifest.10' is invalid: ${tags}`],
        missing: [`format 'destack.package.manifest' is required: ${tags}`],
        selected: "destack.package.manifest.9",
        unselected: [
            `format 'destack.package.manifest.7, destack.package.manifest.11' is not supported: ${tokens}`,
        ],
        unoffered: [`format 'destack.package.manifest' is required: ${tokens}`],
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

/** List the refusal of a note format writing its third number, reading from a number. */
function declared(oldest: number, first: number): string[] {
    const numbers = Array.from({ length: 3 - oldest }, (_, index) => oldest + index);
    const steps = Object.fromEntries(numbers.map((number) => [number, (note: JsonObject) => note]));

    return refusal(
        () => new Format("@example/notes", "note", { current: 3, oldest, first, steps }),
    );
}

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
