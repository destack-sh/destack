import { type JsonObject, type JsonValue, present, schema } from "@destack/schema";
import { DeclarationName, graph, ModuleMetadata } from "@destack/package";
import type { Declaration } from "@destack/package/declare";
import { ScenarioError } from "../error/error.ts";

/** The property values a scenario sets: a function's, its declaration's schema's, else JSON. */
export type PropertiesOf<Of> = Of extends (properties: infer Properties) => unknown
    ? Partial<Properties>
    : Of extends { readonly properties: infer Shape extends schema.Schema }
      ? Partial<schema.Output<Shape>>
      : JsonObject;

/** Where a host puts a scenario's declaration on its stage, after Storybook's layouts. */
export const ScenarioLayout = schema.enum(["centered", "padded", "fullscreen"]);
/** Where a host puts a scenario's declaration on its stage. */
export type ScenarioLayout = schema.Infer<typeof ScenarioLayout>;

/** What a scenario's steps and observations speak, and the globals it plays with. */
export interface Interaction<Step = unknown, Observation = unknown, Globals = unknown> {
    /** The name a runner picks the driver by, such as `ui`. */
    readonly name: string;
    /** The schema of a step, a JSON object keyed by its one verb. */
    readonly step: schema.Schema<Step>;
    /** The schema of an observation, a JSON object keyed by what it reads. */
    readonly observation: schema.Schema<Observation>;
    /** The schema of the globals a scenario plays with, such as a theme and locale. */
    readonly globals: schema.Schema<Globals>;
}

/** The step an interaction takes. */
type StepOf<Of> = Of extends Interaction<infer Step> ? Step : never;

/** The observation an interaction reads. */
type ObservationOf<Of> = Of extends Interaction<unknown, infer Observation> ? Observation : never;

/** Every globals type of some interactions at once. */
type GlobalsOf<Of> = (
    Of extends Interaction<unknown, unknown, infer Globals> ? (globals: Globals) => void : never
) extends (globals: infer Globals) => void
    ? Globals
    : never;

/** Declare an interaction: each step keyed by exactly one approved verb. */
export function defineInteraction<Step, Observation, Globals>(
    interaction: Interaction<Step, Observation, Globals>,
): Interaction<Step, Observation, Globals> {
    // require each step to take exactly one approved verb
    const steps = optionsOf(interaction.step);
    const offending = steps.find(
        (step) => keysOf(step).filter((key) => VERBS.has(key)).length !== 1,
    );
    if (steps.length === 0 || offending !== undefined) {
        const keys = offending === undefined ? [] : keysOf(offending);
        throw ScenarioError.of(
            "DEFINITION_INVALID",
            `interaction '${interaction.name}' is invalid: a step takes no single approved verb among '${keys.join(", ")}'`,
        );
    }

    return Object.freeze({ ...interaction });
}

/** The verbs of interactions. */
export const Interaction = {
    /** Compose interactions: any of their steps and observations, all of their globals. */
    union<const Interactions extends readonly [Interaction, Interaction, ...Interaction[]]>(
        name: string,
        interactions: Interactions,
    ): Interaction<
        StepOf<Interactions[number]>,
        ObservationOf<Interactions[number]>,
        GlobalsOf<Interactions[number]>
    > {
        // refuse two interactions taking the same verb, or reading the same observation
        const verbs = interactions.flatMap((each) => Interaction.verbs(each));
        const repeated = verbs.find((verb, index) => verbs.indexOf(verb) !== index);
        const observations = interactions.flatMap((each) => [
            ...new Set(Interaction.observations(each)),
        ]);
        const reread = observations.find((key, index) => observations.indexOf(key) !== index);
        if (repeated !== undefined) {
            throw ScenarioError.of(
                "DEFINITION_INVALID",
                `interaction '${name}' is invalid: more than one of its interactions takes '${repeated}'`,
            );
        } else if (reread !== undefined) {
            throw ScenarioError.of(
                "DEFINITION_INVALID",
                `interaction '${name}' is invalid: more than one of its interactions reads '${reread}'`,
            );
        }

        // take any step and observation of one, and globals every one accepts
        const [first, second, ...rest] = interactions;
        const step = schema.union([first.step, second.step, ...rest.map((each) => each.step)]);
        const observation = schema.union([
            first.observation,
            second.observation,
            ...rest.map((each) => each.observation),
        ]);
        const globals = rest.reduce(
            (all, each) => schema.intersection(all, each.globals),
            schema.intersection(first.globals, second.globals),
        );

        // declare the composed interaction, checking its verbs
        const composed = defineInteraction({ name, step, observation, globals });

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a union takes any of its interactions' steps and observations
        return composed as Interaction<
            StepOf<Interactions[number]>,
            ObservationOf<Interactions[number]>,
            GlobalsOf<Interactions[number]>
        >;
    },

    /** List the observations an interaction reads, each by its first key. */
    observations(interaction: Interaction): string[] {
        return optionsOf(interaction.observation).flatMap((observation) =>
            keysOf(observation).slice(0, 1),
        );
    },

    /** List the verbs an interaction's steps take. */
    verbs(interaction: Interaction): string[] {
        return optionsOf(interaction.step).flatMap((step) =>
            keysOf(step).filter((key) => VERBS.has(key)),
        );
    },
};

/** The step every scenario shares: set its declaration's properties, as a control would. */
export const SetStep = schema.object({
    /** Set the declaration's properties to new values, by property. */
    set: schema.jsonObject(),
});
/** The step every scenario shares: set its declaration's properties. */
export type SetStep = schema.Infer<typeof SetStep>;

/** The name of an operation: an object's verb such as `issue.create`, or a world's. */
const OperationName = schema.string().regex(/^[a-z][a-z0-9-]*\.[a-z][a-zA-Z0-9]*$/u);

/** The signals a check selects by their name, the host emitting them and their attributes. */
export const Selector = schema.object({
    /** The span's, record's or metric's name, such as `destack.replica.apply`, any when absent. */
    name: schema.string().min(1).exactOptional(),
    /** The host by its name, `*` matching any run of characters, such as `member*.device*`. */
    host: schema.string().min(1).exactOptional(),
    /** The attribute values a signal must have, such as `db.namespace`. */
    attributes: schema
        .record(schema.string(), schema.union([schema.string(), schema.number(), schema.boolean()]))
        .exactOptional(),
});
/** The signals a check selects. */
export type Selector = schema.Infer<typeof Selector>;

/** The check of an operation's telemetry, before its verb. */
const telemetryCheck = schema.union([
    schema.object({
        /** The spans that ended. */
        spans: Selector,
        /** How many ended in all the repetitions. */
        count: schema.number().int().nonnegative(),
    }),
    schema.object({
        /** The spans that ended, as a cost such as the pages a device applies. */
        spans: Selector,
        /** The most that may end per repetition, as measured. */
        atMost: schema.number().nonnegative(),
    }),
    schema.object({
        /** The log records emitted, by severity text such as `ERROR`. */
        logs: Selector.extend({
            severity: schema.string().min(1).exactOptional(),
        }),
        /** How many were emitted in all the repetitions. */
        count: schema.number().int().nonnegative(),
    }),
    schema.object({
        /** The metric: a histogram's records, or a counter's sum. */
        metric: Selector,
        /** How much it grew in all the repetitions. */
        count: schema.number().int().nonnegative(),
    }),
    schema.object({
        /** The metric, as a cost such as the statements a call runs. */
        metric: Selector,
        /** The most it may grow per repetition, as measured. */
        atMost: schema.number().nonnegative(),
    }),
]);
/** A check of the telemetry an operation's repetitions emit, after OpenTelemetry's signals. */
export const TelemetryCheck = Object.assign(telemetryCheck, {
    /** Report whether a check is one of telemetry, instead of an observation. */
    is(check: object): check is TelemetryCheck {
        return "spans" in check || "logs" in check || "metric" in check;
    },
});
/** A check of the telemetry an operation's repetitions emit. */
export type TelemetryCheck = schema.Infer<typeof telemetryCheck>;

/** A check of what a step does: its telemetry, or what an observation beside its limit reads. */
export const Check = schema.union([
    TelemetryCheck,
    schema.looseObject({
        /** The value the observation beside it must read, once the step is taken. */
        is: schema.json(),
        /** Absent beside an exact value. */
        atMost: schema.never().exactOptional(),
    }),
    schema.looseObject({
        /** The most the observation beside it may read, once the step is taken. */
        atMost: schema.number().nonnegative(),
        /** Absent beside a limit. */
        is: schema.never().exactOptional(),
    }),
]);
/** A check of what a step does: the telemetry it emits, or an observation it reads. */
export type Check<Observation = { readonly [key: string]: unknown }> =
    | TelemetryCheck
    | (Observation & {
          /** The value the observation must read. */
          readonly is: JsonValue;
          /** Absent beside an exact value. */
          readonly atMost?: never;
      })
    | (Observation & {
          /** The most the observation may read. */
          readonly atMost: number;
          /** Absent beside a limit. */
          readonly is?: never;
      });

/** How a step is taken beside its verb: repeated, measured under a name, refused, and checked. */
export interface Operation<Observation = { readonly [key: string]: unknown }> {
    /** The name, an object and its verb such as `space.create`, unmeasured when absent. */
    readonly operation?: string;
    /** How often the step repeats, once when absent. */
    readonly times?: number;
    /** How often the step repeats before it is measured, warming caches up, none when absent. */
    readonly warmup?: number;
    /** The reason of the refusal it expects, such as `PERMISSION_DENIED`, none when it succeeds. */
    readonly refuses?: string;
    /** The checks of what its repetitions do, none when absent. */
    readonly then?: readonly Check<Observation>[];
}

/** A step as a scenario lists it: its verb and arguments, beside how it is taken. */
export type Entry<Step = unknown, Observation = { readonly [key: string]: unknown }> = Step &
    Operation<Observation> & { readonly [verb: string]: unknown };

/** A whole-string reference to parameters or summed products of them, such as `{a * b + c}`. */
export type Reference = `{${string}}`;

/** A value whose numbers may be references to the scenario's parameters. */
export type Parametric<Value> = Value extends number
    ? number | Reference
    : Value extends readonly (infer Item)[]
      ? readonly Parametric<Item>[]
      : Value extends object
        ? { readonly [Key in keyof Value]: Parametric<Value[Key]> }
        : Value;

/** A whole-string reference: parameter names and integers joined by `*`, products joined by `+`. */
const REFERENCE = /^\{((?:[a-z][a-zA-Z0-9]*|\d+)(?: [*+] (?:[a-z][a-zA-Z0-9]*|\d+))*)\}$/u;

/** An integer within a reference, such as the roles a home starts with. */
const INTEGER = /^\d+$/u;

/** The number of a step's repetition, which the runner fills in and no parameter may be named. */
const REPETITION = "n";

/** A step's repetition within a string, such as `Issue {n}`. */
const REPETITION_TEXT = /\{n\}/gu;

/** A reference to a bound output: `$name` the latest's id, `$name.2` the third's, or a field. */
const OUTPUT_REFERENCE = /^\$([a-z][a-zA-Z0-9]*)(?:\.(\d+))?((?:\.[a-zA-Z][a-zA-Z0-9]*)*)$/u;

/** A reference to a person's principal by name, such as `@alice`. */
const PERSON_REFERENCE = /^@([a-z][a-zA-Z0-9]*)$/u;

/** The fields beside a step's verb saying how it is taken. */
const OPERATION_KEYS: ReadonlySet<string> = new Set([
    "operation",
    "times",
    "warmup",
    "refuses",
    "then",
]);

/** The verbs steps take, one per step, after PowerShell's approved verbs: grown on purpose. */
export const VERBS: ReadonlySet<string> = new Set([
    // common: every world's
    "set",
    "call",
    "query",
    "read",
    "write",
    "create",
    "update",
    "delete",
    "move",
    "rename",
    "open",
    "run",
    // data: change, version and compare
    "insert",
    "convert",
    "mark",
    "unmark",
    "seed",
    "store",
    "fetch",
    "transact",
    "snapshot",
    "restore",
    "compare",
    "merge",
    "parse",
    "replicate",
    "follow",
    "subscribe",
    "comment",
    "file",
    "rank",
    // input: a person's hands, after WebDriver BiDi
    "focus",
    "click",
    "pointerMove",
    "pointerDown",
    "pointerUp",
    "wheel",
    "press",
    "keyDown",
    "keyUp",
    "type",
    "compose",
    "fill",
    "paste",
    "dragOver",
    "drop",
    "goBack",
    // lifecycle: machines, apps and people
    "launch",
    "quit",
    "restart",
    "install",
    "publish",
    "signIn",
    "signOut",
    "join",
    "invite",
    "accept",
    "connect",
    "broadcast",
    // repositories, after git
    "commit",
    "push",
    "pull",
    "clone",
    // faults: clocks, networks and nodes
    "wait",
    "jump",
    "bump",
    "partition",
    "heal",
    "isolate",
    "rejoin",
    "degrade",
    "crash",
]);

/** The verbs of the references within a scenario's steps and checks. */
export const Reference = {
    /** List the parameter names a value's references name, beside the repetition. */
    names(value: unknown): string[] {
        // read a whole-string reference's names
        if (typeof value === "string") {
            const terms = REFERENCE.exec(value)?.[1]?.split(/ [*+] /u) ?? [];
            const names = terms.filter((term) => !INTEGER.test(term));

            return terms.length === 1 && terms[0] === REPETITION ? [] : names;
        }
        // read each item and field
        else if (typeof value === "object" && value !== null) {
            return Object.values(value).flatMap((each) => Reference.names(each));
        }
        // read nothing else
        else {
            return [];
        }
    },

    /** List the people a value refers to, such as `ada` for `@ada`. */
    people(value: unknown): string[] {
        // read a string's person
        if (typeof value === "string") {
            const person = PERSON_REFERENCE.exec(value)?.[1];

            return person === undefined ? [] : [person];
        }
        // read each item and field
        else if (typeof value === "object" && value !== null) {
            return Object.values(value).flatMap((each) => Reference.people(each));
        }
        // read nothing else
        else {
            return [];
        }
    },

    /** Number a step's repetition: `{n}` alone becomes the number, and within a string its text. */
    repeat(value: unknown, repetition: number): unknown {
        // replace the repetition number in a string
        if (typeof value === "string") {
            return value === `{${REPETITION}}`
                ? repetition
                : value.replaceAll(REPETITION_TEXT, String(repetition));
        }
        // number each item and field
        else if (Array.isArray(value)) {
            return value.map((each) => Reference.repeat(each, repetition));
        } else if (typeof value === "object" && value !== null) {
            return Object.fromEntries(
                Object.entries(value).map(([key, each]) => [
                    key,
                    Reference.repeat(each, repetition),
                ]),
            );
        }
        // keep any other value
        else {
            return value;
        }
    },

    /** Resolve a value's references to bound outputs and to people's principals. */
    bind(
        value: unknown,
        outputs: ReadonlyMap<string, readonly JsonValue[]>,
        principal: (person: string) => JsonValue,
    ): unknown {
        // replace a bound output's id or field, the latest or the numbered one
        if (typeof value === "string") {
            const output = OUTPUT_REFERENCE.exec(value);
            const person = PERSON_REFERENCE.exec(value)?.[1];
            if (output !== null) {
                const [, name = "", index, path = ""] = output;
                const bound = outputs.get(name) ?? [];
                const found = index === undefined ? bound.at(-1) : bound[Number(index)];
                if (found === undefined) {
                    throw new TypeError(`'${value}' refers to no output bound as '${name}'`);
                }

                return path === "" ? idOf(found, value) : fieldOf(found, path.slice(1), value);
            }
            // replace a person by their principal
            else if (person !== undefined) {
                return principal(person);
            }
            // keep any other string
            else {
                return value;
            }
        }
        // bind each item and field
        else if (Array.isArray(value)) {
            return value.map((each) => Reference.bind(each, outputs, principal));
        } else if (typeof value === "object" && value !== null) {
            return Object.fromEntries(
                Object.entries(value).map(([key, each]) => [
                    key,
                    Reference.bind(each, outputs, principal),
                ]),
            );
        }
        // keep any other value
        else {
            return value;
        }
    },

    /** Resolve a value's references to the sums of products of the parameters they name. */
    resolve(value: unknown, parameters: Readonly<Record<string, number>>): unknown {
        // replace a reference naming parameters, leaving the repetition to the runner
        if (typeof value === "string") {
            const sum = REFERENCE.exec(value)?.[1];
            if (sum === undefined || Reference.names(value).length === 0) {
                return value;
            }
            const products = sum
                .split(" + ")
                .map((product) =>
                    product
                        .split(" * ")
                        .reduce(
                            (total, each) =>
                                total *
                                (INTEGER.test(each)
                                    ? Number(each)
                                    : present(parameters[each], `a parameter ${each}`)),
                            1,
                        ),
                );

            return products.reduce((total, each) => total + each, 0);
        }
        // resolve each item and field
        else if (Array.isArray(value)) {
            return value.map((each) => Reference.resolve(each, parameters));
        } else if (typeof value === "object" && value !== null) {
            return Object.fromEntries(
                Object.entries(value).map(([key, each]) => [
                    key,
                    Reference.resolve(each, parameters),
                ]),
            );
        }
        // keep any other value
        else {
            return value;
        }
    },
};

/** The verbs of how steps are taken. */
export const Operation = {
    /** Report whether a step is repeated, measured or checked, rather than taken once. */
    is(entry: unknown): entry is Operation {
        return (
            typeof entry === "object" &&
            entry !== null &&
            ["operation", "times", "warmup", "then"].some((key) => key in entry)
        );
    },

    /** Read how a step is taken, none of it for a plain step. */
    of(entry: unknown): Operation {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the fields beside a step's verb are how it is taken
        return typeof entry === "object" && entry !== null ? entry : {};
    },

    /** Read the step a driver takes: the verb and its arguments, without how it is taken. */
    step<Step>(entry: Entry<Step> | Step): Step {
        if (typeof entry !== "object" || entry === null) {
            return entry;
        }
        // keep the verb and its arguments
        const step = Object.fromEntries(
            Object.entries(entry).filter(([key]) => !OPERATION_KEYS.has(key)),
        );

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a step without the fields of how it is taken
        return step as Step;
    },
};

/** A scenario as its module defines it: its declaration, where it starts, its steps and checks. */
export interface ScenarioDefinition<
    Of = unknown,
    Step = unknown,
    Observation = unknown,
    Globals = unknown,
    Instance = unknown,
> {
    /** The declaration it plays, such as a component, a view, an object type or a machine. */
    readonly of: Of;
    /** The title in camelCase, such as the state `disabled` or the behaviour `closeOnEscape`. */
    readonly name: string;
    /** The scenario whose steps it continues, taking its interaction, render, layout, globals. */
    readonly from?: Scenario;
    /** The interaction its steps and observations speak, absent for one only setting properties. */
    readonly interaction?: Interaction<Step, Observation, Globals>;
    /** Render the declaration with its properties, absent where a host renders it. */
    readonly render?: (properties: PropertiesOf<Of>) => Instance;
    /** Where a host puts the declaration, the host's choice when absent. */
    readonly layout?: ScenarioLayout;
    /** The globals it plays with, the host's own when absent. */
    readonly globals?: Globals;
    /** The named numbers its steps and observations refer to, none when absent. */
    readonly parameters?: Readonly<Record<string, number>>;
    /** The steps, taken in order, some measured; none for a point to look at. */
    readonly when?: readonly Parametric<Entry<SetStep | Step, Observation>>[];
    /** The checks after the last step: its observations and the whole play's telemetry. */
    readonly then?: readonly Parametric<Check<Observation>>[];
}

/** A point or trajectory of a declaration: its steps from where it starts, and checks. */
export interface Scenario<
    Of = unknown,
    Step = unknown,
    Observation = unknown,
    Globals = unknown,
    Instance = unknown,
> extends Declaration {
    /** The kind of declaration. */
    readonly kind: "scenario";
    /** The declaration it plays. */
    readonly of: Of;
    /** The scenario whose steps it continues, absent for one starting from nothing. */
    readonly from: Scenario | undefined;
    /** The interaction its steps and observations speak, absent for one only setting properties. */
    readonly interaction: Interaction<Step, Observation, Globals> | undefined;
    /** Render the declaration with properties, its own or its start's render. */
    readonly render: ((properties: PropertiesOf<Of>) => Instance) | undefined;
    /** Where a host puts the declaration, its own or its start's, the host's choice when absent. */
    readonly layout: ScenarioLayout | undefined;
    /** The globals it plays with, its own or its start's, the host's when absent. */
    readonly globals: Globals | undefined;
    /** The named numbers its steps and observations refer to. */
    readonly parameters: Readonly<Record<string, number>>;
    /** Its own steps, after the steps of the scenario it continues. */
    readonly when: readonly Parametric<Entry<SetStep | Step, Observation>>[];
    /** The checks after the last step. */
    readonly then: readonly Parametric<Check<Observation>>[];
}

/** The verbs of scenarios. */
export const Scenario = {
    /** Make a declaration's scenario without steps or checks. */
    bare<Of extends Declaration, Step, Observation, Globals>(
        of: Of,
        name: string,
        interaction: Interaction<Step, Observation, Globals>,
    ): Scenario<Of, Step, Observation, Globals> {
        // validate the name
        requireQualified("scenario", name);

        return Object.freeze({
            kind: "scenario",
            package: of.package,
            of,
            name,
            from: undefined,
            interaction,
            render: undefined,
            layout: undefined,
            globals: undefined,
            parameters: {},
            when: [],
            then: [],
        });
    },

    /** Report whether a scenario checks anything: its end, or an own step's checks or refusal. */
    isChecked(scenario: Scenario): boolean {
        return (
            scenario.then.length > 0 ||
            scenario.when.some(
                (entry) => (entry.then ?? []).length > 0 || entry.refuses !== undefined,
            )
        );
    },

    /** Report whether a scenario is a point: its own steps only set properties or call methods. */
    isPoint(scenario: Scenario): boolean {
        return scenario.when.every((entry) => {
            const step = Operation.step(entry);

            return typeof step === "object" && step !== null && ("set" in step || "call" in step);
        });
    },

    /** Read the properties a scenario's set steps leave its declaration with, its start's first. */
    properties<Of>(scenario: Scenario<Of>): PropertiesOf<Of> {
        const steps = [
            ...Scenario.start(scenario),
            ...scenario.when.map((entry) => Operation.step(entry)),
        ];

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- set steps give the declaration's properties as JSON, which defineScenario checked
        return propertiesOf(steps) as PropertiesOf<Of>;
    },

    /** Read the parameters outside the bench: those operations repeat by set to one. */
    once(scenario: Scenario): Readonly<Record<string, number>> {
        // find the parameters that named operations repeat by, except their warm-ups
        const measured = scenario.when
            .filter((step) => Operation.is(step))
            .filter((step) => step.operation !== undefined);
        const warmed = new Set(measured.flatMap((step) => Reference.names(step.warmup)));
        const repeated = new Set(
            measured
                .flatMap((step) => Reference.names(step.times))
                .filter((name) => !warmed.has(name)),
        );

        // set them to one (Go's -benchtime=1x)
        return Object.fromEntries(
            Object.entries(scenario.parameters).map(([name, value]) => [
                name,
                repeated.has(name) ? 1 : value,
            ]),
        );
    },

    /** List a scenario's steps from nothing, repeated and numbered as a play outside the bench. */
    steps(scenario: Scenario): readonly unknown[] {
        // resolve its own steps, after those of the scenario it continues
        const parameters = Scenario.once(scenario);
        const own = scenario.when.flatMap((entry) => {
            // take each warm-up and repetition, numbered as a play numbers them
            const resolved = Reference.resolve(entry, parameters);
            const { times = 1, warmup = 0 } = Operation.of(resolved);
            const step = Operation.step(resolved);

            return Array.from({ length: warmup + times }, (_, repetition) =>
                Reference.repeat(step, repetition),
            );
        });

        return [...Scenario.start(scenario), ...own];
    },

    /** List the steps of the scenarios a scenario continues, as a play outside the bench. */
    start<Step>(scenario: Scenario<unknown, Step>): readonly (SetStep | Step)[] {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a continued scenario speaks the same interaction
        return (scenario.from === undefined ? [] : Scenario.steps(scenario.from)) as readonly (
            | SetStep
            | Step
        )[];
    },
};

/** Declare a scenario: a declaration, where it starts, steps on it and checks, after Gherkin. */
export function defineScenario<Of, Step, Observation, Globals, Instance>(
    definition: ScenarioDefinition<Of, Step, Observation, Globals, Instance>,
    module?: ModuleMetadata,
): Scenario<Of, Step, Observation, Globals, Instance> {
    // stamp the package supplied by the module transform and validate the name
    const owner = ModuleMetadata.require(module, "defineScenario").package;
    const { of, name, from } = definition;
    const parameters = definition.parameters ?? {};
    const given = definition.when ?? [];
    requireQualified("scenario", name);

    // resolve the references to the parameters in the steps and observations
    if (REPETITION in parameters) {
        throw ScenarioError.of(
            "DEFINITION_INVALID",
            `scenario '${name}' is invalid: declares a parameter '${REPETITION}', the repetition each step takes`,
        );
    }
    const unknown = Reference.names([given, definition.then]).find((each) => !(each in parameters));
    if (unknown !== undefined) {
        throw ScenarioError.of(
            "DEFINITION_INVALID",
            `scenario '${name}' is invalid: unknown parameter '${unknown}'`,
        );
    }
    const when = given.map((step) => Reference.resolve(step, parameters));
    const then = (definition.then ?? []).map((check) => Reference.resolve(check, parameters));

    // take the interaction, render, layout and globals it declares, else its start's
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a continued scenario plays the same declaration through the same interaction
    const started = from as Scenario<Of, Step, Observation, Globals, Instance> | undefined;
    const interaction = definition.interaction ?? started?.interaction;
    const render = definition.render ?? started?.render;
    const globals = definition.globals ?? started?.globals;

    // require steps and observations of the interaction, checks reading its observations, and globals it accepts
    requireSteps(name, when, interaction);
    requireChecks(name, then, interaction);
    if (globals !== undefined) {
        present(interaction, `the interaction of scenario '${name}'`).globals.parse(globals);
    }

    return Object.freeze({
        kind: "scenario",
        package: owner,
        of,
        name,
        from,
        interaction,
        render,
        layout: definition.layout ?? started?.layout,
        globals,
        parameters,
        when: given,
        then: definition.then ?? [],
    });
}

/** Require each step to be the shared set step or one of the interaction's own, taken validly. */
function requireSteps(
    name: string,
    when: readonly unknown[],
    interaction: Interaction | undefined,
): void {
    // parse each step as its first repetition takes it
    for (const entry of when) {
        const step = Reference.repeat(Operation.step(entry), 0);
        (isSetStep(step)
            ? SetStep
            : present(interaction, `the interaction of scenario '${name}'`).step
        ).parse(step);
        requireChecks(name, Operation.of(entry).then ?? [], interaction);
    }

    // require each operation to have a distinct object and verb, and repeat at least once
    const operations = when.filter((entry) => Operation.is(entry));
    for (const entry of operations) {
        const label = entry.operation ?? "a checked step";
        if (entry.operation !== undefined && !OperationName.safeParse(entry.operation).success) {
            throw ScenarioError.of(
                "DEFINITION_INVALID",
                `scenario '${name}' is invalid: missing object and verb`,
            );
        } else if (
            entry.times !== undefined &&
            (!Number.isInteger(entry.times) || entry.times < 1)
        ) {
            throw ScenarioError.of(
                "DEFINITION_INVALID",
                `scenario '${name}' is invalid: '${label}' repeats zero times`,
            );
        } else if (
            entry.warmup !== undefined &&
            (!Number.isInteger(entry.warmup) || entry.warmup < 0)
        ) {
            throw ScenarioError.of(
                "DEFINITION_INVALID",
                `scenario '${name}' is invalid: warms '${label}' up a negative or partial number of times`,
            );
        }
    }
    const names = operations.flatMap((entry) =>
        entry.operation === undefined ? [] : [entry.operation],
    );
    const repeated = names.find((each, index) => names.indexOf(each) !== index);
    if (repeated !== undefined) {
        throw ScenarioError.of(
            "DEFINITION_INVALID",
            `scenario '${name}' is invalid: names '${repeated}' twice`,
        );
    }
}

/** Report whether a step is the shared set step. */
function isSetStep(step: unknown): step is SetStep {
    return typeof step === "object" && step !== null && "set" in step;
}

/** Require each check that reads an observation to read one of the interaction's. */
function requireChecks(
    name: string,
    checks: readonly unknown[],
    interaction: Interaction | undefined,
): void {
    for (const check of schema.array(Check).parse(checks)) {
        if (!TelemetryCheck.is(check)) {
            const { is: _, atMost: _limit, ...observation } = check;
            present(interaction, `the interaction of scenario '${name}'`).observation.parse(
                observation,
            );
        }
    }
}

/** The graph description of a scenario, its steps and observations as JSON for its interaction. */
export const ScenarioDescription = schema.object({
    /** The interaction of the steps and observations, by symbol moniker, else its start's. */
    interaction: graph.Moniker.exactOptional(),
    /** Where a host puts the declaration, the host's choice when absent. */
    layout: ScenarioLayout.exactOptional(),
    /** The globals as JSON for the interaction, the host's when absent. */
    globals: schema.json().exactOptional(),
    /** The named numbers the steps and observations refer to. */
    parameters: schema.record(schema.string(), schema.number()),
    /** Its own steps, taken in order, as authored with their references. */
    when: schema.array(schema.json()),
    /** The checks after the last step, as authored, none when absent. */
    then: schema.array(schema.json()).exactOptional(),
});
/** The description of a scenario declaration in the graph. */
export type ScenarioDescription = schema.Infer<typeof ScenarioDescription>;

/** Require a name the module transform qualified by what its declaration shows. */
function requireQualified(kind: string, name: string): void {
    DeclarationName.parse(name);
    if (!name.includes(".")) {
        throw ScenarioError.of(
            "DEFINITION_INVALID",
            `${kind} '${name}' is invalid: the module transform qualifies its name by what it shows`,
        );
    }
}

/** Read a bound output's identifier: its `id` field, or the output itself when it is one. */
function idOf(output: JsonValue, reference: string): JsonValue {
    if (typeof output === "object" && output !== null && !Array.isArray(output) && "id" in output) {
        return present(output["id"], `the id of '${reference}'`);
    } else if (typeof output === "string") {
        return output;
    }

    throw new TypeError(`'${reference}' refers to an output without an id`);
}

/** Read a field of a bound output along a dotted path. */
function fieldOf(output: JsonValue, path: string, reference: string): JsonValue {
    return path.split(".").reduce<JsonValue>((current, key) => {
        const field: unknown =
            typeof current === "object" && current !== null && !Array.isArray(current)
                ? Reflect.get(current, key)
                : undefined;
        if (field === undefined) {
            throw new TypeError(`'${reference}' reads '${key}', which its output lacks`);
        }

        return schema.json().parse(field);
    }, output);
}

/** List the object schemas a union of them takes, or the one object schema itself. */
function optionsOf(value: unknown): unknown[] {
    return typeof value === "object" &&
        value !== null &&
        "options" in value &&
        Array.isArray(value.options)
        ? value.options.flatMap((option: unknown) => optionsOf(option))
        : [value];
}

/** List the keys of an object schema's shape. */
function keysOf(value: unknown): string[] {
    const shape: unknown =
        typeof value === "object" && value !== null && "shape" in value ? value.shape : undefined;

    return typeof shape === "object" && shape !== null ? Object.keys(shape) : [];
}

/** Merge the properties some steps set, in order. */
function propertiesOf(steps: readonly unknown[]): JsonObject {
    const sets: JsonObject[] = steps.flatMap((step) => (isSetStep(step) ? [step.set] : []));

    return Object.fromEntries(sets.flatMap((set) => Object.entries(set)));
}
