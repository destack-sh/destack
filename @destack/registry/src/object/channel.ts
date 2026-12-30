import { through } from "@destack/access";
import { space } from "@destack/account/object";
import type { SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { ChannelName, defineObject, field, nested, published } from "@destack/object";
import { packageObject } from "./package.ts";
import { release } from "./release.ts";

/** A named line of a package's releases that installations follow, such as latest or next. */
export const channel = defineObject(
    {
        name: "channel",
        plural: "channels",
        title: t`${plural(argument("count"), { one: "channel", other: "channels" })}`,
        scope: space,
        fields: {
            /** The channel's name. */
            name: field.string(ChannelName),
            /** The release the channel points at. */
            release: field.reference(release).local(),
        },
        constraints: {
            name: { kind: "unique", on: ["parent", "name"] },
        },
        access: {
            permissions: { read: through("parent", "read"), publish: through("parent", "publish") },
        },
        traits: [nested({ in: packageObject, add: "publish" }), published({ to: "universe" })],
    },
    (method) => ({
        get: method.get(),
        list: method.list(),
        /** Point a channel at a release of its package, moving it once it exists. */
        create: method.create({
            permission: "publish",
            fields: ["name", "release"],
            onConflict: { key: "name", update: ["release"] },
        }),
        update: method.update({ permission: "publish", fields: ["release"] }),
        /** Remove the channel, which latest refuses while any release is left. */
        delete: method.delete({ permission: "publish" }),
    }),
);

/** A persisted channel record. */
export type Channel = SelectRecord<typeof channel.table>;
