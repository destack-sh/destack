import { ObjectType, relationship } from "@destack/object";
import { Digest, schema } from "@destack/schema";
import { Subject } from "@destack/sync";
import { account, space, user } from "@destack/account/object";
import { deviceSetting, setting } from "@destack/setting/object";
import { PageSession } from "./session.ts";

/** Every part a scope plays for a page, whose object types the person's device stores together. */
const DEVICE_ROLES = ["user", "device", "account", "space", "universe"] as const;

/** The parts a scope plays for a page, each opening its own object types. */
export const DeviceRole = Object.assign(schema.enum(DEVICE_ROLES), {
    /** List the parts a page's scopes may play: the person's and the device's only on a device. */
    played(device: Subject | undefined): DeviceRole[] {
        return DEVICE_ROLES.filter(
            (role) => (role !== "user" && role !== "device") || device !== undefined,
        );
    },

    /** List the object types some parts open among some types, keyed by type. */
    objects(
        objects: readonly ObjectType[],
        roles: readonly (typeof DEVICE_ROLES)[number][],
    ): Readonly<Record<string, ObjectType>> {
        return Object.fromEntries(
            roles.flatMap((role) => Object.entries(ObjectType.keyed(this.types(role, objects)))),
        );
    },

    /** List the object types one part opens among some types. */
    types(role: (typeof DEVICE_ROLES)[number], objects: readonly ObjectType[]): ObjectType[] {
        switch (role) {
            // the person's profile and settings
            case "user":
                return [setting, user];
            // the device's own settings
            case "device":
                return [deviceSetting];
            // the types living in an account, with its relationships
            case "account":
                return [...objects.filter((object) => object.livesInType(account)), relationship];
            // the types living in a space, with its relationships and settings
            case "space":
                return [
                    ...objects.filter((object) => object.livesInType(space)),
                    relationship,
                    setting,
                ];
            // every shared type, with relationships and settings
            case "universe":
                return [
                    ...objects.filter((object) => object.storage !== "local"),
                    relationship,
                    setting,
                ];
        }
    },
});
/** The part a scope plays for a page. */
export type DeviceRole = schema.Infer<typeof DeviceRole>;

/** What a page's tab asks its device worker for: the person's objects of the package's views. */
export const DeviceRequest = schema.object({
    /** The device's name, one per installation and person, shared by the installation's tabs. */
    name: schema.string().min(1),
    /** The person signed in. */
    caller: Subject,
    /** The browser's device storing device-scoped local objects. */
    device: Subject.exactOptional(),
    /** The page's origin with its base, which serves the package and the homes. */
    root: schema.string().min(1),
    /** The page's session at the root. */
    session: PageSession,
    /** The image of the build a released page runs from, null for source. */
    build: Digest.nullable(),
    /** The lowest level the page's address asks its console to log, null for none. */
    log: schema.string().min(1).nullable(),
});
/** What a page's tab asks its device worker for. */
export type DeviceRequest = schema.Infer<typeof DeviceRequest>;
