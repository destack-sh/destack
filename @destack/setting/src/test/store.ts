import type { Simulation } from "@destack/environment/simulation";
import { TestObjectStore } from "@destack/object/test";
import type { PackageId } from "@destack/package";
import type { ObjectReference, Subject } from "@destack/sync";
import { deviceSetting, setting } from "../object/index.ts";
import { settingServer } from "../server/index.ts";
import type { Setting } from "../setting/index.ts";
import { settingRelease } from "./release.ts";

/** Serve setting values in a scope, checked against a release declaring some settings. */
export async function openSettingStore(options: {
    /** The settings the release declares, or a function returning them at each open. */
    readonly settings: readonly Setting[] | (() => readonly Setting[]);
    /** The scope the values live in, a new space by default. */
    readonly scope?: ObjectReference;
    /** The subjects owning the scope beside itself. */
    readonly owners?: readonly Subject[];
    /** The packages and versions the store opened releases of, in order. */
    readonly opened?: { readonly packageId: PackageId; readonly version?: string }[];
    /** The simulated world the store runs in, a new one by default. */
    readonly simulation?: Simulation;
    /** Its database's name in the world's images, none when it is never imaged. */
    readonly mount?: string;
}): Promise<TestObjectStore> {
    // serve the setting package against a release declaring the settings
    const { scope, settings, owners = [], opened, simulation, mount } = options;

    return await TestObjectStore.open({
        packages: [settingServer({ after: [] })],
        // open the release for each package and version, recording the open
        release: async (_view, _scope, packageId, version) => {
            opened?.push({ packageId, ...(version === undefined ? {} : { version }) });

            return await settingRelease(typeof settings === "function" ? settings() : settings);
        },
        ...(scope === undefined ? {} : { scope }),
        ...(simulation === undefined ? {} : { simulation }),
        ...(mount === undefined ? {} : { mount }),
        owners,
    });
}

/** The setting package and its types, which a person's offline replica syncs. */
export const settingReplica = {
    packages: [settingServer({ after: [] })],
    served: { setting, deviceSetting },
};
