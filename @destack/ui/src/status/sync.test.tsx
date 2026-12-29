import { Failure } from "@destack/error";
import { ObjectConnectionState } from "@destack/object";
import { ObjectQuery, Observable, Subscription } from "@destack/object/client";
import { expect, test } from "@destack/test";
import { ActionRegistry, type JSX, Loading, useQuery, useStatuses } from "@destack/view";
import { MountRoot, render, testMount, testWorld } from "@destack/view/test";
import { note } from "../test/wiki.ts";
import { discardChange, SyncStatus } from "./sync.tsx";

/** A refused change's mutation id. */
const REFUSED = "019f7480-0000-7000-8000-000000000001";

test("offer dismiss only with the refusal a row gives", async () => {
    // handle dismissing on the page, as the sync status does
    const actions = new ActionRegistry();
    const dismissed: string[] = [];
    actions.handle(discardChange, { run: ({ values: { id } }) => void dismissed.push(id) });

    // list the page's actions, then run dismiss as a row does
    const listed = actions.actions(null).map(({ name }) => name);
    await actions.run(discardChange, null, { id: REFUSED });

    // expect nothing to dismiss on the page itself, and the row's refusal dismissed
    expect({ listed, dismissed }).toEqual({ listed: [], dismissed: [REFUSED] });
});

/** Write what the view's statuses show. */
function Statuses(): JSX.Element {
    const statuses = useStatuses();

    return <pre>{JSON.stringify(statuses.entries().map(({ content }) => content))}</pre>;
}

test("show a page whose rows are out of date as a status with its reason", async () => {
    // answer a query's titles once, then fail each follow of it
    const { simulation, tab } = testWorld();
    const connection = new Observable<ObjectConnectionState>(ObjectConnectionState.online);
    const failure = Failure.error(Failure.http("SERVICE_UNAVAILABLE", "notes are unavailable"));
    const position = { log: "notes", epoch: "0", sequence: 0 };
    const open = () =>
        Subscription.from<readonly string[]>({
            ready: Promise.resolve(),
            read: async () => await Promise.resolve(["Apples"]),
            latest: () => undefined,
            async *watch() {
                yield await Promise.resolve({ value: ["Apples"], position, isComplete: false });
                throw failure;
            },
            close: async () => {},
        });
    const Titles = () => {
        const titles = useQuery(() => ObjectQuery.of(note, {}, connection, open));

        return <p>{titles().join(", ")}</p>;
    };
    const { container } = render(
        () => (
            <MountRoot mount={testMount(null)}>
                <Loading fallback={null}>
                    <SyncStatus />
                    <Titles />
                    <Statuses />
                </Loading>
            </MountRoot>
        ),
        { environment: tab },
    );

    // wait until the fault lasts
    await simulation.sleep(15_000);
    const shown: unknown = JSON.parse(container.querySelector("pre")?.textContent ?? "");
    expect({ titles: container.querySelector("p")?.textContent, shown }).toEqual({
        titles: "Apples",
        shown: [
            {
                text: "Not up to date",
                icon: "triangle-exclamation-point",
                tone: "warning",
                rows: [
                    { text: "Could not load new changes", detail: "This comes back by itself." },
                ],
            },
        ],
    });
});
