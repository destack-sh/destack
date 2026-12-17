import { defineInteraction, defineScenario, Scenario, SetStep } from "@destack/scenario";
import type { Simulation } from "@destack/environment/simulation";
import { schema } from "@destack/schema";
import { join } from "node:path";
import { expect, test } from "vitest";
import { testHost } from "../host/host.ts";
import {
    ARTIFACT_DIRECTORY,
    checkDeterminism,
    Driver,
    type DriverType,
    format,
    type Playthrough,
    STEP_LIMIT,
    testModule,
} from "./scenario.ts";
import { Recording } from "./recording.ts";

/** A tally's step: marking it once, or unmarking it once, which an empty tally refuses. */
const MarkStep = schema.union([
    schema.object({ mark: schema.object({}) }),
    schema.object({ unmark: schema.object({}) }),
]);

/** A tally's observation: its marks. */
const MarksObservation = schema.object({ count: schema.literal("marks") });

/** A tally's step. */
type Marking = schema.Infer<typeof MarkStep>;

/** A tally's observation. */
type Marks = schema.Infer<typeof MarksObservation>;

/** The interaction of tallies. */
const tallyInteraction = defineInteraction<Marking, Marks, Record<string, never>>({
    name: "tally",
    step: MarkStep,
    observation: MarksObservation,
    globals: schema.object({}),
    runtime: "any",
});

/** A tally of marks. */
interface Tally {
    /** The marks so far. */
    marks: number;
}

/** Start a tally. */
function createTally(properties: { readonly marks: number }): Tally {
    return { marks: properties.marks };
}

/** A tally starting at two marks. */
export const createTallyTwoMarks = defineScenario({
    of: createTally,
    name: "twoMarks",
    render: (properties) => createTally({ marks: 0, ...properties }),
    when: [{ set: { marks: 2 } }],
});

/** Mark a tally twice, then set it back. */
export const createTallyMarkTwice = defineScenario({
    of: createTally,
    interaction: tallyInteraction,
    name: "markTwice",
    from: createTallyTwoMarks,
    parameters: {},
    when: [
        { mark: {}, then: [{ count: "marks", is: "3" }] },
        { mark: {}, then: [{ count: "marks", is: "4" }] },
        { set: { marks: 0 }, then: [{ count: "marks", is: "0" }] },
    ],
});

/** Mark a tally twice, then measure marking it four times after one warm-up mark. */
export const markTally = defineScenario({
    of: createTally,
    interaction: tallyInteraction,
    name: "tally",
    from: createTallyTwoMarks,
    parameters: { marks: 4 },
    when: [
        { mark: {} },
        { mark: {} },
        {
            mark: {},
            operation: "tally.mark",
            times: "{marks}",
            warmup: 1,
            then: [
                { spans: { name: "tally.mark", host: "tally" }, count: "{marks}" },
                { logs: { severity: "ERROR" }, count: 0 },
                { metric: { name: "tally.marks" }, atMost: 1 },
            ],
        },
    ],
    then: [{ count: "marks", is: "9" }],
});

/** The host a tally's telemetry names. */
const TALLY_HOST = "tally";

/** The drivers of tallies. */
const TallyDriver: DriverType<Marking, Marks, Tally> = {
    interaction: tallyInteraction,
    configuration: {},
    from: "image",
    isRendering: false,
    isConcurrent: false,
    isBridged: false,
    files: {},
    async start(
        scenario: Scenario<unknown, Marking, Marks, unknown, Tally>,
        simulation: Simulation,
    ): Promise<Driver<Marking, Marks>> {
        // start the scenario's tally, recording a span and a counted mark per mark on its host
        const tally = scenario.render?.({}) ?? createTally({ marks: 0 });
        const host = simulation.telemetry.host(TALLY_HOST);
        const marks = host.meters.getMeter("tally").createCounter("tally.marks");

        const driver: Driver<Marking, Marks> = {
            simulation,
            act(step) {
                const set = SetStep.safeParse(step);
                if (set.success) {
                    tally.marks = Number(set.data.set["marks"]);
                    if (tally.marks < 0) {
                        host.loggers
                            .getLogger("tally")
                            .emit({ severityText: "ERROR", body: "negative marks" });
                    }
                }
                // remove a mark, refusing an empty tally
                else if ("unmark" in step) {
                    if (tally.marks === 0) {
                        throw Object.assign(new Error("the tally is empty"), {
                            reason: "TALLY_EMPTY",
                        });
                    }
                    tally.marks -= 1;
                } else {
                    host.tracers.getTracer("tally").startSpan("tally.mark").end();
                    marks.add(1);
                    tally.marks += 1;
                }
            },
            observe: () => String(tally.marks),
            fingerprint: () => tally.marks,
            [Symbol.asyncDispose]: async () => undefined,
        };

        // set the properties its start sets
        for (const step of Scenario.start(scenario)) {
            await driver.act(step);
        }

        return driver;
    },
};

test("refuse browser scenarios outside browser scenario files", () => {
    // declare a tally scenario whose interaction needs a browser, in this plain test file
    const browserInteraction = { ...tallyInteraction, runtime: "browser" as const };
    const scenario = defineScenario({
        of: createTally,
        interaction: browserInteraction,
        name: "laidOut",
        parameters: {},
        then: [{ count: "marks", is: "0" }],
    });
    const path = expect.getState().testPath ?? "";

    // a screenshot run plays a plain scenario file in a browser too, so only the file kind decides
    expect(() => testModule({ scenario }, [], path)).toThrow(
        new TypeError(
            "scenario 'createTally.laidOut' is invalid: its interaction runs in a browser alone, which only a .browser.scenario.tsx file does",
        ),
    );
});

test("check observations", async () => {
    // expect other marks after the second step and at the end
    const misread = {
        ...createTallyMarkTwice,
        when: [{ mark: {} }, { mark: {}, then: [{ count: "marks", is: "5" }] }],
        then: [{ count: "marks", is: "0" }],
    } as const;

    expect([
        (await playthrough(createTallyMarkTwice, "bench")).failures,
        (await playthrough(misread, "bench")).failures,
    ]).toEqual([
        [],
        [
            '{"mark":{}} observed {"count":"marks"} as "4", not "5"',
            'the end observed {"count":"marks"} as "4", not "0"',
        ],
    ]);
});

test("require the refusals steps expect", async () => {
    // unmark an empty tally expecting its refusal, and mark expecting one it never meets
    const empty = { ...createTallyMarkTwice, from: undefined, then: [] };
    const refused = { ...empty, when: [{ unmark: {}, refuses: "TALLY_EMPTY" }] } as const;
    const unrefused = {
        ...empty,
        when: [{ mark: {} }, { unmark: {}, refuses: "TALLY_EMPTY" }],
    } as const;

    expect([
        (await playthrough(refused, "bench")).failures,
        (await playthrough(unrefused, "bench")).failures,
    ]).toEqual([[], [`{"unmark":{}}: succeeded, not refused with 'TALLY_EMPTY'`]]);
});

test("measure in Go benchmark lines", async () => {
    // mark four times after two unmeasured marks and one warm-up mark
    const {
        measurements: measured,
        failures,
        fingerprints,
        errors,
    } = await playthrough(markTally, "bench");
    expect([failures, fingerprints, errors]).toEqual([[], [3, 4, 9], []]);

    // expect the metric growth of the measured repetitions only and no failed check, the host CPU left out as it varies
    expect(
        measured.map(({ operation, times, world, counters, failures: failed }) => ({
            operation,
            times,
            world,
            counters,
            failures: failed,
        })),
    ).toEqual([
        {
            operation: "tally.mark",
            times: 4,
            world: 0,
            counters: { "tally.marks": 4, "tally.marks@tally": 4 },
            failures: [],
        },
    ]);

    // expect configuration lines, then one line per operation with values per repetition, host times and the start left out as they vary
    const lines = format(markTally, measured, { pkg: "@destack/test", database: "sqlite" })
        .replaceAll(/ \S+ (sec|p50-sec|p95-sec|cpu-sec)\/op/gu, " N $1/op")
        .replace(/ \d+ start-unix-ms/u, " N start-unix-ms")
        .split("\n");
    expect(lines).toEqual([
        "pkg: @destack/test",
        "database: sqlite",
        "",
        "BenchmarkCreateTallyTally/marks=4/op=tally.mark 4 N sec/op N p50-sec/op N p95-sec/op N cpu-sec/op 0 world-sec/op N start-unix-ms 1 tally.marks/op 1 tally.marks@tally/op",
        "",
    ]);
});

test("name the first differing step", () => {
    // compare a play with itself and with one that marks once more after its second step
    const play = {
        failures: [],
        measurements: [],
        fingerprints: [3, 4, 8],
        errors: [],
        telemetry: [],
    };
    const diverging = { ...play, fingerprints: [3, 5, 9] };

    expect([
        checkDeterminism(markTally, play, play, "bench"),
        checkDeterminism(markTally, play, diverging, "bench"),
    ]).toEqual([undefined, 'step 1: {"mark":{}}']);
});

test("fail checks the telemetry breaks", async () => {
    // expect other counts of the marks' spans, records and growth, and bounds a mark breaks
    const overchecked = {
        ...markTally,
        when: [
            {
                mark: {},
                operation: "tally.mark",
                times: 2,
                then: [
                    { spans: { name: "tally.mark", host: "t*y" }, count: 3 },
                    { spans: { name: "tally.mark" }, atMost: 0.5 },
                    { logs: { severity: "ERROR" }, count: 1 },
                    { metric: { name: "tally.marks", host: "tally" }, atMost: 0.5 },
                    { metric: { name: "tally.unmarks" }, atMost: 1 },
                    { metric: { name: "tally.marks" }, count: 3 },
                ],
            },
        ],
    } as const;
    const { measurements: measured } = await playthrough(overchecked, "bench");

    expect(measured.flatMap(({ failures }) => failures)).toEqual([
        'tally.mark ended 2 spans {"name":"tally.mark","host":"t*y"}, not 3: tally.mark ×2',
        'tally.mark ended 1 spans {"name":"tally.mark"} each, more than 0.5',
        'tally.mark logged 0 records {"severity":"ERROR"}, not 1',
        'tally.mark grew {"name":"tally.marks","host":"tally"} by 1, more than 0.5: 1 tally',
        'tally.mark grew no {"name":"tally.unmarks"}: bound a cost that occurs',
        'tally.mark grew {"name":"tally.marks"} by 2, not 3',
    ]);
});

test("play operations once outside the bench", async () => {
    // mark once, without the metric check
    const unbounded = {
        ...markTally,
        when: [
            {
                mark: {},
                operation: "tally.mark",
                times: "{marks}",
                then: [{ metric: { name: "tally.marks" }, count: 99 }],
            },
        ],
        then: [],
    } as const;
    const { measurements, failures } = await playthrough(unbounded, "scenario");

    expect([failures, measurements.map(({ times, failures: failed }) => [times, failed])]).toEqual([
        [],
        [[1, []]],
    ]);
});

test("collect a play's undeclared error records", async () => {
    // set a tally below zero to log an error
    const negative = {
        ...createTallyMarkTwice,
        when: [{ set: { marks: -1 } }],
        then: [{ count: "marks", is: "-1" }],
    } as const;

    // expect the error as undeclared, then as declared by a check selecting it
    const declared = {
        ...negative,
        when: [
            {
                set: { marks: -1 },
                then: [{ logs: { severity: "ERROR", host: "tally" }, count: 1 }],
            },
        ],
    } as const;
    expect([
        (await playthrough(negative, "bench")).errors,
        (await playthrough(declared, "bench")).errors,
    ]).toEqual([["negative marks"], []]);
});

/** Describe one data point of a metric the world itself emitted. */
function point(name: string, attributes: Record<string, string>, value: number) {
    return { name, host: undefined, attributes, value };
}

test("halt a step past its limit", async () => {
    // hang on the second mark, halting with where it ran
    await using started = await Driver.start(createTallyMarkTwice, TallyDriver);
    let marks = 0;
    let isHalted = false;
    const driver: Driver<Marking, Marks> = {
        ...started,
        async act(step) {
            // count the marks, and hang on the second
            if ("mark" in step) {
                marks += 1;
            }
            if (marks === 2) {
                return await new Promise<void>(() => {});
            }

            return await started.act(step);
        },
        async halt() {
            isHalted = true;

            return "the tally ran: mark";
        },
        // hang on every flush once halted
        async flush() {
            if (isHalted) {
                await new Promise<void>(() => {});
            }
        },
    };
    const { failures } = await Driver.play(driver, createTallyMarkTwice, {
        tier: "scenario",
        files: {},
        limit: 50,
    });

    // fail the hung step with the halt's report, skipping the steps after it and the driver's flush
    expect(failures).toEqual(['{"mark":{}}: did not finish within 50 ms\nthe tally ran: mark']);
});

test("save what a hung step's page shows before halting it", async () => {
    // hang on the second mark, then refuse observations
    await using started = await Driver.start(createTallyMarkTwice, TallyDriver);
    let marks = 0;
    let isHalted = false;
    const driver: Driver<Marking, Marks> = {
        ...started,
        async act(step) {
            // count the marks, and hang on the second
            if ("mark" in step) {
                marks += 1;
            }
            if (marks === 2) {
                return await new Promise<void>(() => {});
            }

            return await started.act(step);
        },
        async halt() {
            isHalted = true;

            return "the tally ran: mark";
        },
        async observe(observation) {
            // refuse once halted
            if (isHalted) {
                throw new Error("the tally is unobservable");
            }

            return await started.observe(observation);
        },
    };
    const { failures } = await Driver.play(driver, createTallyMarkTwice, {
        tier: "scenario",
        files: { "marks.json": { count: "marks" } },
        limit: 50,
    });

    // save the files of the hung step while it is still observable
    const { workingDirectory } = testHost().process;
    const path = join(
        workingDirectory,
        ARTIFACT_DIRECTORY,
        "createTally.markTwice",
        "2.marks.json",
    );
    expect(failures).toEqual([
        '{"mark":{}}: did not finish within 50 ms\nthe tally ran: mark',
        `step 2 saved '${path}'`,
    ]);
});

test("save what the page shows once only a play's error records fail it", async () => {
    // log an undeclared error, and refuse observations
    await using started = await Driver.start(createTallyMarkTwice, TallyDriver);
    const negative = { ...createTallyMarkTwice, when: [{ set: { marks: -1 } }], then: [] } as const;
    const driver: Driver<Marking, Marks> = {
        ...started,
        async observe() {
            throw new Error("the tally is unobservable");
        },
    };
    const { failures, errors } = await Driver.play(driver, negative, {
        tier: "scenario",
        files: { "marks.json": { count: "marks" } },
        limit: STEP_LIMIT,
    });

    // save the files at the end
    expect({ failures, errors }).toEqual({
        failures: ["step 2 could not save 'marks.json': the tally is unobservable"],
        errors: ["negative marks"],
    });
});

test("count statements and wakes", () => {
    // record two selects of one table, a transaction, and a job woken twice by a table
    const select = { "db.operation.name": "SELECT", "db.collection.name": "note" };
    const recording = new Recording(
        [],
        [],
        [
            point("db.client.operation.duration", { ...select, "db.namespace": "main" }, 1),
            point("db.client.operation.duration", { ...select, "db.namespace": "replica" }, 1),
            point("db.client.operation.duration", { "db.operation.name": "TRANSACTION" }, 1),
            point(
                "destack.controller.wakes",
                { "destack.controller.name": "note.index", "db.collection.name": "note" },
                2,
            ),
        ],
    );

    expect({ queries: recording.queries(), wakes: recording.wakes() }).toEqual({
        queries: { "queries{SELECT:note}": 2, "queries{TRANSACTION}": 1 },
        wakes: { "wakes{note.index:note}": 2 },
    });
});

/** Play a tally scenario once through a new driver in a tier. */
async function playthrough(scenario: Scenario, tier: "scenario" | "bench"): Promise<Playthrough> {
    await using driver = await Driver.start(scenario, TallyDriver);

    return await Driver.play(driver, scenario, {
        tier,
        files: {},
        limit: STEP_LIMIT,
    });
}
