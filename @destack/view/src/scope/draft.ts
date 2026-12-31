import { draft } from "@destack/object";
import { JsonValue, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { useEnvironment, useView } from "../page/context.ts";
import { type Accessor, createSignal, onCleanup, until, untrack } from "../solid/reactive.ts";
import { makePageLeave } from "../location/leave.ts";
import { useClient, useQuery } from "./query.ts";

/**
 * How long a draft waits after the latest change before its write.
 *
 * A write is durable and synced: once every 2 s of typing, 300 in 10 minutes.
 */
const WRITE_DELAY = 2000;

/** What a draft is on. */
export interface DraftTarget {
    /** The object, the container for a new object. */
    readonly object: ObjectReference;
    /** What the draft writes on the object, such as `comment` or `title`. */
    readonly field: string;
}

/** What a person wrote and did not send yet. */
export interface DraftState<Value> {
    /** Read the draft, undefined without one. */
    readonly value: () => Value | undefined;
    /** Write the draft, undefined deletes it. */
    readonly set: (value: Value | undefined) => void;
}

/** A change of a draft. */
interface DraftChange<Value> {
    /** What the draft is on. */
    readonly target: DraftTarget;
    /** The value, undefined deletes the draft. */
    readonly value: Value | undefined;
}

/** Create a draft that lives as long as the page, empty without a value. */
export function createDraft<Value>(initial?: Exclude<Value, Function>): DraftState<Value> {
    const [value, setValue] = createSignal<Value | undefined>(initial, { ownedWrite: true });

    return { value, set: (next) => void setValue(() => next) };
}

/**
 * Follow the person's draft on an object, on all their devices.
 *
 * A value is written once the person pauses, and a draft is deleted at once.
 * A change that fails stays shown, and is written again with the next one.
 * A stored value of another shape reads as none.
 */
export function useDraft<Value>(
    target: Accessor<DraftTarget>,
    shape: schema.Schema<Value>,
): DraftState<Value> {
    // follow the draft in the person's own scope
    const view = useView();
    const client = useClient({ draft }, { scope: () => view().user.id });
    const where = ({ object, field }: DraftTarget) => ({
        installation: view().installation.id,
        object,
        field,
    });
    const found = useQuery(() => client.draft.findFirst({ where: where(target()) }));
    const stored = () => shape.safeParse(found()?.value).data;

    // show the last change until the query has it
    const { clock } = useEnvironment();
    const [last, setLast] = createSignal<DraftChange<Value> | undefined>(undefined, {
        ownedWrite: true,
    });
    let next: DraftChange<Value> | undefined;
    let handle: number | undefined;
    let release: (() => void) | undefined;

    // wait until the query has a change, or a later one from elsewhere
    const closing = new AbortController();
    const settle = async (on: DraftTarget, value: JsonValue | undefined, signal: AbortSignal) => {
        let before: { readonly row: unknown } | undefined;
        const isSettled = () => {
            const row = found();
            before ??= { row };

            return (
                !isSame(target(), on) || row !== before.row || JsonValue.equals(row?.value, value)
            );
        };
        await until(isSettled, { signal }).catch((error: unknown) => {
            if (!signal.aborted) {
                throw error;
            }
        });
    };

    // write a change after the one before
    let writing = Promise.resolve();
    const apply = async ({ target: on, value }: DraftChange<Value>) => {
        // write the value, or delete the draft without one
        const json = value === undefined ? undefined : schema.json().parse(value);
        const submission =
            json === undefined
                ? client.draft.deleteMany({ where: where(on) })
                : client.draft.set({ ...where(on), value: json });

        // stop waiting for the query with a write that fails
        const failing = new AbortController();
        const signal = AbortSignal.any([closing.signal, failing.signal]);
        const written = submission.predicted.catch((error: unknown) => {
            failing.abort();
            throw error;
        });
        await Promise.all([written, settle(on, json, signal)]);
    };
    const write = () => {
        // read the change, none since the last write
        clock.clearTimeout(handle);
        const change = next;
        next = undefined;
        if (change === undefined) {
            return;
        }

        // show the draft again, or retain a change that failed for the next write
        writing = writing
            .then(async () => await apply(change))
            .then(
                () => void setLast((latest) => (latest === change ? undefined : latest)),
                (error: unknown) => {
                    next ??= change;
                    globalThis.reportError(error);
                },
            )
            .then(() => {
                // let the page leave once nothing is unwritten, or the component is gone
                if (next === undefined || closing.signal.aborted) {
                    release?.();
                    release = undefined;
                }
            });
    };
    onCleanup(() => {
        closing.abort();
        write();
    });

    return {
        value: () => {
            const change = last();

            return change !== undefined && isSame(change.target, target())
                ? change.value
                : stored();
        },
        set: (value) => {
            // write the change of another draft first
            const on = untrack(target);
            if (next !== undefined && !isSame(next.target, on)) {
                write();
            }

            // ask the person before the page leaves until the change is written
            next = { target: on, value };
            setLast(next);
            release ??= makePageLeave();

            // delete at once, and write once the person pauses
            clock.clearTimeout(handle);
            if (value === undefined) {
                write();
            } else {
                handle = clock.setTimeout(write, WRITE_DELAY);
            }
        },
    };
}

/** Report whether two drafts are the same. */
function isSame(one: DraftTarget, other: DraftTarget): boolean {
    return one.field === other.field && ObjectReference.isSame(one.object, other.object);
}
