import { principal } from "@destack/access";
import { canonicalize, present, schema } from "@destack/schema";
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
import { type Accessor, createMemo, createStream, onCleanup, untrack } from "../solid/reactive.ts";
import { ViewContext } from "../declare/context.ts";
import { useView } from "../page/context.ts";
import { ViewError } from "../error/error.ts";
import { useClient } from "./query.ts";
import { useReplica } from "./replica.ts";

/** A setting where the page stands: its value, how to place another, and where it applies. */
export type SettingState<Value extends schema.Schema> = readonly [
    value: Accessor<schema.Infer<Value>>,
    set: (value: schema.Infer<Value>) => Submission<unknown>,
    target: SettingTarget,
];

export type { SettingTargetKind } from "@destack/setting";

/** Where a setting's value applies, and where a person may move it. */
export interface SettingTarget {
    /** Where the value applies now. */
    readonly current: Accessor<SettingTargetKind>;
    /**
     * The targets a person may move the value to: everywhere, then the space where it permits.
     *
     * A setting with a place of its own has none.
     */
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
        // select the device's own setting
        const context = view();
        if (kind === "device") {
            const own = present(context.device, "the page's device");
            const person = ViewContext.scope(context, "user");

            return { selection: { scope: own }, at: { scope: person, device: own } };
        }
        // select the person's or the space's setting
        else {
            const { space } = context;
            const installation = context.installation.id;
            const selection =
                kind === "user"
                    ? { scope: ViewContext.scope(context, "user"), space, installation, ...placed }
                    : { scope: space, installation, ...placed };

            return { selection, at: { scope: selection.scope } };
        }
    });
    const scope = () => placement().at.scope;

    // resolve the setting once its replica opens, then after each change in its chain or on the device
    const replica = useReplica(setting, { scope });
    const resolution = createStream(
        () => {
            // resolve a visitor's user setting from its default
            const context = view();
            if (kind === "user" && !principal.user.is(context.user)) {
                const { space } = context;
                const installation = context.installation.id;

                return declared.resolve({ scope: null, space, installation, ...placed }, [], []);
            }

            // stop following once the placement changes or the component goes
            const { selection, at } = placement();
            const stopping = new AbortController();
            onCleanup(() => stopping.abort());

            return follow(
                replica().replica,
                (opened) => SettingValue.query(opened, declared, selection, at),
                stopping.signal,
            );
        },
        { equals: (one, other) => canonicalize(one) === canonicalize(other) },
    );

    // read the value, and the source deciding it
    const value = () => resolution().value;
    const source = () => present(resolution().sources[0], "the source of a resolved setting");

    // call the page's device, which alone stores its own values, through the scope's replica
    const onDevice = <Result>(
        call: (settings: ObjectCollection<typeof deviceSetting>) => Submission<Result>,
    ): Submission<Result> => {
        // submit once the replica opens, keeping the call's prediction apart from its answer
        const called = replica().replica.then((opened) => ({
            submission: call(opened.$collection(deviceSetting)),
        }));

        return new Submission(
            called.then(({ submission }) => submission.predicted),
            called.then(async ({ submission }) => await submission),
        );
    };

    // place a value where a write says, as an edit where the setting is undoable
    const client = useClient({ setting }, { scope });
    const write = (next: schema.Infer<Value>, place: Omit<SettingPlacement, "scope">) =>
        declared.definition.isUndoable === true
            ? client.setting.edit(declared.write(next, place))
            : client.setting.set(declared.write(next, place));

    // read where a new value goes: the setting's own place, else where the value applies now
    const { overrides, place: own } = declared.definition;
    const applied = (): Omit<SettingPlacement, "scope"> => {
        // take the installation of a setting placed there
        if (own === "installation") {
            return { installation: view().installation.id };
        }

        return SettingSource.target(source(), scope()) === "space"
            ? { space: view().space }
            : placed;
    };
    const set: SettingState<Value>[1] = (next) =>
        kind === "device"
            ? onDevice((settings) => settings.set(declared.deviceWrite(next)))
            : write(next, applied());

    // offer the device alone for a device setting, nothing for one with a place of its own
    const options = (): SettingTarget["options"] => {
        if (kind === "device") {
            return ["device"];
        } else if (own !== undefined) {
            return [];
        }

        // offer everywhere, then the space where it permits
        return (["everywhere", "space"] as const).filter(
            (each) => each === "everywhere" || overrides.some((override) => override === each),
        );
    };
    const target: SettingTarget = {
        current: () => SettingSource.target(source(), scope()),
        options: options(),
        async move(next) {
            // leave a value that applies at the target already
            const before = source();
            const was = SettingSource.target(before, scope());
            if (was === next) {
                return;
            }

            // place the value at the target, then remove the value placed before, each once queued
            const place = next === "space" ? { space: view().space } : {};
            await write(value(), place).predicted;
            if (before.kind === "value" && was !== "default") {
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
