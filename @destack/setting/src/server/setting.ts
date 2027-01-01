import type { MethodCall, ObjectServer, ObjectType } from "@destack/object";
import type { DeclarationReference } from "@destack/package/declare";
import { schema } from "@destack/schema";
import { setting, SettingValue } from "../object/index.ts";
import { Setting, SETTING_KIND, SettingPlacement } from "../setting/index.ts";

/** What a store serves its setting values with. */
export interface SettingOptions {
    /** The types whose declarations a stack applies before its settings. */
    readonly after: readonly ObjectType[];
}

/** Serve setting values, checked in their transaction against their declarations. */
export function settingServer(options: SettingOptions): ObjectServer<typeof setting> {
    const { after } = options;

    return {
        methods: {
            create: {
                handle: async (context, next) => {
                    // check the value against its setting in the release the scope runs
                    await requireDeclared({ ...context.input, scope: context.scope }, context);

                    return next();
                },
            },
            set: {
                handle: async (context, next) => {
                    // check the value against its setting in the release the scope runs
                    await requireDeclared({ ...context.input, scope: context.scope }, context);

                    return next();
                },
            },
            edit: {
                handle: async (context, next) => {
                    // check the value against its setting in the release the scope runs
                    await requireDeclared({ ...context.input, scope: context.scope }, context);

                    return next();
                },
            },
            update: {
                handle: async (context, next) => {
                    // check the changed value against its setting in the release the scope runs
                    const value = { ...context.target, ...context.input, scope: context.scope };
                    await requireDeclared(value, context);

                    return next();
                },
            },
            resolve: async (call) => {
                // read the setting of the release the call's scope runs
                const { packageId, name, selection, device } = call.input;
                const found = await findSetting(call, { packageId, name });

                // resolve it from the values the selected scope's chain places and the device's
                const chain =
                    selection.scope === null ? [] : await SettingValue.chain(call, selection.scope);
                const values = await call.read(setting.table).findMany({
                    where: { AND: [found.condition(selection), { scope: { in: chain } }] },
                });

                // read the resolved value as the JSON it stores
                const resolution = found.resolve(selection, values, chain, device);

                return { ...resolution, value: schema.json().parse(resolution.value) };
            },
        },
        declaration: {
            after,
            resolve: async (name, desired, plan) => {
                // take the declared value's edition from the release its scope runs, waiting for its package to install
                const reader = await plan.release(desired.packageId);
                if (reader === undefined) {
                    return plan.waitInstalled(
                        `setting ${desired.name} waits for ${desired.packageId} to install`,
                        desired.packageId,
                    );
                }
                const found = Setting.find(Setting.list(await reader.declarations()), desired);

                return { ...desired, edition: found.edition };
            },
        },
    };
}

/** Require a value to match its setting's declaration in the release the scope runs. */
async function requireDeclared(
    value: Parameters<typeof SettingPlacement.of>[0] &
        Pick<SettingValue, "packageId" | "name" | "mode" | "value" | "edition">,
    context: Pick<MethodCall, "declarations">,
): Promise<void> {
    // read the value's setting in the release the scope runs, refusing a value its edition does not convert
    const placement = SettingPlacement.of(value);
    const found = await findSetting(context, value);
    found.requireWrite(
        { ...placement, mode: value.mode, value: value.value, edition: value.edition },
        value.scope,
    );
}

/** Find a setting in the release of its package the scope runs. */
async function findSetting(
    context: Pick<MethodCall, "declarations">,
    reference: DeclarationReference,
): Promise<Setting> {
    const declarations = await context.declarations(SETTING_KIND, reference.packageId);

    return Setting.find(
        declarations.map((entry) => Setting.of(entry.description)),
        reference,
    );
}
