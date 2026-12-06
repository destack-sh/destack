import { principal } from "@destack/access";
import { schema } from "@destack/schema";
import type { Setting, SettingPlacement, SettingResolution } from "@destack/setting";
import { deviceSetting, setting, SettingValue } from "@destack/setting/object";
import type { ObjectQuery, ObjectReplica, Submission } from "@destack/object/client";
import { type Accessor, createMemo, onCleanup } from "solid-js";
import type { ViewContext } from "../declare/context.ts";
import { useView } from "../page/context.ts";
import { ViewError } from "../error/error.ts";
import { firstOnServer, useClient } from "./query.ts";
import { useReplica } from "./replica.ts";

/** A setting where the page stands: its value, and how to place another. */
export type SettingState<Value extends schema.Schema> = readonly [
    value: Accessor<schema.Infer<Value> | undefined>,
    set: (
        value: schema.Infer<Value>,
        place?: Omit<SettingPlacement, "scope"> | "device",
    ) => Submission<unknown>,
];

/** Follow a person's or a space's setting where the page stands, the device's value first. */
export function useSetting<Value extends schema.Schema>(
    declared: Setting<Value>,
): SettingState<Value> {
    // refuse a device's setting, which only the device itself reads
    const kind = declared.definition.scope;
    if (kind === "device") {
        throw ViewError.of(
            "SETTING_SCOPE_INVALID",
            `setting '${declared.definition.name}' is invalid: device settings unsupported by useSetting`,
        );
    }

    // resolve a visitor's user setting from its default, as only a person keeps settings, else follow it
    const view = useView();
    const isVisiting = createMemo(() => kind === "user" && !principal.user.is(view().user));
    const state = createMemo(() =>
        isVisiting() ? visiting(declared, view) : following(declared, kind, view),
    );

    return [() => state()[0](), (value, place) => state()[1](value, place)];
}

/** Follow a person's or a space's setting on its scope's replica, the device's value first. */
function following<Value extends schema.Schema>(
    declared: Setting<Value>,
    kind: "user" | "space",
    view: Accessor<ViewContext>,
): SettingState<Value> {
    // select the page's installation in the person's scope with their space, or in the space
    const placement = createMemo(() => {
        // read the scope from the view's context, and the device where it has one
        const context = view();
        const space = schema.identifier("space").parse(context.space);
        const installation = schema.identifier("installation").parse(context.installation);
        const selection =
            kind === "user"
                ? { scope: context.user.id, space, installation }
                : { scope: space, installation };
        const device =
            context.device === undefined
                ? {}
                : { device: schema.identifier("device").parse(context.device) };

        return { selection, at: { scope: selection.scope, ...device } };
    });
    const scope = () => placement().selection.scope;

    // resolve the setting once its replica opens, then after each change in its chain or on the device
    const replica = useReplica(setting, { scope });
    const value = createMemo(() => {
        // stop following once the placement changes or the component goes, the first value alone on the server
        const { selection, at } = placement();
        const stopping = new AbortController();
        onCleanup(() => stopping.abort());

        return firstOnServer(
            follow(
                replica().replica,
                (opened) => SettingValue.query(opened, declared, selection, at),
                stopping.signal,
            ),
        );
    });

    // place a value in the setting's scope, or on the page's device
    const client = useClient({ setting, deviceSetting }, { scope });
    const set: SettingState<Value>[1] = (next, place = {}) =>
        place === "device"
            ? client.deviceSetting.set(declared.deviceWrite(next))
            : client.setting.set(declared.write(next, place));

    return [value, set];
}

/** Resolve a user setting for a visitor, who keeps no settings: its default, which none may set. */
function visiting<Value extends schema.Schema>(
    declared: Setting<Value>,
    view: Accessor<ViewContext>,
): SettingState<Value> {
    // resolve the default for the page's installation in its space, without a scope
    const value = createMemo(() => {
        // read the page's space and installation
        const context = view();
        const space = schema.identifier("space").parse(context.space);
        const installation = schema.identifier("installation").parse(context.installation);

        return declared.resolve({ scope: null, space, installation }, [], []).value;
    });

    // refuse a visitor's change, as no scope keeps it
    const set = () => {
        throw ViewError.of(
            "SETTING_SCOPE_INVALID",
            `setting '${declared.definition.name}' is invalid: a visitor keeps no settings`,
        );
    };

    return [value, set];
}

/** Follow a setting's values on its scope's replica, once it opens, until the signal aborts. */
async function* follow<Value>(
    replica: Promise<ObjectReplica>,
    query: (replica: ObjectReplica) => ObjectQuery<SettingResolution<Value>>,
    signal: AbortSignal,
): AsyncGenerator<Value | undefined> {
    // yield each resolution, closing the query as the follow ends
    const live = query(await replica).subscribe();
    try {
        for await (const resolution of live.watch(signal)) {
            yield resolution.value;
        }
    } finally {
        await live.close();
    }
}
