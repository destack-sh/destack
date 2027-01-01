import { principal } from "@destack/access";
import { space } from "@destack/account/object";
import { Failure } from "@destack/error";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, ObjectConnectionState } from "@destack/object";
import { ObjectQuery, Observable, Subscription } from "@destack/object/client";
import { waitAborted } from "@destack/environment";
import { expect, test } from "@destack/test";
import type { ViewErroredProperties } from "../declare/view.ts";
import { Boundary } from "../page/boundary.ts";
import { MountRoot } from "../page/mount.ts";
import type { JSX } from "../solid/component.ts";
import { Loading } from "../solid/loading.ts";
import { testWorld } from "../test/browser.ts";
import { render } from "../test/dom.ts";
import { testMount } from "../test/frame.ts";
import { createMemo } from "../solid/reactive.ts";
import { LiveContext } from "./live.ts";
import { useQuery } from "./query.ts";

/** A card in a space. */
const card = defineObject({
    name: "card",
    plural: "cards",
    title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
    scope: space,
    fields: { owner: field.reference(principal.user).caller(), title: field.string() },
});

/** The state of a failing home. */
const FAILING: ObjectConnectionState = {
    status: "failing",
    failures: {
        [card.publication]: Failure.http("INTERNAL_SERVER_ERROR", "the cards are broken"),
    },
};

/** Draw a failure with whether it offers a retry. */
function Refusal(properties: ViewErroredProperties): JSX.Element {
    return (
        <p>
            {properties.failure.reason} {properties.retry === null ? "none" : "retry"}
        </p>
    );
}

/** Show the titles of a home in a state. */
function openTitles(state: ObjectConnectionState) {
    const { simulation, tab } = testWorld();
    const connection = new Observable<ObjectConnectionState>(state);
    const answer = Promise.withResolvers<void>();
    const open = () =>
        Subscription.from<readonly string[]>({
            ready: answer.promise,
            read: async () => await Promise.resolve(["Apples"]),
            latest: () => undefined,
            async *watch(signal) {
                await answer.promise;
                const position = { log: "cards", epoch: "0", sequence: 0 };
                yield { value: ["Apples"], position, isComplete: true };
                await waitAborted(signal);
            },
            close: async () => {},
        });
    const Titles = () => {
        const titles = useQuery(() => ObjectQuery.of(card, {}, connection, open));

        return (
            <p>
                {titles().join(", ")} {titles.status()}
            </p>
        );
    };
    const { container } = render(
        () => (
            <MountRoot mount={testMount(null)}>
                <Boundary ungranted="show" fallback={Refusal}>
                    <Loading fallback={<p>Loading</p>}>
                        <Titles />
                    </Loading>
                </Boundary>
            </MountRoot>
        ),
        { environment: tab },
    );

    return { simulation, connection, answer, shown: () => container.textContent };
}

test("show rows of a failing home", async () => {
    // show the titles, then fail and recover their home
    const { simulation, connection, answer, shown } = openTitles(ObjectConnectionState.online);
    answer.resolve();
    await expect.poll(shown).toBe("Apples complete");
    connection.set(FAILING);
    await simulation.sleep(100);
    const failed = shown();
    connection.set(ObjectConnectionState.online);
    await simulation.sleep(100);
    expect([failed, shown()]).toEqual(["Apples failed", "Apples complete"]);
});

test("show rows of a refusing home", async () => {
    // show the titles, then refuse the page's version
    const { simulation, connection, answer, shown } = openTitles(ObjectConnectionState.online);
    answer.resolve();
    await expect.poll(shown).toBe("Apples complete");
    const refuse = (code: "NOT_IMPLEMENTED" | "FORBIDDEN") =>
        connection.set(ObjectConnectionState.offline(Failure.error(Failure.http(code, "refused"))));
    refuse("NOT_IMPLEMENTED");
    await simulation.sleep(100);
    const refused = shown();

    // hide them once the person has no access
    refuse("FORBIDDEN");
    await simulation.sleep(100);
    expect([refused, shown()]).toEqual(["Apples failed", "FORBIDDEN retry"]);
});

test("recover a failed first read", async () => {
    // fail the home before its first answer
    const { connection, answer, shown } = openTitles(FAILING);
    await expect.poll(shown).toBe("HOME_UNAVAILABLE none");

    // answer once it recovers
    connection.set(ObjectConnectionState.online);
    answer.resolve();
    await expect.poll(shown).toBe("Apples complete");
});

test("complete with the rows", async () => {
    // follow a query without rows, then with them once complete
    const answer = Promise.withResolvers<void>();
    const connection = new Observable<ObjectConnectionState>(ObjectConnectionState.online);
    const open = () =>
        Subscription.from<readonly string[]>({
            ready: answer.promise,
            read: async () => await Promise.resolve(["Apples"]),
            latest: () => undefined,
            async *watch(signal) {
                const position = { log: "cards", epoch: "0", sequence: 0 };
                yield { value: [], position, isComplete: false };
                await answer.promise;
                yield { value: ["Apples"], position, isComplete: true };
                await waitAborted(signal);
            },
            close: async () => {},
        });
    const shown: unknown[] = [];
    const Titles = () => {
        const titles = useQuery(() => ObjectQuery.of(card, {}, connection, open));
        const text = createMemo(() => {
            shown.push([titles(), titles.status()]);

            return `${titles().join(", ")} ${titles.status()}`;
        });

        return <p>{text()}</p>;
    };
    const { container } = render(
        () => (
            <MountRoot mount={testMount(null)}>
                <Loading fallback={<p>Loading</p>}>
                    <Titles />
                </Loading>
            </MountRoot>
        ),
        { environment: testWorld().tab },
    );
    await expect.poll(() => container.textContent).toBe(" pending");

    // expect the rows and the status in one update
    answer.resolve();
    await expect.poll(() => container.textContent).toBe("Apples complete");
    expect(shown).toEqual([
        [[], "pending"],
        [["Apples"], "complete"],
    ]);
});

test("stop a preview's query once complete", async () => {
    // follow a query without rows, then with them once complete
    const answer = Promise.withResolvers<void>();
    const stopped = Promise.withResolvers<void>();
    const connection = new Observable<ObjectConnectionState>(ObjectConnectionState.online);
    const open = () =>
        Subscription.from<readonly string[]>({
            ready: answer.promise,
            read: async () => await Promise.resolve(["Apples"]),
            latest: () => undefined,
            async *watch(signal) {
                const position = { log: "cards", epoch: "0", sequence: 0 };
                yield { value: ["Pears"], position, isComplete: false };
                await answer.promise;
                yield { value: ["Apples"], position, isComplete: true };
                await waitAborted(signal);
            },
            close: async () => {
                await Promise.resolve();
                stopped.resolve();
            },
        });
    const Titles = () => {
        const titles = useQuery(() => ObjectQuery.of(card, {}, connection, open));

        return <p>{`${titles().join(", ")} ${titles.status()}`}</p>;
    };
    const { container } = render(
        () => (
            <MountRoot mount={testMount(null)}>
                <LiveContext value={false}>
                    <Loading fallback={<p>Loading</p>}>
                        <Titles />
                    </Loading>
                </LiveContext>
            </MountRoot>
        ),
        { environment: testWorld().tab },
    );
    await expect.poll(() => container.textContent).toBe("Pears pending");

    // expect the rows to stay once the query ends
    answer.resolve();
    await stopped.promise;
    expect(container.textContent).toBe("Apples complete");
});

test("follow a failed query again on retry", async () => {
    // fail the first follow
    const { tab } = testWorld();
    const connection = new Observable<ObjectConnectionState>(ObjectConnectionState.online);
    const retries: ViewErroredProperties["retry"][] = [];
    let follows = 0;
    const open = () =>
        Subscription.from<readonly string[]>({
            ready: Promise.resolve(),
            read: async () => await Promise.resolve([]),
            latest: () => undefined,
            async *watch(signal) {
                follows += 1;
                if (follows === 1) {
                    throw Failure.error(Failure.http("INTERNAL_SERVER_ERROR", "broken"));
                }
                const position = { log: "cards", epoch: "0", sequence: 0 };
                yield { value: ["Apples"], position, isComplete: true };
                await waitAborted(signal);
            },
            close: async () => {},
        });
    const Titles = () => {
        const titles = useQuery(() => ObjectQuery.of(card, {}, connection, open));

        return <p>{titles().join(", ")}</p>;
    };
    const Retry = (properties: ViewErroredProperties) => {
        retries.push(properties.retry);

        return <p>failed</p>;
    };
    const { container } = render(
        () => (
            <MountRoot mount={testMount(null)}>
                <Boundary ungranted="show" fallback={Retry}>
                    <Loading fallback={<p>Loading</p>}>
                        <Titles />
                    </Loading>
                </Boundary>
            </MountRoot>
        ),
        { environment: tab },
    );
    await expect.poll(() => container.textContent).toBe("failed");

    // follow once more
    retries.at(-1)?.();
    await expect.poll(() => container.textContent).toBe("Apples");
    expect(follows).toBe(2);
});
