import { Contact, principal } from "@destack/access";
import { ObjectAppearance } from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { TelemetryScope } from "@destack/telemetry";
import { type Accessor, createMemo, useContext } from "solid-js";
import { createEffect } from "../solid/effect.ts";
import { ShellContext } from "../frame/shell.tsx";
import { useEnvironment, useMount } from "../page/context.ts";
import { useLocale } from "../page/locale.ts";
import { useObject } from "./lookup.ts";
import { useActionContext } from "./query.ts";

/** Follow how an object appears: through its type or the object titling it, else the shell's. */
export function useObjectAppearance(
    given: Accessor<ObjectReference>,
): Accessor<ObjectAppearance | undefined> {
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
        shell === null ||
        mount().relations.objects.some(
            (type) => type.package.id === reference().packageId && type.name === reference().type,
        );
    const found = useObject(() => (isOwn() && !isContact() ? reference() : undefined));

    // follow the object that titles it, such as a tagging's tag
    const titling = useObject(() => {
        const object = found();
        const field = object?.type.titledBy;

        return object === undefined || field === undefined
            ? undefined
            : ObjectReference.parse(object.row[field]);
    });

    // follow it through the shell otherwise
    const followed = createMemo(() =>
        shell === null || isOwn() || isContact() ? undefined : shell.appearance(reference()),
    );

    // read how it appears as its type presents it, as the object titling it does, or as the shell does
    const appearance = createMemo((): ObjectAppearance | null | undefined => {
        // read the object, the object titling it, and the shell's answer
        const object = found();
        const titled = titling();
        const shown = followed();

        // an email contact
        if (isContact()) {
            return ObjectAppearance.contact(Contact.read(reference().id));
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
        // the object itself
        else if (object.type.titledBy === undefined) {
            return object.type.appearance(object.row, context(), locale());
        }
        // none the person can read for the object titling it
        else {
            return null;
        }
    });

    // report an object the person cannot read, once per answer
    const { log } = TelemetryScope.of(import.meta.destack.package, useEnvironment().telemetry);
    createEffect(
        () => ({ shown: appearance(), missing: reference() }),
        ({ shown, missing }) => {
            if (shown === null) {
                log.warn("destack.view.object.unavailable", {
                    "destack.object.type": missing.type,
                    "destack.object.id": missing.id,
                });
            }
        },
    );

    return () => appearance() ?? undefined;
}
