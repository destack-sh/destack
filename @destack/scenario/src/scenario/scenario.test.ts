import { schema } from "@destack/schema";
import { expect, test } from "vitest";
import {
    defineInteraction,
    defineScenario,
    Interaction,
    Scenario,
    type Entry,
    Reference,
    type Parametric,
} from "./scenario.ts";

/** A counter's step: counting once. */
const CountStep = schema.object({ mark: schema.object({}) });

/** The interaction of counters. */
const countInteraction = defineInteraction<
    schema.Infer<typeof CountStep>,
    { readonly count: "marks" },
    Record<string, never>
>({
    name: "count",
    step: CountStep,
    observation: schema.object({ count: schema.literal("marks") }),
    globals: schema.object({}),
});

/** Start a counter. */
function createCounter(): number {
    return 0;
}

/** Declare a counter scenario counting once, then through operations, with some parameters. */
function declare(
    operations: readonly Parametric<
        Entry<{ readonly mark: Record<string, never> }, { readonly count: "marks" }>
    >[],
    parameters: Readonly<Record<string, number>> = {},
) {
    return defineScenario({
        of: createCounter,
        interaction: countInteraction,
        name: "count",
        parameters,
        when: [{ mark: {} }, ...operations],
        then: [{ count: "marks", is: 1 }],
    });
}

/** Declare a counter scenario of some steps alone. */
function count(
    when: readonly Entry<{ readonly mark: Record<string, never> }, { readonly count: "marks" }>[],
) {
    return defineScenario({
        of: createCounter,
        interaction: countInteraction,
        name: "count",
        when,
    });
}

/** Read where a scenario of a declaration goes, padded where it says so. */
function placed(of: unknown, layout?: "padded"): string | undefined {
    return defineScenario({
        of,
        name: "count",
        ...(layout === undefined ? {} : { layout }),
    }).layout;
}

/** Read a declaration's refusal message. */
function refusal(declared: () => unknown): string {
    try {
        declared();
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }

    return "declared";
}

test("place a scenario where it says, else where the host chooses", () => {
    // place a counter, a page saying a layout of its own, and a padded counter
    const page = { layout: "fullscreen" } as const;

    expect([placed(createCounter), placed(page), placed(createCounter, "padded")]).toEqual([
        undefined,
        undefined,
        "padded",
    ]);
});

test("draw a declaration bare in its own package", () => {
    // make a counter declaration of this package, then its bare scenario
    const counter = { package: declare([]).package, name: "counter" };
    const bare = Scenario.bare(counter, "counter.bare", countInteraction);

    expect(bare).toEqual({
        kind: "scenario",
        package: counter.package,
        of: counter,
        name: "counter.bare",
        from: undefined,
        interaction: countInteraction,
        render: undefined,
        layout: undefined,
        globals: undefined,
        parameters: {},
        when: [],
        then: [],
    });
    expect(Scenario.isChecked(bare)).toBe(false);
});

test("tell checked scenarios from examples", () => {
    // check an end, an own step's checks, an own step's refusal, and nothing
    const counted = { mark: {} } as const;
    const scenarios = [
        declare([]),
        count([{ ...counted, then: [{ count: "marks", is: 1 }] }]),
        count([{ ...counted, refuses: "PERMISSION_DENIED" }]),
        count([counted]),
    ];

    expect(scenarios.map((scenario) => Scenario.isChecked(scenario))).toEqual([
        true,
        true,
        true,
        false,
    ]);
});

test("declare checked operations", () => {
    const counted = { mark: {} } as const;
    const checks = [
        { spans: { name: "counter.count", host: "member-*.device-*" }, count: 3 },
        { logs: { severity: "ERROR" }, count: 0 },
        { metric: { name: "db.client.operation.duration", host: "home" }, atMost: 2 },
    ];
    const declared = declare([
        { ...counted, operation: "counter.count", times: 3, then: checks },
        { ...counted, operation: "counter.countTwice", times: 1 },
    ]);

    expect(declared.when.slice(1)).toEqual([
        { ...counted, operation: "counter.count", times: 3, then: checks },
        { ...counted, operation: "counter.countTwice", times: 1 },
    ]);
});

test("refuse invalid operations", () => {
    const counted = { mark: {} } as const;

    expect([
        refusal(() => declare([{ ...counted, operation: "count", times: 1 }])),
        refusal(() => declare([{ ...counted, operation: "counter.count", times: 0 }])),
        refusal(() =>
            declare([
                { ...counted, operation: "counter.count", times: 1 },
                { ...counted, operation: "counter.count", times: 2 },
            ]),
        ),
    ]).toEqual([
        "scenario 'createCounter.count' is invalid: missing object and verb",
        "scenario 'createCounter.count' is invalid: 'counter.count' repeats zero times",
        "scenario 'createCounter.count' is invalid: names 'counter.count' twice",
    ]);
});

test("resolve parameter references", () => {
    // repeat by one parameter, expect spans by the product of two, and records by a sum with an integer
    const declared = declare(
        [
            {
                mark: {},
                operation: "counter.count",
                times: "{writes}",
                then: [
                    { spans: { name: "{n}" }, count: "{writes * devices + writes}" },
                    { logs: { severity: "ERROR" }, count: "{2 * writes + 1}" },
                ],
            },
        ],
        { writes: 10, devices: 3 },
    );

    expect([declared.parameters, Reference.resolve(declared.when[1], declared.parameters)]).toEqual(
        [
            { writes: 10, devices: 3 },
            {
                mark: {},
                operation: "counter.count",
                times: 10,
                then: [
                    { spans: { name: "{n}" }, count: 40 },
                    { logs: { severity: "ERROR" }, count: 21 },
                ],
            },
        ],
    );
});

test("refuse unknown parameters", () => {
    const counted = { mark: {} } as const;

    expect([
        refusal(() => declare([{ ...counted, operation: "counter.count", times: "{writes}" }])),
        refusal(() => declare([], Object.fromEntries([["n", 1]]))),
        refusal(() =>
            declare([{ mark: {}, operation: "counter.count", times: "{n * calls}" }], {
                calls: 2,
            }),
        ),
    ]).toEqual([
        "scenario 'createCounter.count' is invalid: unknown parameter 'writes'",
        "scenario 'createCounter.count' is invalid: declares a parameter 'n', the repetition each step takes",
        "scenario 'createCounter.count' is invalid: unknown parameter 'n'",
    ]);
});

test("number repetitions", () => {
    expect(
        Reference.repeat(
            { call: "issue.create", input: { title: "Issue {n}", rank: "{n}", tags: ["{n}"] } },
            3,
        ),
    ).toEqual({ call: "issue.create", input: { title: "Issue 3", rank: 3, tags: [3] } });
});

test("continue a scenario as a play outside the bench", () => {
    // seed three marks, then measure one, warmed up once, of ten bench repetitions
    const counted = { mark: {} } as const;
    const seeded = declare(
        [
            { ...counted, times: "{marks}" },
            { ...counted, operation: "counter.count", times: "{calls}", warmup: 1 },
        ],
        { marks: 3, calls: 10 },
    );
    const continued = defineScenario({
        of: createCounter,
        interaction: countInteraction,
        name: "continued",
        from: seeded,
    });

    // take the first mark, the three seeded, then the warm-up and one measured repetition
    expect(Scenario.start(continued)).toEqual(Array.from({ length: 6 }, () => counted));
});

test("bind references to outputs and people", () => {
    // bind two books and a claimed domain, then refer to them and to a person
    const outputs = new Map([
        ["book", [{ id: "book-1" }, { id: "book-2" }, { id: "book-3" }]],
        ["claimed", [{ id: "domain-1", challenge: { token: "abc" } }]],
    ]);
    const bound = Reference.bind(
        {
            latest: "$book",
            first: "$book.0",
            challenge: "$claimed.challenge.token",
            owner: "@alice",
            kept: ["$1.50", "plain"],
        },
        outputs,
        (person) => `user-${person}`,
    );

    expect([
        bound,
        refusal(() => Reference.bind("$missing", outputs, () => null)),
        refusal(() => Reference.bind("$claimed.secret", outputs, () => null)),
    ]).toEqual([
        {
            latest: "book-3",
            first: "book-1",
            challenge: "abc",
            owner: "user-alice",
            kept: ["$1.50", "plain"],
        },
        "'$missing' refers to no output bound as 'missing'",
        "'$claimed.secret' reads 'secret', which its output lacks",
    ]);
});

test("list the people a value refers to", () => {
    expect([
        Reference.people({ subject: "@ada", members: ["@bob", "plain", "$book"], at: "a@b" }),
        Reference.people("@ada"),
        Reference.people(3),
    ]).toEqual([["ada", "bob"], ["ada"], []]);
});

test("refuse interactions off the standard", () => {
    // declare one keyed by no approved verb, and union two taking the same verb or reading the same observation
    expect([
        refusal(() =>
            defineInteraction({
                name: "machine",
                step: schema.object({ signon: schema.object({}) }),
                observation: schema.object({ count: schema.literal("marks") }),
                globals: schema.object({}),
            }),
        ),
        refusal(() => Interaction.union("counts", [countInteraction, countInteraction])),
        refusal(() =>
            Interaction.union("counts", [
                countInteraction,
                defineInteraction({
                    name: "clicks",
                    step: schema.object({ click: schema.object({}) }),
                    observation: schema.object({ count: schema.literal("clicks") }),
                    globals: schema.object({}),
                }),
            ]),
        ),
    ]).toEqual([
        "interaction 'machine' is invalid: a step takes no single approved verb among 'signon'",
        "interaction 'counts' is invalid: more than one of its interactions takes 'mark'",
        "interaction 'counts' is invalid: more than one of its interactions reads 'count'",
    ]);
});
