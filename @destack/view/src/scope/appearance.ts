import { Contact, principal } from "@destack/access";
import { ObjectAppearance } from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { TelemetryScope } from "@destack/telemetry";
import { type Accessor, createMemo, useContext } from "solid-js";
import { createDeferred } from "../solid/reactive.ts";
import { createEffect } from "../solid/effect.ts";
import { ShellContext } from "../frame/shell.tsx";
import { useEnvironment, useMount } from "../page/context.ts";
import { useLocale } from "../page/locale.ts";
import { type LookupObject, type ObjectAccessor, useObjectAt, useObjects } from "./lookup.ts";
import { useActionContext } from "./query.ts";

/** Follow how the object at an email contact's address appears, null when none is there. */
export function useContactAppearance(contact: Contact): Accessor<ObjectAppearance | null> {
    // follow the object at the address
    const locale = useLocale();
    const context = useActionContext();
    const found = useObjectAt(() => contact.address);

    return createMemo(() => {
        const object = found();

        return object?.type.appearance(object.row, context(), locale()) ?? null;
    });
}

/** Follow how an object appears: through its type or the object titling it, else the shell's. */
export function useObjectAppearance(
    given: Accessor<ObjectReference>,
    name: Accessor<string | undefined> = () => undefined,
): ObjectAccessor<ObjectAppearance | undefined> & {
    /** The object where the view has the row, undefined where the shell answers. */
    readonly object: Accessor<LookupObject | undefined>;
} {
    // follow the object by its reference alone, as a subject's relation is no part of it
    const locale = useLocale();
    const context = useActionContext();
    const reference = createMemo(
        () => {
            const { packageId, type, scope, id } = given();

            return { packageId, type, scope, id };
        },
        { equals: (one, other) => ObjectReference.isSame(one, other) },
    );

    // read it in the view's own scopes on a page of its own or for a type the view opens
    const shell = useContext(ShellContext);
    const mount = useMount();
    const isContact = () => principal.contact.is(reference());
    const isOwn = () =>
        shell === null || mount().relations.objects.some((type) => type.isTypeOf(reference()));
    const found = useObjects(() => (isOwn() && !isContact() ? [reference()] : []));

    // follow the object that titles it, such as a tagging's tag
    const titleReference = createMemo(
        () => {
            const [object] = found();

            return object?.type.titleReference(object.row);
        },
        { equals: (one, other) => ObjectReference.isSame(one, other) },
    );
    const titling = useObjects(() => {
        const by = titleReference();

        return by === undefined || principal.contact.is(by) ? [] : [by];
    });

    // follow it through the shell otherwise, a contact without waiting
    const followed = createMemo(() => {
        if (shell === null || isOwn()) {
            return undefined;
        } else {
            const appearance = shell.appearance(reference());

            return isContact() ? createDeferred(appearance, { loadingValue: null }) : appearance;
        }
    });

    // read how it appears as its type presents it, as the object titling it does, or as the shell does
    const appearance = createMemo((): ObjectAppearance | null | undefined => {
        // read the object, the object titling it, and the shell's answer
        const [object] = found();
        const [titled] = titling();
        const by = titleReference();
        const shown = followed();

        // an email contact, by the title the shell has for its address, else by the given name
        if (isContact()) {
            const known = shown?.();
            const title = known?.isUntitled === false ? known.title : name();

            return ObjectAppearance.contact(Contact.read(reference().id), title);
        }
        // the shell's
        else if (shown !== undefined) {
            return shown();
        }
        // none the person can read
        else if (object === undefined) {
            return null;
        }
        // the object titling it
        else if (titled !== undefined) {
            return titled.type.appearance(titled.row, context(), locale());
        }
        // the email contact titling it
        else if (by !== undefined && principal.contact.is(by)) {
            return ObjectAppearance.contact(Contact.read(by.id));
        }
        // the object itself
        else if (object.type.titleReference(object.row) === undefined) {
            return object.type.appearance(object.row, context(), locale());
        }
        // none the person can read for the object titling it
        else {
            return null;
        }
    });

    // tell whether the homes of the object and the one titling it answered
    const isComplete = createMemo(() => found.isComplete() && titling.isComplete(), { lazy: true });

    // report an object the person cannot read, once per answer
    const { log } = TelemetryScope.of(import.meta.destack.package, useEnvironment().telemetry);
    createEffect(
        () => ({ isMissing: appearance() === null && isComplete(), missing: reference() }),
        {
            effect: ({ isMissing, missing }) => {
                if (isMissing) {
                    log.warn("destack.view.object.unavailable", {
                        "destack.object.type": missing.type,
                        "destack.object.id": missing.id,
                    });
                }
            },
            error: () => {
                // leave the failure to the reader, whose read throws it
            },
        },
    );

    // remember the appearance
    const shown = createMemo(() => appearance() ?? undefined, { lazy: true });

    return Object.assign(shown, { isComplete, object: () => found()[0] });
}
