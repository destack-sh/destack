import { Failure } from "@destack/error";
import { TelemetryScope } from "@destack/telemetry";
import { Subscription } from "@destack/object/client";
import { ObjectReference } from "@destack/sync";
import { type Accessor, mapArray, untrack } from "solid-js";
import { ViewState } from "../declare/state.ts";
import { useEnvironment, useMount, type ViewMount } from "../page/context.ts";
import { usePageVisibility } from "../primitives/page-visibility.ts";
import { createEffect } from "../solid/effect.ts";
import { type LookupObject, useLookup, useObjects } from "./lookup.ts";
import { useActionContext } from "./query.ts";
import { openTypes } from "./replica.ts";

/**
 * Mark each unread object a route opens as read, by the method its type presents.
 *
 * Each opening marks an object once, so one a person marks unread while it is open stays unread.
 * One that something new makes unread meanwhile stays unread too, as the person may be away.
 */
export function markRead(objects: Accessor<readonly ObjectReference[]>): void {
    // follow the opened objects, each until the route leaves it
    const mounted = useMount();
    const isVisible = usePageVisibility();
    const context = useActionContext();
    const telemetry = TelemetryScope.of(import.meta.destack.package, useEnvironment().telemetry);
    const lookup = useLookup();
    const shown = useObjects(objects);
    const opened = mapArray(
        shown,
        (object) => {
            // decide once the person sees the page and the object is as its home has it
            const reference = untrack(() => referenceOf(object()));
            const seen = () => {
                const isSeen = isVisible() && lookup.isComplete(reference);

                return untrack(() => {
                    const { type, row } = object();

                    return isSeen
                        ? { type, row, isUnread: type.isUnread(row, context()) }
                        : undefined;
                });
            };

            // mark it once, recording a failure, which leaves the page as it is
            let isDone = false;
            createEffect(seen, (current) => {
                if (current !== undefined && !isDone) {
                    isDone = true;
                    if (current.isUnread) {
                        read(untrack(mounted), current).catch((error: unknown) => {
                            if (!Failure.isAbort(error)) {
                                ViewState.record(error, telemetry);
                            }
                        });
                    }
                }
            });
        },
        { keyed: (object) => ObjectReference.key(referenceOf(object)) },
    );
    createEffect(opened, () => undefined);
}

/** Reference an object a route opens. */
function referenceOf({ type, row }: LookupObject): ObjectReference {
    return type.reference(row.scope, row.id);
}

/** Mark an unread object as read, where the person may. */
async function read(mount: ViewMount, object: LookupObject): Promise<void> {
    // open the object's scope
    const { id, scope } = object.row;
    const reference = object.type.typeReference;
    const replica = await openTypes(mount, scope, [reference], mount.signal);
    const type = replica.$type(reference);

    // call the method the type presents, unless the person only reads the object
    const { unread } = type.presentation;
    if (unread !== undefined) {
        const { permission } = type.method(unread.read);
        const isPermitted = await Subscription.read(replica.$check(type, id, permission));
        if (isPermitted) {
            await replica.$call(type, unread.read, { id });
        }
    }
}
