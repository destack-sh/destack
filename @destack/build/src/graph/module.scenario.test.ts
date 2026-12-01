import { Message } from "@destack/locale";
import type { FileSystem } from "@destack/environment";
import { type BuildReader, BuildManifest } from "@destack/package/manifest";
import { testSimulation } from "../test/world.ts";
import { test } from "@destack/test";
import { join } from "node:path";
import { graph } from "@destack/package";
import { present, schema } from "@destack/schema";
import { Fixture } from "../../tests/fixture/fixture.ts";
import * as library from "../../tests/fixture/library/request.ts";

/** A card component showing a note. */
const CARD = `import { createNote, type Note } from "./note.ts";

/** The properties of a note card. */
export interface CardProperties {
    /** The note's title. */
    readonly title: string;
    /** Whether the note is done. */
    readonly isComplete?: boolean;
    /** The card's look. */
    readonly tone?: "quiet" | "loud";
    /** The lines of text shown. */
    readonly lines?: number;
    /** Run when the card opens. */
    readonly onOpen?: () => void;
}

/** Show a note as a card. */
export function NoteCard(properties: CardProperties): Note {
    return createNote(properties.title);
}
`;

/** An interaction of cards, marking one done and reading its state. */
const CARD_INTERACTION = `import type { Interaction } from "@destack/package/declare";
import { schema } from "@destack/schema";

/** A card's step: marking it done. */
const DoneStep = schema.object({ mark: schema.object({}) });

/** A card's observation: its state. */
const StateObservation = schema.object({ state: schema.object({}) });

/** The interaction of cards. */
export const cardInteraction: Interaction<
    schema.Infer<typeof DoneStep>,
    schema.Infer<typeof StateObservation>,
    { readonly width?: number }
> = {
    name: "card",
    step: DoneStep,
    observation: StateObservation,
    globals: schema.object({ width: schema.number().exactOptional() }),
};
`;

/** Name a moniker within its package. */
function local(moniker: string): string {
    return moniker.slice(moniker.indexOf("/") + 1);
}

/** A module declaring a loud card and a scenario completing it. */
const CARD_EXAMPLES = `import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { NoteCard } from "./card.ts";
import { cardInteraction } from "./card.interaction.ts";
import { LOUD_LOOK } from "./card.look.ts";

/** The state a completed card shows. */
const DONE = "done";

/** The step that completes a card. */
const DONE_STEP = { mark: {} } as const;

/** The steps that complete a card and quiet it. */
const STEPS = [{ ...DONE_STEP }, { set: { tone: "quiet" } }] as const;

/** A loud card. */
export const noteCardLoud = defineScenario({
    of: NoteCard,
    interaction: cardInteraction,
    name: "loud",
    description: t\`A loud card.\`,
    globals: { width: 320 },
    render: (properties) => NoteCard({ title: "Groceries", ...properties }),
    when: [{ set: { title: "Groceries", ...LOUD_LOOK, lines: 1 / -0.5 } }],
});

/** Complete a loud card. */
export const noteCardComplete = defineScenario({
    of: NoteCard,
    from: noteCardLoud,
    name: "complete",
    description: t\`Complete a card.\`,
    when: [...STEPS],
    then: [{ state: {}, is: DONE }],
});
`;

/** A module with the loud look an example spreads. */
const CARD_LOOK = `/** The look of a loud card. */
export const LOUD_LOOK = { tone: "loud" } as const;
`;

/** Add a card component with an interaction, an example and a scenario taking steps on it. */
async function writeCards(source: string, files: FileSystem): Promise<void> {
    // depend on the declaring packages
    const manifest = join(source, "package.json");
    const declared = schema.looseObject({}).parse(JSON.parse(await files.readTextFile(manifest)));
    await files.writeTextFile(
        manifest,
        JSON.stringify({
            ...declared,
            devDependencies: {
                "@destack/locale": "workspace:*",
                "@destack/package": "workspace:*",
                "@destack/schema": "workspace:*",
            },
        }),
    );

    // write the card, the interaction and the module declaring the example and the scenario
    await files.writeTextFile(join(source, "src/card.ts"), CARD);
    await files.writeTextFile(join(source, "src/card.interaction.ts"), CARD_INTERACTION);
    await files.writeTextFile(join(source, "src/card.look.ts"), CARD_LOOK);
    await files.writeTextFile(join(source, "src/card.example.ts"), CARD_EXAMPLES);
}

/** Read a build's file digests by path. */
async function digests(build: BuildReader): Promise<Map<string, string>> {
    return new Map((await build.files()).map((file) => [file.path, file.digest]));
}

test.concurrent("keep unchanged output modules", async ({ expect }) => {
    // build the library, then reorder a function body in one module and build again
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    await using input = await Fixture.open("library", environment);
    const before = await input.build(library.request);
    const note = join(input.source, "src/note.ts");
    const source = await files.readTextFile(note);
    await files.writeTextFile(
        note,
        source.replace("return { title, complete: false };", "return { complete: false, title };"),
    );
    const after = await input.build(library.request);

    // leave the untouched module's output file as it was, and change the edited module's
    const [first, second] = await Promise.all([digests(before), digests(after)]);
    const module = (path: string) =>
        present(
            [...second.keys()].find((each) => each.startsWith("output/") && each.endsWith(path)),
            `the output module ${path}`,
        );
    const [index, edited] = [module("/index.js"), module("/note.js")];
    expect([
        second.get(index) === first.get(index),
        second.get(edited) === first.get(edited),
    ]).toEqual([true, false]);
});

test.concurrent("declare tests and their coverage", async ({ expect }) => {
    // add a suite whose test calls the library's note constructor
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    await using input = await Fixture.open("library", environment);
    const manifest = join(input.source, "package.json");
    const declared = schema.looseObject({}).parse(JSON.parse(await files.readTextFile(manifest)));
    await files.writeTextFile(
        manifest,
        JSON.stringify({ ...declared, devDependencies: { "@destack/test": "workspace:*" } }),
    );
    await files.writeTextFile(
        join(input.source, "src/note.test.ts"),
        `import { describe, test } from "@destack/test";
import { createNote } from "./note.ts";
describe("note", () => {
    test("start incomplete", () => {
        createNote("title");
    });
});
`,
    );
    const modules = await input.index();

    // read the test module's declarations, its symbols and the edges from its test from the index
    const module = present(
        modules.find((each) => each.path === "src/note.test.ts"),
        "the test module's graph",
    );
    const registered = module.declarations.find((declaration) => declaration.kind === "test");
    expect({
        // declare each test and suite at the module, which defines no symbols
        symbols: module.symbols,
        declarations: module.declarations.map(({ moniker, symbol, kind, name }) => ({
            moniker: local(moniker),
            symbol: local(symbol),
            kind,
            name,
        })),
        covers: graph.Module.edges(module)
            .filter((edge) => edge.from === registered?.moniker && edge.kind === "covers")
            .map((edge) => edge.to.slice(edge.to.indexOf("/") + 1)),
    }).toEqual({
        symbols: [],
        declarations: [
            {
                moniker: "src/note.test.ts:suite:note",
                symbol: "src/note.test.ts",
                kind: "suite",
                name: "note",
            },
            {
                moniker: "src/note.test.ts:test:note › start incomplete",
                symbol: "src/note.test.ts",
                kind: "test",
                name: "note › start incomplete",
            },
        ],
        covers: ["src/note.ts#createNote"],
    });
});

test.concurrent("declare examples with their properties", async ({ expect }) => {
    // add a card component, an interaction, an example of the card and a scenario given that example
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    await using input = await Fixture.open("library", environment);
    await writeCards(input.source, files);
    const build = await input.build(library.request);
    const modules = await input.index();

    // read the scenario module's declarations and edges, with monikers within the package
    const module = present(
        modules.find((each) => each.path === "src/card.example.ts"),
        "the example module's graph",
    );

    // describe each as the card package's message of its sentence
    const owner = BuildManifest.package(build.manifest).id;
    const sentence = (source: string) => ({
        package: owner,
        id: Message.identify(source, ""),
        source,
        values: {},
    });
    expect({
        declarations: module.declarations.map(({ moniker, kind, name, description }) => ({
            moniker: local(moniker),
            kind,
            name,
            description,
        })),
        edges: graph.Module.edges(module)
            .filter((edge) => edge.kind === "shows" || edge.kind === "covers")
            .map((edge) => [local(edge.from), edge.kind, local(edge.to)]),
    }).toEqual({
        declarations: [
            {
                moniker: "src/card.example.ts#noteCardComplete:scenario:noteCard.complete",
                kind: "scenario",
                name: "noteCard.complete",
                description: {
                    description: sentence("Complete a card."),
                    from: `${owner}/src/card.example.ts#noteCardLoud:scenario:noteCard.loud`,
                    layout: "centered",
                    globals: { width: 320 },
                    parameters: {},
                    when: [{ mark: {} }, { set: { tone: "quiet" } }],
                    then: [{ state: {}, is: "done" }],
                },
            },
            {
                moniker: "src/card.example.ts#noteCardLoud:scenario:noteCard.loud",
                kind: "scenario",
                name: "noteCard.loud",
                description: {
                    description: sentence("A loud card."),
                    interaction: graph.Moniker.of({
                        packageId: BuildManifest.package(build.manifest).id,
                        module: "src/card.interaction.ts",
                        name: "cardInteraction",
                    }),
                    layout: "centered",
                    globals: { width: 320 },
                    parameters: {},
                    when: [{ set: { title: "Groceries", tone: "loud", lines: -2 } }],
                    then: [],
                },
            },
        ],
        edges: [
            [
                "src/card.example.ts#noteCardComplete:scenario:noteCard.complete",
                "covers",
                "src/card.ts#NoteCard",
            ],
            [
                "src/card.example.ts#noteCardLoud:scenario:noteCard.loud",
                "covers",
                "src/card.ts#NoteCard",
            ],
        ],
    });
});
