import { principal } from "@destack/access";
import { present, schema } from "@destack/schema";
import type { Setting, SettingPlacement, SettingResolution, SettingSource } from "@destack/setting";
import { deviceSetting, setting, SettingValue } from "@destack/setting/object";
import {
    type ObjectCollection,
    type ObjectQuery,
    type ObjectReplica,
    Submission,
    Subscription,
} from "@destack/object/client";
import { type Accessor, createMemo, onCleanup } from "solid-js";
import { ViewContext } from "../declare/context.ts";
import { useMount, useView } from "../page/context.ts";
import { ViewError } from "../error/error.ts";
import { firstOnServer, useClient } from "./query.ts";
import { useReplica } from "./replica.ts";

/** A setting where the page stands: its value, how to place another, and where it applies. */
export type SettingState<Value extends schema.Schema> = readonly [
    value: Accessor<schema.Infer<Value>>,
    set: (
        value: schema.Infer<Value>,
        place?: Omit<SettingPlacement, "scope"> | "device",
    ) => Submission<unknown>,
    target: SettingTarget,
];

/** Where a setting's value applies: its default, everywhere, the space, an app or the device. */
export type SettingTargetKind = "default" | "everywhere" | "space" | "app" | "device";

/** Where a setting's value applies, and where a person may move it. */
export interface SettingTarget {
    /** Where the value applies now. */
    readonly current: Accessor<SettingTargetKind>;
    /** The targets a person may move the value to: everywhere, then each the setting permits. */
    readonly options: readonly Exclude<SettingTargetKind, "default" | "app">[];
    /** Move the value to a target, removing the person's value where it applied before. */
    readonly move: (target: Exclude<SettingTargetKind, "default" | "app">) => Promise<void>;
}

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

    // select the page's installation in the person's scope with their space, or in the space
    const view = useView();
    const placement = createMemo(() => {
        // read the scope from the view's context, and the device where it has one
        const context = view();
        const space = schema.identifier("space").parse(context.space);
        const installation = schema.identifier("installation").parse(context.installation);
        const selection =
            kind === "user"
                ? { scope: ViewContext.scope(context, "user"), space, installation }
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
    const mounted = useMount();
    const resolution = createMemo(() => {
        // resolve a visitor's user setting from its default
        const context = view();
        if (kind === "user" && !principal.user.is(context.user)) {
            const space = schema.identifier("space").parse(context.space);
            const installation = schema.identifier("installation").parse(context.installation);

            return declared.resolve({ scope: null, space, installation }, [], []);
        }

        // stop following once the placement changes or the component goes
        const { selection, at } = placement();
        const stopping = new AbortController();
        onCleanup(() => stopping.abort());

        return firstOnServer(
            follow(
                replica().replica,
                (opened) => SettingValue.query(opened, declared, selection, at),
                stopping.signal,
            ),
            mounted,
            { kind: "setting", name: declared.definition.name },
        );
    });

    // read the value, and the source deciding it
    const value = () => resolution().value;
    const source = () => present(resolution().sources[0], "the source of a resolved setting");

    // call the page's device, which alone stores its own values, through the scope's replica
    const onDevice = <Result>(
        call: (settings: ObjectCollection<typeof deviceSetting>) => Submission<Result>,
    ): Submission<Result> => {
        // refuse a page without a device
        const { at } = placement();
        if (at.device === undefined) {
            throw ViewError.of(
                "SETTING_SCOPE_INVALID",
                `setting '${declared.definition.name}' is invalid: the page has no device`,
            );
        }

        // submit once the replica opens, keeping the call's prediction apart from its answer
        const called = replica().replica.then((opened) => ({
            submission: call(opened.$collection(deviceSetting)),
        }));

        return new Submission(
            called.then(({ submission }) => submission.predicted),
            called.then(async ({ submission }) => await submission),
        );
    };

    // place a value in the setting's scope, or on the page's device
    const client = useClient({ setting }, { scope });
    const set: SettingState<Value>[1] = (next, place = {}) =>
        place === "device"
            ? onDevice((settings) => settings.set(declared.deviceWrite(next)))
            : client.setting.set(declared.write(next, place));

    // offer everywhere, then the space, and the device where the page has one, as the setting permits
    const { overrides } = declared.definition;
    const target: SettingTarget = {
        current: () => SETTING_TARGETS.of(source(), scope()),
        get options() {
            const { at } = placement();

            return (["everywhere", "space", "device"] as const).filter(
                (each) =>
                    each === "everywhere" ||
                    (overrides.some((override) => override === each) &&
                        (each !== "device" || at.device !== undefined)),
            );
        },
        async move(next) {
            // leave a value that applies at the target already
            const before = source();
            const was = SETTING_TARGETS.of(before, scope());
            if (was === next) {
                return;
            }

            // place the value at the target, then remove the value placed before, each once queued
            const { space } = placement().selection;
            const place =
                next === "device"
                    ? "device"
                    : next === "space"
                      ? { space: present(space, "the page's space") }
                      : {};
            await set(value(), place).predicted;
            if (before.kind === "device") {
                await onDevice((settings) => settings.delete({ id: before.id })).predicted;
            } else if (before.kind === "value" && was !== "default") {
                await client.setting.delete({ id: before.id }).predicted;
            }
        },
    };

    return [value, set, target];
}

/** Read where a source's value applies. */
const SETTING_TARGETS = {
    of(source: SettingSource, scope: string): SettingTargetKind {
        // the default or an enclosing scope's recommendation, the device, an app's, the space's, else everywhere
        if (source.kind === "default" || (source.kind === "value" && source.scope !== scope)) {
            return "default";
        } else if (source.kind === "device") {
            return "device";
        } else if (source.kind === "invalid") {
            throw new TypeError(
                "a resolved setting is invalid: its deciding value is one it skips",
            );
        } else if (source.package !== undefined || source.installation !== undefined) {
            return "app";
        } else if (source.space !== undefined) {
            return "space";
        }

        return "everywhere";
    },
};

/** Follow a setting's values on its scope's replica, once it opens, until the signal aborts. */
async function* follow<Value>(
    replica: Promise<ObjectReplica>,
    query: (replica: ObjectReplica) => ObjectQuery<SettingResolution<Value>>,
    signal: AbortSignal,
): AsyncGenerator<SettingResolution<Value>> {
    // yield each resolution, closing the query as the follow ends
    const live = query(await replica).subscribe();
    try {
        yield* Subscription.values(live, signal);
    } finally {
        await live.close();
    }
}
