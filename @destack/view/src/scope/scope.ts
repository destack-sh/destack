import { schema } from "@destack/schema";
import type { Setting, SettingPlacement } from "@destack/setting";
import { deviceSetting, setting, SettingValue } from "@destack/setting/object";
import type { Submission } from "@destack/object/client";
import { type Accessor, createSignal, onCleanup } from "solid-js";
import { useView } from "../page/context.ts";
import { ViewError } from "../error/error.ts";
import { useClient } from "./query.ts";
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

    // select the page's installation in the person's scope with their space, or in the space
    const context = useView();
    const space = schema.identifier("space").parse(context.space);
    const installation = schema.identifier("installation").parse(context.installation);
    const selection =
        kind === "user"
            ? { scope: context.user.id, space, installation }
            : { scope: space, installation };
    const at = {
        scope: selection.scope,
        ...(context.device === undefined
            ? {}
            : { device: schema.identifier("device").parse(context.device) }),
    };

    // resolve the setting now and after each change along the scope's chain or on the device
    const replica = useReplica(setting, { scope: () => selection.scope });
    const [value, setValue] = createSignal<schema.Infer<Value>>();
    const stopping = new AbortController();
    onCleanup(() => stopping.abort());
    void (async () => {
        // follow the setting once its scope's replica opens
        const opened = await replica().replica;
        const live = SettingValue.query(opened, declared, selection, at).subscribe();
        try {
            for await (const resolution of live.watch(stopping.signal)) {
                setValue(() => resolution.value);
            }
        } finally {
            await live.close();
        }
    })().catch((error: unknown) => {
        if (!stopping.signal.aborted) {
            globalThis.reportError(error);
        }
    });

    // place a value in the setting's scope, or on the page's device
    const client = useClient({ setting, deviceSetting }, { scope: () => selection.scope });
    const set: SettingState<Value>[1] = (next, place = {}) =>
        place === "device"
            ? client.deviceSetting.set(declared.deviceWrite(next))
            : client.setting.set(declared.write(next, place));

    return [value, set];
}
