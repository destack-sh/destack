import { testBrowser } from "../../test/browser.ts";
import { none, principal, relation, through } from "@destack/access";
import { account, space, user } from "@destack/account/object";
import {
    EVERY_SCOPE,
    archivable,
    defineObject,
    field,
    numbered,
    type ObjectRow,
    Place,
    relationship,
} from "@destack/object";
import { worldTelemetry } from "@destack/object/test";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "../interaction.ts";
import { schema } from "@destack/schema";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { defineView } from "../../declare/view.ts";
import { useClient, useQuery, useSetting } from "../../scope/index.ts";
import { recents } from "../../palette/setting.ts";
import { useSearch } from "../../scope/search.ts";
import { useEnvironment, useTelemetry, useView } from "../../page/context.ts";
import { place, useActions } from "../../page/action.ts";
import { useLocale } from "../../page/locale.ts";
import { createSignal, onSettled, untrack } from "solid-js";
import { present } from "@destack/schema";
import { For } from "../../solid/flow.ts";
import { renderScenario } from "./frame.ts";
import { changed } from "../../test/dom.ts";
import { argument, plural, t } from "@destack/locale";
import { Scope } from "@destack/sync";
import { TEST_DECLARED } from "../../test/declared.tsx";

/** The longest a test waits for a render, far above the few microtasks a local resource takes. */
const RENDER_MILLISECONDS = 2000;

/** A card in a space. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field.string(schema.string().min(1)),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
    },
    (method) => ({
        list: method.list(),
        create: method.create(),
    }),
);

/** List the space's cards by title. */
function Cards() {
    const objects = useClient({ card });
    const cards = useQuery(() => objects.card.findMany({ orderBy: { title: "asc" } }));

    return (
        <ul>
            <For each={cards()}>{(entry) => <li>{entry.title}</li>}</For>
        </ul>
    );
}

/** The cards of a space. */
const cards = defineView({
    name: "cards",
    title: t`Cards`,
    objects: [card],
    component: async () => ({ default: Cards }),
});

/** The view holding two cards. */
export const cardsTwoCards = defineScenario({
    of: cards,
    interaction: viewInteraction,
    name: "twoCards",
    when: [
        { call: "card.create", as: "owner", input: { title: "Bread" } },
        { call: "card.create", as: "owner", input: { title: "Apples" } },
    ],
});

test("render over a scenario's calls", async () => {
    // render the view holding two cards, with its package's types as its page gives them
    const element = document.createElement("main");
    const frame = {
        declared: TEST_DECLARED,
        scenario: cardsTwoCards,
        objects: [card],
        dependencies: async () => [],
    };
    const rendered = renderScenario(element, frame, testBrowser());
    onTestFinished(() => rendered[Symbol.dispose]());
    onTestFinished(() => {
        // fail on any failure the sample's homes captured, as each one's name and message
        const failed = worldTelemetry(testBrowser())
            .exceptions()
            .map((exception) => `${exception.name}: ${exception.message}`);
        expect(failed).toEqual([]);
    });

    // list the cards in the view's order
    await changed(element, () => element.textContent === "ApplesBread", RENDER_MILLISECONDS);
});

/** A title longer than a message of the connection takes. */
const LONG_TITLE = "a".repeat(200_000);

/** The view of a card with a long title. */
export const cardsLong = defineScenario({
    of: cards,
    interaction: viewInteraction,
    name: "long",
    when: [{ call: "card.create", as: "owner", input: { title: LONG_TITLE } }],
});

test("render a card pushed over HTTP", async () => {
    const element = document.createElement("main");
    const frame = {
        declared: TEST_DECLARED,
        scenario: cardsLong,
        objects: [card],
        dependencies: async () => [],
    };
    const rendered = renderScenario(element, frame, testBrowser());
    onTestFinished(() => rendered[Symbol.dispose]());

    await changed(element, () => element.textContent === LONG_TITLE, RENDER_MILLISECONDS);
});

/** A letter with the text as a file. */
const letter = defineObject(
    {
        name: "letter",
        plural: "letters",
        title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
        fields: { content: field.file({ accept: ["text/plain"] }) },
        access: { permissions: ["read", "write"] },
    },
    (method) => ({ list: method.list(), create: method.create() }),
);

/** List the names, types and sizes of the letters' files. */
function Letters() {
    const objects = useClient({ letter });
    const letters = useQuery(() => objects.letter.findMany({}));

    return (
        <For each={letters()}>
            {({ content }) => <p>{`${content.name} ${content.type} ${content.size}`}</p>}
        </For>
    );
}

/** The letters of a space. */
const letters = defineView({
    name: "letters",
    title: t`Letters`,
    objects: [letter],
    component: async () => ({ default: Letters }),
});

/** The view with a letter. */
export const lettersOneLetter = defineScenario({
    of: letters,
    interaction: viewInteraction,
    name: "oneLetter",
    when: [
        {
            call: "file.write",
            input: { name: "letter.txt", type: "text/plain", text: "Dear Ada" },
            bind: "file",
        },
        { call: "letter.create", input: { content: "$file.content" } },
    ],
});

test("create an object with a file", async () => {
    const element = document.createElement("main");
    const frame = {
        declared: TEST_DECLARED,
        scenario: lettersOneLetter,
        objects: [letter],
        dependencies: async () => [],
    };
    const rendered = renderScenario(element, frame, testBrowser());
    onTestFinished(() => rendered[Symbol.dispose]());

    await changed(
        element,
        () => element.textContent === "letter.txt text/plain 8",
        RENDER_MILLISECONDS,
    );
});

/** The view whose card the home refuses. */
export const cardsRefused = defineScenario({
    of: cards,
    interaction: viewInteraction,
    name: "refused",
    when: [{ call: "card.create", as: "owner", input: { title: 1 } }],
});

test("fail a page whose scenario call is refused", async () => {
    // catch the page's report of its failure, which fails a play
    const reported = Promise.withResolvers<unknown>();
    const report = vi.spyOn(globalThis, "reportError").mockImplementation((error) => {
        reported.resolve(error);
    });
    onTestFinished(() => report.mockRestore());

    // render the view over the refused call
    const element = document.createElement("main");
    const frame = {
        declared: TEST_DECLARED,
        scenario: cardsRefused,
        objects: [card],
        dependencies: async () => [],
    };
    const rendered = renderScenario(element, frame, testBrowser());
    onTestFinished(() => rendered[Symbol.dispose]());

    // report the refusal as the scenario's own failure, not as a state the view shows
    const error = await reported.promise;
    expect(String(error)).toEqual(
        "TypeError: scenario calls are invalid: invalid input: title: invalid input: expected string, received number",
    );
});

/** Report the view's telemetry, as a page gives it. */
function Traced() {
    const telemetry = useTelemetry();

    return <p>{typeof telemetry.track === "function" ? "Traced" : "Untraced"}</p>;
}

/** A view that reads its package's telemetry. */
const traced = defineView({
    name: "traced",
    title: t`Traced`,
    objects: [card],
    component: async () => ({ default: Traced }),
});

/** The view reading its telemetry. */
export const tracedOpen = defineScenario({
    of: traced,
    interaction: viewInteraction,
    name: "open",
});

test("mount a view under its package's telemetry", async () => {
    // render the view as a page mounts it, which gives it its package's telemetry
    const element = document.createElement("main");
    const rendered = renderScenario(
        element,
        {
            declared: TEST_DECLARED,
            scenario: tracedOpen,
            objects: [card],
            dependencies: async () => [],
        },
        testBrowser(),
    );
    onTestFinished(() => rendered[Symbol.dispose]());

    await changed(element, () => element.textContent === "Traced", RENDER_MILLISECONDS);
});

/** Count the cards the universe holds. */
function UniverseCards() {
    const objects = useClient({ card }, { scope: () => Scope.universe.id });
    const found = useQuery(() => objects.card.findMany({ scope: EVERY_SCOPE }));

    return <p>{`${found().length} cards`}</p>;
}

/** The cards of the universe. */
const universeCards = defineView({
    name: "universeCards",
    title: t`Universe cards`,
    objects: [card],
    component: async () => ({ default: UniverseCards }),
});

/** The universe without cards. */
export const universeCardsEmpty = defineScenario({
    of: universeCards,
    interaction: viewInteraction,
    name: "empty",
    when: [],
});

test("read the universe at its home", async () => {
    // render a view reading the universe, which opens outside the view's context
    const element = document.createElement("main");
    const frame = {
        declared: TEST_DECLARED,
        scenario: universeCardsEmpty,
        objects: [card],
        dependencies: async () => [],
    };
    const rendered = renderScenario(element, frame, testBrowser());
    onTestFinished(() => rendered[Symbol.dispose]());

    // count its cards once its replica is ready
    await changed(element, () => element.textContent === "0 cards", RENDER_MILLISECONDS);
});

/** Show whether the person's row is homed at the page's home. */
function OwnHome() {
    const view = useView();
    const people = useClient({ user }, { scope: () => Scope.universe.id });
    const found = useQuery(() =>
        people.user.findFirst({ where: { id: user.identifier(view().user.id) } }),
    );

    return <p>{found()?.home.id === view().home ? "at home" : "elsewhere"}</p>;
}

/** The person's home. */
const ownHome = defineView({
    name: "ownHome",
    title: t`Own home`,
    objects: [user],
    component: async () => ({ default: OwnHome }),
});

/** The person's home in a fresh space. */
export const ownHomeFresh = defineScenario({
    of: ownHome,
    interaction: viewInteraction,
    name: "fresh",
    when: [],
});

test("home the person at their personal account's home", async () => {
    // render a view reading the person's row, which their sign-up wrote
    const element = document.createElement("main");
    const rendered = renderScenario(
        element,
        {
            declared: TEST_DECLARED,
            scenario: ownHomeFresh,
            objects: [user],
            dependencies: async () => [],
        },
        testBrowser(),
    );
    onTestFinished(() => rendered[Symbol.dispose]());

    // home them at the page's home, their personal account's
    await changed(element, () => element.textContent === "at home", RENDER_MILLISECONDS);
});

/** Show the names of the spaces the person reads once they and their accounts complete. */
function Spaces() {
    const universe = useClient({ space, account }, { scope: () => Scope.universe.id });
    const listed = useQuery(() =>
        universe.space.findMany({
            scope: EVERY_SCOPE,
            permission: "read",
            orderBy: { name: "asc" },
        }),
    );
    const owners = useQuery(() => universe.account.findMany({ scope: EVERY_SCOPE }));
    const isComplete = () => listed.status() === "complete" && owners.status() === "complete";

    return (
        <p>
            {isComplete()
                ? `${listed()
                      .map((each) => each.name)
                      .join(" ")} of ${owners().length}`
                : ""}
        </p>
    );
}

/** The person's spaces. */
const spaces = defineView({
    name: "spaces",
    title: t`Spaces`,
    objects: [space, account, user],
    component: async () => ({ default: Spaces }),
});

/** The person's spaces in a fresh universe. */
export const spacesFresh = defineScenario({
    of: spaces,
    interaction: viewInteraction,
    name: "fresh",
    when: [],
});

test("list the person's spaces in every scope", async () => {
    // render a view reading the universe's spaces
    const element = document.createElement("main");
    const rendered = renderScenario(
        element,
        {
            declared: TEST_DECLARED,
            scenario: spacesFresh,
            objects: [space, account, user],
            dependencies: async () => [],
        },
        testBrowser(),
    );
    onTestFinished(() => rendered[Symbol.dispose]());

    // list the example, home and work spaces
    await changed(element, () => element.textContent !== "", RENDER_MILLISECONDS);
    expect(element.textContent).toBe("example home work of 1");
});

/** Show the account of the space, and the space if the person manages it. */
function Managed() {
    const view = useView();
    const universe = useClient({ space, account }, { scope: () => Scope.universe.id });
    const managed = useQuery(() =>
        universe.space.findMany({
            scope: EVERY_SCOPE,
            permission: "manage",
            where: { id: view().space },
        }),
    );
    const accounts = useQuery(() =>
        universe.account.findMany({ scope: EVERY_SCOPE, where: { id: view().account } }),
    );
    const isComplete = () => managed.status() === "complete" && accounts.status() === "complete";
    const names = () => [
        ...accounts().map((each) => each.handle),
        ...managed().map((each) => each.name),
    ];

    return <p>{isComplete() ? names().join(" ") : ""}</p>;
}

/** The space the person manages. */
const managed = defineView({
    name: "managed",
    title: t`Managed`,
    objects: [space, account, user],
    component: async () => ({ default: Managed }),
});

/** The space the person manages in a fresh universe. */
export const managedFresh = defineScenario({
    of: managed,
    interaction: viewInteraction,
    name: "fresh",
    when: [],
});

test.each([
    { name: "their own", membership: undefined, text: "example example" },
    { name: "an owner's", membership: "owner", text: "initech-labs example" },
    { name: "an admin's", membership: "admin", text: "initech-labs example" },
    { name: "a member's", membership: "member", text: "initech-labs" },
] as const)("open $name space", async ({ membership, text }) => {
    // render the view with the membership
    const element = document.createElement("main");
    const rendered = renderScenario(
        element,
        {
            declared: TEST_DECLARED,
            scenario: managedFresh,
            objects: [space, account, user],
            dependencies: async () => [],
            ...(membership === undefined ? {} : { globals: { membership } }),
        },
        testBrowser(),
    );
    onTestFinished(() => rendered[Symbol.dispose]());

    // show the account, and the space to its managers
    await changed(element, () => element.textContent !== "", RENDER_MILLISECONDS);
    expect(element.textContent).toBe(text);
});

/** A numbered time box in a space, titled by its number. */
const round = defineObject(
    {
        name: "round",
        plural: "rounds",
        title: t`${plural(argument("count"), { one: "round", other: "rounds" })}`,
        scope: space,
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        fields: {
            name: field.string().optional(),
            startsOn: field.date(),
            endsOn: field.date(),
        },
        constraints: {
            span: { kind: "check", condition: { endsOn: { gte: { field: "startsOn" } } } },
        },
        traits: [numbered(), archivable({ by: "write" })],
    },
    (method) => ({ create: method.create() }),
);

/** A job in a space, planned into a round. */
const job = defineObject(
    {
        name: "job",
        plural: "jobs",
        title: t`${plural(argument("count"), { one: "job", other: "jobs" })}`,
        scope: space,
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        fields: {
            title: field.string(),
            round: field
                .reference(round, { delete: "keep" })
                .local()
                .optional()
                .inverse("jobs")
                .labeled(t`round`),
            assignee: field
                .subject()
                .optional()
                .labeled(t`assignee`),
        },
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** A job whose readers nobody may list. */
const secret = defineObject(
    {
        name: "secret",
        plural: "secrets",
        title: t`${plural(argument("count"), { one: "secret job", other: "secret jobs" })}`,
        scope: space,
        access: {
            permissions: {
                read: through("scope", "read"),
                write: through("scope", "write"),
                audit: none(),
            },
            relationships: { read: "audit" },
            reserved: ["audit"],
        },
        fields: {
            title: field.string(),
            assignee: field
                .subject()
                .optional()
                .labeled(t`assignee`),
        },
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** List the rounds a search for nothing finds, and the rounds a job's round setter offers. */
function Rounds() {
    const view = useView();
    const found = useSearch(() => "", { types: [round], limit: 5, scope: () => view().space });
    const actions = useActions();
    const locale = useLocale();
    const setter = job.setter("round");
    const input = present(
        setter.inputs.find((each) => each.name === "round"),
        "the round input",
    );
    const [offered, setOffered] = createSignal<readonly string[]>([]);
    const listed = untrack(() => actions.choices(setter, input, null, {}, "", locale()));
    void listed.then((choices) => setOffered(choices.map((choice) => choice.title)));

    return (
        <output>
            {[
                found()
                    .map((choice) => choice.title)
                    .join(","),
                ...offered(),
            ].join("|")}
        </output>
    );
}

/** The rounds of a space. */
const rounds = defineView({
    name: "rounds",
    title: t`Rounds`,
    objects: [round, job],
    component: async () => ({ default: Rounds }),
});

/** The view holding one round. */
export const roundsOneRound = defineScenario({
    of: rounds,
    interaction: viewInteraction,
    name: "oneRound",
    when: [
        {
            call: "round.create",
            as: "owner",
            input: { startsOn: "2026-12-01", endsOn: "2026-12-07" },
            bind: "week",
        },
        { call: "job.create", as: "owner", input: { title: "Plan", round: { id: "$week" } } },
    ],
});

/** List the people a job's assignee setter offers, asked on the job's row. */
function Assignees() {
    const objects = useClient({ job, secret });
    const jobs = useQuery(() => objects.job.findMany({}));
    const secrets = useQuery(() => objects.secret.findMany({}));

    return (
        <>
            <For each={jobs()}>{(row) => <Assignee object={job} row={row} />}</For>
            <For each={secrets()}>{(row) => <Assignee object={secret} row={row} />}</For>
        </>
    );
}

/** List the people the assignee setter offers on one job. */
function Assignee(properties: {
    readonly object: typeof job | typeof secret;
    readonly row: ObjectRow;
}) {
    // place the job on its row, then ask the setter's choices there
    const actions = useActions();
    const locale = useLocale();
    const { object } = untrack(() => properties);
    const setter = object.setter("assignee");
    const input = present(
        setter.inputs.find((each) => each.name === "assignee"),
        "the assignee input",
    );
    const [offered, setOffered] = createSignal<readonly string[]>([]);
    const placed = place(() =>
        Place.current(object.reference(properties.row.scope, properties.row.id)),
    );
    let element: HTMLElement | undefined;
    onSettled(() => {
        const listed = actions.choices(setter, input, element ?? null, {}, "", locale());
        void listed.then((choices) => setOffered(choices.map((choice) => choice.title)));
    });

    return (
        <output
            ref={(given) => {
                element = given;
                placed(given);
            }}
        >
            {offered().join(",")}
        </output>
    );
}

/** The assignees of a space's jobs. */
const assignees = defineView({
    name: "assignees",
    title: t`Assignees`,
    objects: [job, secret],
    component: async () => ({ default: Assignees }),
});

/** The view holding one job. */
export const assigneesOneJob = defineScenario({
    of: assignees,
    interaction: viewInteraction,
    name: "oneJob",
    when: [{ call: "job.create", as: "owner", input: { title: "Plan" } }],
});

/** The view holding one secret job. */
export const assigneesOneSecret = defineScenario({
    of: assignees,
    interaction: viewInteraction,
    name: "oneSecret",
    when: [{ call: "secret.create", as: "owner", input: { title: "Plan" } }],
});

/** Save the person's palette recents once, and list the entries saved. */
function Recents() {
    const [kept, keep] = useSetting(recents);
    onSettled(() => void keep({ cards: [{ id: "open", count: 1, last: 0 }] }));

    return <p>{(kept()?.["cards"] ?? []).map(({ id }) => id).join(",")}</p>;
}

/** The person's palette recents. */
const recentsView = defineView({
    name: "recents",
    title: t`Recents`,
    objects: [],
    component: async () => ({ default: Recents }),
});

/** The view saving the person's recents. */
export const recentsSaved = defineScenario({
    of: recentsView,
    interaction: viewInteraction,
    name: "saved",
    when: [],
});

test("save a person's setting in their scope", async () => {
    // render the view writing to the person's own scope, which they own
    const element = document.createElement("main");
    const rendered = renderScenario(
        element,
        {
            declared: TEST_DECLARED,
            scenario: recentsSaved,
            objects: [],
            dependencies: async () => [],
        },
        testBrowser(),
    );
    onTestFinished(() => rendered[Symbol.dispose]());

    // read the saved entry back from the person's scope
    await changed(element, () => element.textContent === "open", RENDER_MILLISECONDS);
});

/** Show the page's time zone, moving the person to Tokyo and loading the page again. */
function Zone() {
    const view = useView();
    const locale = useLocale();
    const { navigation } = useEnvironment();
    const people = useClient({ user }, { scope: () => view().user.scope });

    // move the person to Tokyo in their profile, then load the page again, as a settings page does
    const move = async () => {
        const id = schema.identifier("user").parse(view().user.id);
        const person = present(
            await people.user.findFirst({ scope: EVERY_SCOPE, where: { id } }),
            "the person's profile",
        );
        await people.user.update({ id, revision: person.revision, timeZone: "Asia/Tokyo" });
        navigation.reload();
    };

    return (
        <button type="button" onClick={() => void move()}>
            {`${view().timeZone} ${locale().timeZone}`}
        </button>
    );
}

/** The person's time zone. */
const zone = defineView({
    name: "zone",
    title: t`Zone`,
    objects: [],
    component: async () => ({ default: Zone }),
});

/** The view showing the person's time zone. */
export const zoneShown = defineScenario({
    of: zone,
    interaction: viewInteraction,
    name: "shown",
    when: [],
});

test("render in the person's time zone after a reload", async () => {
    // render the view in the person's own time zone
    const element = document.createElement("main");
    const rendered = renderScenario(
        element,
        {
            declared: TEST_DECLARED,
            scenario: zoneShown,
            objects: [user],
            dependencies: async () => [],
        },
        testBrowser(),
    );
    onTestFinished(() => rendered[Symbol.dispose]());
    await changed(
        element,
        () => element.textContent === "Europe/Zurich Europe/Zurich",
        RENDER_MILLISECONDS,
    );

    // move the person to Tokyo, which the page renders in once it loads again
    element.querySelector("button")?.click();
    await changed(
        element,
        () => element.textContent === "Asia/Tokyo Asia/Tokyo",
        RENDER_MILLISECONDS,
    );
});

/** A person's visit to a space, kept in memory. */
const visit = defineObject(
    {
        name: "visit",
        plural: "visits",
        title: t`${plural(argument("count"), { one: "visit", other: "visits" })}`,
        scope: space,
        storage: "ephemeral",
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        fields: { activity: field.string() },
    },
    (method) => ({ list: method.list() }),
);

/** List the rounds and visits a search for nothing finds. */
function RoundsAndVisits() {
    const view = useView();
    const found = useSearch(() => "", {
        types: [round, visit],
        limit: 5,
        scope: () => view().space,
    });

    return (
        <output>
            {found()
                .map((choice) => choice.title)
                .join(",")}
        </output>
    );
}

/** The rounds and visits of a space. */
const roundsAndVisits = defineView({
    name: "roundsAndVisits",
    title: t`Rounds and visits`,
    objects: [round, visit],
    component: async () => ({ default: RoundsAndVisits }),
});

/** The view holding one round, with nobody visiting. */
export const roundsAndVisitsOneRound = defineScenario({
    of: roundsAndVisits,
    interaction: viewInteraction,
    name: "oneRound",
    when: [
        {
            call: "round.create",
            as: "owner",
            input: { startsOn: "2026-12-01", endsOn: "2026-12-07" },
        },
    ],
});

test("search stored and ephemeral objects at their home", async () => {
    // render the view searching its round beside the visits kept in memory
    const element = document.createElement("main");
    const rendered = renderScenario(
        element,
        {
            declared: TEST_DECLARED,
            scenario: roundsAndVisitsOneRound,
            objects: [round, visit],
            dependencies: async () => [],
        },
        testBrowser(),
    );
    onTestFinished(() => rendered[Symbol.dispose]());

    // find the round, the visits adding nothing
    await changed(element, () => element.textContent === "Round 1", RENDER_MILLISECONDS);
});

test("offer the people who may read an object", async () => {
    // render the view with one job, read by the space's one person, with the relationships a page has
    const element = document.createElement("main");
    const rendered = renderScenario(
        element,
        {
            declared: TEST_DECLARED,
            scenario: assigneesOneJob,
            objects: [job, secret, relationship],
            dependencies: async () => [],
        },
        testBrowser(),
    );
    onTestFinished(() => rendered[Symbol.dispose]());

    // list nobody, then that person, titled from their row in the universe
    await changed(element, () => element.textContent === "None,Example", RENDER_MILLISECONDS);
});

test("offer the space's people where who reads an object is hidden", async () => {
    // render the view with one secret job, whose readers nobody may list, with the relationships a page has
    const element = document.createElement("main");
    const rendered = renderScenario(
        element,
        {
            declared: TEST_DECLARED,
            scenario: assigneesOneSecret,
            objects: [job, secret, relationship],
            dependencies: async () => [],
        },
        testBrowser(),
    );
    onTestFinished(() => rendered[Symbol.dispose]());

    // list nobody, then that person, titled from their row in the universe
    await changed(element, () => element.textContent === "None,Example", RENDER_MILLISECONDS);
});

test("search numbered objects at their home", async () => {
    // render the view searching its one round, with its package's types as its page gives them
    const element = document.createElement("main");
    const rendered = renderScenario(
        element,
        {
            declared: TEST_DECLARED,
            scenario: roundsOneRound,
            objects: [round, job],
            dependencies: async () => [],
        },
        testBrowser(),
    );
    onTestFinished(() => rendered[Symbol.dispose]());

    // find the round by its type and number, and offer none before it
    await changed(
        element,
        () => element.textContent === "Round 1|None|Round 1",
        RENDER_MILLISECONDS,
    );
});
