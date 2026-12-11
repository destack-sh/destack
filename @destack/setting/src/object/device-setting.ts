import { through } from "@destack/access";
import { type SelectRecord } from "@destack/db";
import { defineObject, device, field } from "@destack/object";
import { PackageId, DeclarationName } from "@destack/package";
import { schema } from "@destack/schema";
import { argument, plural, t } from "@destack/locale";

/** A setting value one device stores for everyone using it, above every value placed in a scope. */
export const deviceSetting = defineObject(
    {
        name: "device-setting",
        plural: "deviceSettings",
        title: t`${plural(argument("count"), { one: "Device setting", other: "Device settings" })}`,
        scope: device,
        storage: "local",
        fields: {
            /** The package declaring the setting. */
            packageId: field.string(PackageId).immutable(),
            /** The setting's name in its declaring package. */
            name: field.string(DeclarationName).immutable(),
            /** The value. */
            value: field.json(schema.json()),
            /** The edition of the setting the value was written against. */
            edition: field.integer(),
        },
        constraints: {
            name: { kind: "index", on: ["packageId", "name"], unique: true },
        },
        access: {
            permissions: { read: through("device", "use"), write: through("device", "use") },
        },
    },
    (method) => ({
        /** Set the device's value of a setting, replacing the one it stored before. */
        set: method.create({
            onConflict: { key: "name", update: ["value", "edition"] },
            isUndoable: false,
        }),
        /** Change the device's value of a setting. */
        update: method.update(),
        /** Delete the device's value of a setting. */
        delete: method.delete(),
    }),
);

/** A device's setting value as its row stores it. */
export type DeviceSettingValue = SelectRecord<typeof deviceSetting.table>;
