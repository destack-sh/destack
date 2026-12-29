import { principal } from "@destack/access";
import { space } from "@destack/account/object";
import { Failure } from "@destack/error";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, ObjectConnectionState } from "@destack/object";
import { ObjectQuery, Observable, Subscription } from "@destack/object/client";
import { type Random, waitAborted } from "@destack/environment";
import { nth, Uuid } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import type { ViewErroredProperties } from "../declare/view.ts";
import { Boundary } from "../page/boundary.ts";
import { MountRoot } from "../page/mount.ts";
import type { JSX } from "../solid/component.ts";
import { Errored } from "../solid/flow.ts";
import { Loading } from "../solid/loading.ts";
import { testWorld } from "../test/browser.ts";
import { render } from "../test/dom.ts";
import { testMount } from "../test/frame.ts";
import { useQuery } from "./query.ts";
import { useSync } from "./sync.ts";
import { QueryRetry } from "./retry.ts";

/** A card in a space. */
const card = defineObject({
    name: "card",
    plural: "cards",
    title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
    scope: space,
    fields: { owner: field.reference(principal.user).caller(), title: field.string() },
});

/** A home that answers or refuses each opening of a query, and fails the open ones. */
class Home {
    /** Why it refuses each opening, absent while it answers. */
    refusal: Failure | undefined;
    /** Why it fails a follow after its answer and before its value, absent while it does not. */
    loss: Failure | undefined;
    /** Whether it leaves each opening without an answer. */
    isSilent = false;
    /** The titles it answers. */
    titles: readonly string[] = ["Apples"];
    /** Whether its connection answers. */
    readonly connection = new Observable<ObjectConnectionState>(ObjectConnectionState.online);
    /** When each query was opened. */
    readonly openings: number[] = [];
    /** Fails the open follows. */
    #failing = Promise.withResolvers<never>();
    /** The time of an opening. */
    readonly #now: () => number;

    /** Answer until told otherwise. */
    constructor(now: () => number) {
        this.#now = now;
        this.#failing.promise.catch(() => undefined);
    }

    /** Refuse each open follow, and each opening from now. */
    refuse(refusal: Failure): void {
        this.refusal = refusal;
        const failing = this.#failing;
        this.#failing = Promise.withResolvers<never>();
        this.#failing.promise.catch(() => undefined);
        failing.reject(Failure.error(refusal));
    }

    /** Query the titles. */
    query(): ObjectQuery<readonly string[], readonly string[]> {
        return ObjectQuery.of(card, {}, this.connection, () => this.#open());
    }

    /** Open the query once. */
    #open(): Subscription<readonly string[]> {
        // refuse it or answer
        this.openings.push(this.#now());
        const { refusal, titles } = this;
        const failing = this.#failing.promise;
        const answer =
            refusal === undefined ? Promise.resolve() : Promise.reject(Failure.error(refusal));
        const ready = this.isSilent ? Promise.withResolvers<void>().promise : answer;
        const { loss } = this;
        ready.catch(() => undefined);

        return Subscription.from<readonly string[]>({
            ready,
            read: async () => await Promise.resolve(titles),
            latest: () => undefined,
            async *watch(signal) {
                // lose the follow before its value
                await ready;
                if (loss !== undefined) {
                    throw Failure.error(loss);
                }

                // give the titles until the home fails them
                const position = { log: "cards", epoch: "0", sequence: 0 };
                yield { value: titles, position, isComplete: true };
                await Promise.race([failing, waitAborted(signal)]);
            },
            close: async () => {},
        });
    }
}

/** Draws that make each wait as long as it may be. */
const LONGEST: Random = {
    bytes: (length) => new Uint8Array(length).fill(255),
    sequence: Uuid.sequence(),
};

/** A failure of the home that leaves the person's access. */
const FAULT = Failure.http("INTERNAL_SERVER_ERROR", "the query is over the limit");

/** Show a query's titles, or its failure's code in their place, refused from the start or not. */
function openTitles(refusal?: Failure) {
    const { simulation, tab } = testWorld();
    const home = new Home(() => simulation.clock.now());
    home.refusal = refusal;
    const Titles = () => {
        const titles = useQuery(() => home.query());

        return (
            <p>
                {titles().join(", ")} {titles.status()}
            </p>
        );
    };
    const { container } = render(
        () => (
            <MountRoot mount={testMount(null)}>
                <Errored fallback={(error) => <p>{Failure.of(error()).code}</p>}>
                    <Loading fallback={<p>Loading</p>}>
                        <Titles />
                    </Loading>
                </Errored>
            </MountRoot>
        ),
        { environment: tab },
    );

    return { simulation, home, shown: () => container.textContent };
}

test("leave the rows after a fault, and follow them again without a click", async () => {
    // show the titles, then fail their follow
    const { simulation, home, shown } = openTitles();
    await expect.poll(shown).toBe("Apples complete");
    home.refuse(FAULT);
    await simulation.sleep(500);
    const failed = shown();

    // answer other titles
    home.refusal = undefined;
    home.titles = ["Bread"];
    await simulation.sleep(1000);
    expect([failed, shown()]).toEqual(["Apples failed", "Bread complete"]);
});

/** Fail to draw. */
function Broken(): never {
    throw new TypeError("the drawing is broken");
}

/** Draw a failure with whether it offers a retry. */
function Refusal(properties: ViewErroredProperties): JSX.Element {
    return (
        <p>
            {properties.failure.message}: {properties.retry === null ? "none" : "retry"}
        </p>
    );
}

/** Show a query's titles beside why the page's sync says they are out of date. */
function openSync() {
    const { simulation, tab } = testWorld();
    const home = new Home(() => simulation.clock.now());
    const Titles = () => {
        const titles = useQuery(() => home.query());
        const { sync } = useSync();

        return (
            <p>
                {titles().join(", ")} {sync().pull.failing?.message ?? "current"}
            </p>
        );
    };
    const { container } = render(
        () => (
            <MountRoot mount={testMount(null)}>
                <Loading fallback={null}>
                    <Titles />
                </Loading>
            </MountRoot>
        ),
        { environment: tab },
    );

    // list each text the page shows over a time
    const watch = async (milliseconds: number) => {
        const seen: string[] = [];
        for (let time = 0; time < milliseconds; time += 100) {
            await simulation.sleep(100);
            if (seen.at(-1) !== container.textContent) {
                seen.push(container.textContent);
            }
        }

        return seen;
    };

    return { home, watch };
}

test("tell the page's sync of a fault once it lasts, until the rows are whole", async () => {
    // fail the follow for 3 s
    const { home, watch } = openSync();
    await watch(1000);
    home.refuse(FAULT);
    const short = await watch(3000);
    home.refusal = undefined;
    const passed = await watch(8000);

    // answer each opening and lose its follow, then follow it whole
    home.loss = FAULT;
    home.refuse(FAULT);
    home.refusal = undefined;
    const long = await watch(60_000);
    home.loss = undefined;
    const last = await watch(100_000);
    expect({ short, passed, long, last }).toEqual({
        short: ["Apples current"],
        passed: ["Apples current"],
        long: ["Apples current", "Apples the query is over the limit"],
        last: ["Apples the query is over the limit", "Apples current"],
    });
});

test("open a query again at once when its connection is back", async () => {
    // lose the connection for a fault, and wait until the tries are far apart
    const { simulation, home, shown } = openTitles();
    await expect.poll(shown).toBe("Apples complete");
    home.connection.set(ObjectConnectionState.offline(Failure.error(FAULT)));
    home.refuse(FAULT);
    await simulation.sleep(20_000);
    const lost = shown();

    // connect again
    home.refusal = undefined;
    home.titles = ["Bread"];
    home.connection.set(ObjectConnectionState.online);
    await simulation.sleep(100);
    expect([lost, shown()]).toEqual(["Apples failed", "Bread complete"]);
});

test("take the rows away once the person may no longer read them", async () => {
    // end the access, the row's place and the sign-in, each on a page of its own
    const seen: unknown[] = [];
    for (const code of ["FORBIDDEN", "NOT_FOUND", "UNAUTHORIZED"] as const) {
        const { simulation, home, shown } = openTitles();
        await expect.poll(shown).toBe("Apples complete");
        home.refuse(Failure.http(code, "refused"));
        await simulation.sleep(500);
        const refused = shown();

        // give it back
        home.refusal = undefined;
        await simulation.sleep(1000);
        seen.push([refused, shown()]);
    }
    expect(seen).toEqual([
        ["FORBIDDEN", "Apples complete"],
        ["NOT_FOUND", "Apples complete"],
        ["UNAUTHORIZED", "Apples complete"],
    ]);
});

test("take the rows away when the access ends during a fault", async () => {
    // leave the rows after a fault, then refuse the next opening
    const { simulation, home, shown } = openTitles();
    await expect.poll(shown).toBe("Apples complete");
    home.refuse(FAULT);
    await simulation.sleep(500);
    const failed = shown();
    home.refusal = Failure.http("FORBIDDEN", "refused");
    await simulation.sleep(1000);
    expect([failed, shown()]).toEqual(["Apples failed", "FORBIDDEN"]);
});

test("show a failure in place of a query without an answer until it answers", async () => {
    // refuse it from the start
    const { simulation, home, shown } = openTitles(FAULT);
    await expect.poll(shown).toBe("INTERNAL_SERVER_ERROR");
    await simulation.sleep(10_000);
    const failed = shown();

    // answer it
    home.refusal = undefined;
    await simulation.sleep(10_000);
    expect([failed, shown()]).toEqual(["INTERNAL_SERVER_ERROR", "Apples complete"]);
});

test("offer a retry of a failed drawing, and none of a query that opens again by itself", async () => {
    // fail a query and a drawing, each in a boundary of its own
    const { simulation, tab } = testWorld();
    const home = new Home(() => simulation.clock.now());
    home.refusal = FAULT;
    const Titles = () => {
        const titles = useQuery(() => home.query());

        return <p>{titles().join(", ")}</p>;
    };
    const { container } = render(
        () => (
            <MountRoot mount={testMount(null)}>
                <Loading fallback={null}>
                    <Boundary ungranted="show" fallback={Refusal}>
                        <Titles />
                    </Boundary>
                    <Boundary ungranted="show" fallback={Refusal}>
                        <Broken />
                    </Boundary>
                </Loading>
            </MountRoot>
        ),
        { environment: tab },
    );
    await simulation.sleep(500);

    expect(container.textContent).toBe(
        "the query is over the limit: nonethe drawing is broken: retry",
    );
});

test("leave the rows when the follow fails again before its value", async () => {
    // fail the follow, then answer the next opening and lose its follow
    const { simulation, home, shown } = openTitles();
    await expect.poll(shown).toBe("Apples complete");
    home.refuse(FAULT);
    home.refusal = undefined;
    home.loss = FAULT;
    const seen = new Set<string>();
    for (let step = 0; step < 100; step += 1) {
        await simulation.sleep(100);
        seen.add(shown());
    }

    // follow it whole
    home.loss = undefined;
    home.titles = ["Bread"];
    await simulation.sleep(20_000);
    expect({ seen: [...seen].toSorted(), last: shown() }).toEqual({
        seen: ["Apples failed"],
        last: "Bread complete",
    });
});

/** Add a query to a retry, listing the times it answers. */
function addTo(retry: QueryRetry, home: Home, now: () => number, signal: AbortSignal): number[] {
    const answers: number[] = [];
    const reader = {
        answer: () => void answers.push(now()),
        fail: () => undefined,
        hasValue: () => true,
    };
    retry.add(home.query(), FAULT, reader, signal);

    return answers;
}

test("start with a short wait once the last reader went", async () => {
    // refuse a query until its waits are long, then leave it
    const { simulation, tab } = testWorld();
    const now = () => simulation.clock.now();
    const home = new Home(now);
    home.refusal = FAULT;
    const retry = new QueryRetry({ clock: tab.clock, network: tab.network, random: LONGEST });
    const page = new AbortController();
    addTo(retry, home, now, page.signal);
    await simulation.sleep(40_000);
    page.abort();
    await simulation.sleep(10);

    // fail another one, which answers now
    home.refusal = undefined;
    const start = now();
    const answers = addTo(retry, home, () => now() - start, new AbortController().signal);
    await simulation.sleep(2000);
    expect(answers).toEqual([1000]);
});

test("open the other queries while one does not answer", async () => {
    // leave one without an answer, and answer the other
    const { simulation, tab } = testWorld();
    const now = () => simulation.clock.now();
    const start = now();
    const silent = new Home(now);
    silent.isSilent = true;
    const home = new Home(now);
    const retry = new QueryRetry({ clock: tab.clock, network: tab.network, random: LONGEST });
    const page = new AbortController();
    onTestFinished(() => page.abort());
    const elapsed = () => now() - start;
    const never = addTo(retry, silent, elapsed, page.signal);
    const answers = addTo(retry, home, elapsed, page.signal);
    await simulation.sleep(30_000);

    // expect the other after the first opening's wait and one more, and one opening of the silent
    expect({ never, answers, openings: silent.openings.length }).toEqual({
        never: [],
        answers: [4000],
        openings: 1,
    });
});

test("open a query again after a fault beside one the person may not read", async () => {
    // refuse one query for good, until its waits are long
    const { simulation, tab } = testWorld();
    const denied = new Home(() => 0);
    denied.refusal = Failure.http("FORBIDDEN", "refused");
    const home = new Home(() => 0);
    const Titles = (properties: { readonly of: Home }) => {
        const titles = useQuery(() => properties.of.query());

        return <>{titles().join(", ")}</>;
    };
    const { container } = render(
        () => (
            <MountRoot mount={testMount(null)}>
                <Errored fallback={(error) => <p>{Failure.of(error()).code}</p>}>
                    <Loading fallback={null}>
                        <Titles of={denied} />
                    </Loading>
                </Errored>
                <Loading fallback={null}>
                    <Titles of={home} />
                </Loading>
            </MountRoot>
        ),
        { environment: tab },
    );
    await simulation.sleep(40_000);
    const before = container.textContent;

    // fail the other for 2 s
    home.refuse(FAULT);
    await simulation.sleep(2000);
    home.refusal = undefined;
    home.titles = ["Bread"];
    await simulation.sleep(7000);
    expect([before, container.textContent]).toEqual(["FORBIDDENApples", "FORBIDDENBread"]);
});

test("open as many queries again as one while the refusal stays", async () => {
    // fail one query, and a page of them
    const tries: (readonly number[])[] = [];
    const answers: number[] = [];
    for (const count of [1, 40]) {
        const { simulation, tab } = testWorld();
        const start = simulation.clock.now();
        const home = new Home(() => simulation.clock.now() - start);
        home.refusal = FAULT;
        const retry = new QueryRetry({ clock: tab.clock, network: tab.network, random: LONGEST });
        const stopping = new AbortController();
        onTestFinished(() => stopping.abort());
        const answered: number[] = [];
        for (let index = 0; index < count; index += 1) {
            retry.add(
                home.query(),
                FAULT,
                {
                    answer: () => void answered.push(index),
                    fail: () => undefined,
                    hasValue: () => true,
                },
                stopping.signal,
            );
        }
        await simulation.sleep(60_000);
        tries.push([...home.openings]);

        // answer them all at the next try
        home.refusal = undefined;
        await simulation.sleep(5000);
        answers.push(answered.length, home.openings.length - nth(tries, tries.length - 1).length);
    }

    // expect the same tries for both, then one opening for each query
    const expected = [1000, 3000, 7000, 15_000, 31_000];
    expect({ tries, answers }).toEqual({ tries: [expected, expected], answers: [1, 1, 40, 40] });
});
