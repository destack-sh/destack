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
} from "../solid/reactive.ts";
import { useClient, useQuery } from "./query.ts";

/** How often a writer moves its presence at most, five times a second for a moving cursor. */
const MOVE_INTERVAL = 200;

/** How long a person goes without a key before they stop typing, a pause between words. */
const TYPING_PAUSE = 2000;

/** How active each status is, the most active of a person's views showing. */
const ACTIVITY: Readonly<Record<PresenceStatus, number>> = {
    idle: 0,
    viewing: 1,
    editing: 2,
    typing: 3,
};

/** A stored presence. */
type PresenceRow = FindResult<typeof presence, typeof presence>;

/** What a present person does. */
export type PresenceStatus = (typeof PRESENCE_STATES)[number];

/** Where a person is on an object, as their writer shows it to the others on it. */
export interface Presence {
    /** What the person does. */
    readonly status: PresenceStatus;
    /** The shared values of the person's place, by place key. */
    readonly place: PresencePlace;
}

/** A person on an object, as the most active of their views on it shows them. */
export interface PersonPresence {
    /** The person. */
    readonly principal: ObjectReference;
    /** What the person does. */
    readonly status: PresenceStatus;
    /** The person's place, giving the values others see, such as their selection or pointer. */
    readonly place: Place;
}

/** Read the people on an object besides the person, each once, by their most active view. */
export function usePresences(
    object: Accessor<ObjectReference>,
): Accessor<readonly PersonPresence[]> {
    // read the presences on the object
    const client = useClient({ presence }, { scope: () => object().scope });
    const view = useView();
    const rows = useQuery(() => {
        const { packageId, type, id } = object();

        return client.presence.findMany({ where: { parent: { packageId, type, id } } });
    });

    return createMemo(() => peopleOf(rows(), view().user.id), { equals: isSamePeople });
}

/** Read the people on each object of a type besides the person, by the object's identifier. */
export function usePresencesOf(
    type: ObjectType,
): Accessor<ReadonlyMap<string, readonly PersonPresence[]>> {
    // read the presences on the type's objects
    const client = useClient({ presence });
    const view = useView();
    const { packageId, type: name } = type.typeReference;
    const rows = type.attaches(presence)
        ? useQuery(() => client.presence.findMany({ where: { parent: { packageId, type: name } } }))
        : () => [];

    return createMemo(() => {
        // group them by object
        const me = view().user.id;
        const objects = Map.groupBy(rows(), (row) => row.parent.id);

        return new Map([...objects].map(([id, each]) => [id, peopleOf(each, me)]));
    });
}

/** List the people of presences besides one person, each by their most active view. */
function peopleOf(
    rows: readonly Pick<PresenceRow, "principal" | "status" | "place">[],
    me: string,
): readonly PersonPresence[] {
    const people = new Map<string, PersonPresence>();
    for (const { principal, status, place } of rows) {
        const known = people.get(principal.id);
        const isMoreActive = known === undefined || ACTIVITY[status] > ACTIVITY[known.status];
        if (principal.id !== me && isMoreActive) {
            people.set(principal.id, { principal, status, place: Place.of(place) });
        }
    }

    return [...people.values()];
}

/** Check whether two lists of people show the same people, statuses and places. */
function isSamePeople(one: readonly PersonPresence[], other: readonly PersonPresence[]): boolean {
    // compare each person's identity, status and shared values in order
    const key = (people: readonly PersonPresence[]) =>
        JSON.stringify(people.map((each) => [each.principal.id, each.status, each.place]));

    return key(one) === key(other);
}

/** Show the person on an object while the current scope lives, moving at most every interval. */
export function followPresence(object: ObjectReference, state: Accessor<Presence>): void {
    // write the presence in the object's scope
    const client = useClient({ presence }, { scope: () => object.scope });
    const { clock } = useEnvironment();
    let latest: Presence | undefined;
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
        if (next !== undefined && key !== sent) {
            sent = key;
            const { packageId, type, id } = object;
            shown = client.presence.set({ parent: { packageId, type, id }, ...next });
            handle = clock.setTimeout(send, MOVE_INTERVAL);
        }
    };

    // follow the state, sending at once outside an interval
    createEffect(state, (next) => {
        latest = next;
        if (handle === undefined) {
            send();
        }
    });

    // leave the object
    onCleanup(() => {
        clock.clearTimeout(handle);

        // skip a refused set, which the client already shows
        shown?.then(
            (row) => {
                void client.presence.delete({ id: row.id });
            },
            () => undefined,
        );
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
        (): Presence => {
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
