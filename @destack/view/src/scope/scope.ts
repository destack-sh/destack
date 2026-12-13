import { principal } from "@destack/access";
import { present, schema } from "@destack/schema";
import {
    type Setting,
    type SettingPlacement,
    type SettingResolution,
    SettingSource,
    type SettingTargetKind,
} from "@destack/setting";
import { deviceSetting, setting, SettingValue } from "@destack/setting/object";
import {
    type ObjectCollection,
    type ObjectQuery,
    type ObjectReplica,
    Submission,
    Subscription,
} from "@destack/object/client";
import { type Accessor, createMemo, onCleanup, untrack } from "solid-js";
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

export type { SettingTargetKind } from "@destack/setting";

/** Where a setting's value applies, and where a person may move it. */
export interface SettingTarget {
    /** Where the value applies now. */
    readonly current: Accessor<SettingTargetKind>;
    /** The targets a person may move the value to: everywhere, then each the setting permits. */
    readonly options: readonly Exclude<SettingTargetKind, "default" | "app">[];
    /** Move the value to a target, removing the person's value where it applied before. */
    readonly move: (target: Exclude<SettingTargetKind, "default" | "app">) => Promise<void>;
}

/** Follow a person, space or device setting for the page or a package. */
export function useSetting<Value extends schema.Schema>(
    declared: Setting<Value>,
    placed: Pick<SettingPlacement, "package"> = {},
): SettingState<Value> {
    // refuse a device's setting on a page without a device
    const kind = declared.definition.scope;
    const view = useView();
    if (kind === "device" && untrack(view).device === undefined) {
        throw ViewError.of(
            "SETTING_SCOPE_INVALID",
            `setting '${declared.definition.name}' is invalid: the page has no device`,
        );
    }

    // select the person's or space's installation, or the page's device through the person's scope
    const placement = createMemo(() => {
        // read the scope from the view's context, and the device where it has one
        const context = view();
        const device =
            context.device === undefined
                ? {}
                : { device: schema.identifier("device").parse(context.device) };

        // select the device's own setting
        if (kind === "device") {
            const own = schema.identifier("device").parse(context.device);
            const person = ViewContext.scope(context, "user");

            return { selection: { scope: own }, at: { scope: person, device: own } };
        }
        // select the person's or the space's setting
        else {
            const space = schema.identifier("space").parse(context.space);
            const installation = schema.identifier("installation").parse(context.installation);
            const selection =
                kind === "user"
                    ? { scope: ViewContext.scope(context, "user"), space, installation, ...placed }
                    : { scope: space, installation, ...placed };

            return { selection, at: { scope: selection.scope, ...device } };
        }
    });
    const scope = () => placement().at.scope;

    // resolve the setting once its replica opens, then after each change in its chain or on the device
    const replica = useReplica(setting, { scope });
    const mounted = useMount();
    const resolution = createMemo(() => {
        // resolve a visitor's user setting from its default
        const context = view();
        if (kind === "user" && !principal.user.is(context.user)) {
            const space = schema.identifier("space").parse(context.space);
            const installation = schema.identifier("installation").parse(context.installation);

            return declared.resolve({ scope: null, space, installation, ...placed }, [], []);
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

    // place a value where it applies now, or where the caller places it
    const client = useClient({ setting }, { scope });
    const set: SettingState<Value>[1] = (next, place = applied()) =>
        place === "device"
            ? onDevice((settings) => settings.set(declared.deviceWrite(next)))
            : client.setting.set(declared.write(next, place));

    // read the place of the value that applies: the device, the space, or the setting's place
    const applied = (): Omit<SettingPlacement, "scope"> | "device" => {
        const current = SettingSource.target(source(), scope());
        // the device, for its own setting or a value moved there
        if (kind === "device" || current === "device") {
            return "device";
        }
        // the page's space
        else if (current === "space") {
            return { space: schema.identifier("space").parse(view().space) };
        }
        // the setting's place, everywhere by default
        else {
            return placed;
        }
    };

    // offer everywhere, then the space, and the device where the page has one, as the setting permits
    const { overrides } = declared.definition;
    const target: SettingTarget = {
        current: () => SettingSource.target(source(), scope()),
        get options() {
            // offer the device alone for a device setting
            const { at } = placement();
            if (kind === "device") {
                return ["device"] as const;
            }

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
            const was = SettingSource.target(before, scope());
            if (was === next) {
                return;
            }

            // place the value at the target, then remove the value placed before, each once queued
            const space = schema.identifier("space").parse(view().space);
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
