import {
    type FindResult,
    type ObjectType,
    Place,
    presence,
    type PRESENCE_STATES,
    type PresencePlace,
} from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { useActions } from "../page/action.ts";
import { useEnvironment, useView } from "../page/context.ts";
import {
    type Accessor,
    createEffect,
    createMemo,
    createSignal,
    mapArray,
    onCleanup,
    untrack,
} from "../solid/reactive.ts";
import { type ScopeOptions, useClient, useQuery } from "./query.ts";
import { useReplica } from "./replica.ts";

/** The milliseconds between two moves of a presence at least, five a second for a moving cursor. */
export const PRESENCE_INTERVAL = 200;

/** How long a person goes without a key before they stop typing, a pause between words. */
const TYPING_PAUSE = 2000;

/** A stored presence. */
type PresenceRow = FindResult<typeof presence, typeof presence>;

/** What a present person does. */
export type PresenceStatus = (typeof PRESENCE_STATES)[number];

/** Where a person is on an object, as this view shows it to the others on it. */
export interface PresenceState {
    /** What the person does. */
    readonly status: PresenceStatus;
    /** The shared values of the person's place, by place key. */
    readonly place: PresencePlace;
}

/** A presence on an object: one view of a person on it, such as a tab. */
export interface Presence {
    /** The identifier. */
    readonly id: string;
    /** The person. */
    readonly principal: ObjectReference;
    /** What the person does. */
    readonly status: PresenceStatus;
    /** The person's place, giving the values others see, such as their selection or pointer. */
    readonly place: Place;
}

/** Read the presences on an object besides this view's, the person's others included. */
export function usePresences(object: Accessor<ObjectReference>): Accessor<readonly Presence[]> {
    // read the presences on the object
    const options = { scope: () => object().scope };
    const client = useClient({ presence }, options);
    const isOwn = useOwnPresence(options);
    const rows = useQuery(() => {
        const { packageId, type, id } = object();

        return client.presence.findMany({ where: { parent: { packageId, type, id } } });
    });

    return createMemo(
        () =>
            rows()
                .filter((row) => !isOwn(row))
                .map(presenceOf),
        { equals: isSame },
    );
}

/** Read the presences on each object of a type besides this view's, by the object's identifier. */
export function usePresencesOf(
    type: ObjectType,
): Accessor<ReadonlyMap<string, readonly Presence[]>> {
    // read the presences on the type's objects
    const client = useClient({ presence });
    const isOwn = useOwnPresence({});
    const { packageId, type: name } = type.typeReference;
    const rows = type.attaches(presence)
        ? useQuery(() => client.presence.findMany({ where: { parent: { packageId, type: name } } }))
        : () => [];

    // group them by object
    return createMemo(() => {
        const others = rows().filter((row) => !isOwn(row));
        const objects = Map.groupBy(others, (row) => row.parent.id);

        return new Map([...objects].map(([id, each]) => [id, each.map(presenceOf)]));
    });
}

/** Check stored presences for this view's own, by the person and the party it writes as. */
function useOwnPresence(options: ScopeOptions): (row: PresenceRow) => boolean {
    // read the party this view writes as
    const view = useView();
    const opened = useReplica(presence, options);
    const party = createMemo(async () => (await opened().replica).$party);

    return (row) => row.principal.id === view().user.id && row.party === party();
}

/** Read a stored presence's place. */
function presenceOf({ id, principal, status, place }: PresenceRow): Presence {
    return { id, principal, status, place: Place.of(place) };
}

/** Check whether two lists show the same presences, statuses and places in the same order. */
function isSame(one: readonly Presence[], other: readonly Presence[]): boolean {
    return JSON.stringify(one) === JSON.stringify(other);
}

/** Show the person on an object while the current scope lives, moving at most every interval. */
export function followPresence(object: ObjectReference, state: Accessor<PresenceState>): void {
    // write the presence in the object's scope, leaving a refusal to the replica's log,
    //  as the person asked for no change
    const opened = useReplica(presence, { scope: () => object.scope });
    const written = untrack(opened).replica.then((replica) => ({
        party: replica.$party,
        presences: replica.$collection(presence),
    }));
    written.catch(() => undefined);
    const { clock } = useEnvironment();
    const leaving = new AbortController();
    let latest: PresenceState | undefined;
    let sent = "";
    let handle: number | undefined;
    let shown: PromiseLike<{ readonly id: string }> | undefined;

    // send the latest presence, then wait an interval before the next
    const send = () => {
        // take the presence held since the last send
        handle = undefined;
        const next = latest;
        latest = undefined;

        // show a changed one, and hold the next sends for an interval
        const key = JSON.stringify(next);
        if (next !== undefined && key !== sent && !leaving.signal.aborted) {
            sent = key;
            const { packageId, type, id } = object;
            const parent = { packageId, type, id };
            shown = written.then(({ party, presences }) =>
                presences.set({ parent, party, ...next }),
            );

            // leave a scope that cannot open to the route's queries, which show why
            const settled = shown.then(
                () => undefined,
                () => undefined,
            );

            // wait for the home too, which takes a presence on a new object once it has the object
            handle = clock.setTimeout(() => void settled.then(send), PRESENCE_INTERVAL);
        }
    };

    // follow the state, sending at once outside an interval
    const show = (next: PresenceState) => {
        latest = next;
        if (handle === undefined) {
            send();
        }
    };
    createEffect(state, show);

    // show it again once a lost connection returns, whose home ended it meanwhile
    untrack(opened).replica.then(
        ({ $source: { connection } }) => {
            // follow nothing once the person left
            if (leaving.signal.aborted) {
                return;
            }

            // show the current state each time it is online again
            const stop = connection.listen(({ status }) => {
                if (status === "online" && shown !== undefined) {
                    sent = "";
                    show(untrack(state));
                }
            });
            leaving.signal.addEventListener("abort", stop, { once: true });
        },
        () => undefined,
    );

    // leave the object
    onCleanup(() => {
        clock.clearTimeout(handle);
        leaving.abort();

        // delete it, which its home did where the person lost access or it ended
        shown
            ?.then(async ({ id }) => {
                const { presences } = await written;
                await presences.delete({ id });
            })
            .then(undefined, () => undefined);
    });
}

/** Show the person on the objects a route shows, from where they are in it. */
export function followRoute(
    objects: Accessor<readonly ObjectReference[]>,
    route: () => Element | undefined,
): void {
    // follow the person's keys and the page's visibility
    const actions = useActions();
    const { clock } = useEnvironment();
    const [isTyping, setTyping] = createSignal(false, { ownedWrite: true });
    const [isHidden, setHidden] = createSignal(document.hidden, { ownedWrite: true });
    const stop = new AbortController();
    onCleanup(() => stop.abort());

    // type while keys come inside the route, until a pause
    let pause: number | undefined;
    document.addEventListener(
        "keydown",
        ({ target }) => {
            if (target instanceof Node && route()?.contains(target) === true) {
                clock.clearTimeout(pause);
                setTyping(true);
                pause = clock.setTimeout(() => setTyping(false), TYPING_PAUSE);
            }
        },
        { signal: stop.signal },
    );
    onCleanup(() => clock.clearTimeout(pause));

    // go idle while the page hides
    const hide = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", hide, { signal: stop.signal });

    // read the shared values of the places around an element inside the route
    const shared = (element: Element | null): PresencePlace => {
        const isInside = element !== null && route()?.contains(element) === true;

        return isInside ? Place.shared(actions.places(element)) : {};
    };

    // share the places at the person's focus and pointer
    const state = createMemo(
        (): PresenceState => {
            // read where the person last was, and what they do there
            const last = actions.last();
            const isInside = last !== null && route()?.contains(last) === true;
            const status = statusOf(isHidden(), isTyping(), isInside && isEditable(last));

            // let the focus win over the pointer
            const pointed = shared(actions.pointed());
            const focused = shared(last);

            return { status, place: { ...pointed, ...focused } };
        },
        { equals: (one, other) => JSON.stringify(one) === JSON.stringify(other) },
    );

    // show the person on each object, leaving those the route stops showing
    const followed = mapArray(objects, (object) => followPresence(object(), state), {
        keyed: (object) => ObjectReference.key(object),
    });
    createEffect(followed, () => undefined);
}

/** Read what a person does from the page's visibility, their keys and their focus. */
function statusOf(isHidden: boolean, isTyping: boolean, isEditing: boolean): PresenceStatus {
    // idle on a hidden page
    if (isHidden) {
        return "idle";
    }
    // typing while keys come
    else if (isTyping) {
        return "typing";
    }
    // editing in a field
    else if (isEditing) {
        return "editing";
    }
    // viewing otherwise
    else {
        return "viewing";
    }
}

/** Check whether an element takes text, as a field or an editor does. */
function isEditable(element: Element | null): boolean {
    return (
        element instanceof HTMLElement &&
        (element.isContentEditable ||
            element instanceof HTMLInputElement ||
            element instanceof HTMLTextAreaElement)
    );
}
