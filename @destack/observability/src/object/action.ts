import { installation } from "@destack/installation/object";
import { through, union } from "@destack/access";
import { space } from "@destack/account/object";
import { defineObject, field, presentable } from "@destack/object";
import { schema } from "@destack/schema";
import { AttributeKey, PersonalAttributes } from "../event/attribute.ts";
import { EVENT_FLUSH, ANALYTICS_RETENTION } from "../event/policy.ts";
import { argument, plural, t } from "@destack/locale";

/** What an action keeps beside its keys. */
export const ActionData = schema.object({
    /** The properties the emitter marked personal. */
    personal: PersonalAttributes.exactOptional(),
});

/** Something a person did in an application, as the application tracks it by a literal name. */
export const action = defineObject(
    {
        name: "action",
        plural: "actions",
        title: t`${plural(argument("count"), { one: "action", other: "actions" })}`,
        scope: space,
        storage: {
            kind: "events",
            flush: EVENT_FLUSH,
            retention: ANALYTICS_RETENTION,
            delivery: "at-most-once",
            subject: "person",
        },
        traits: [presentable({ card: ["route"] })],
        fields: {
            /** The action's personal properties, concealed unless the reader may reveal them. */
            data: field.json(ActionData).guard({ read: "reveal" }),
            /** The installation that tracked it. */
            installation: field
                .reference(installation)
                .local()
                .optional()
                .labeled(t.context("label")`installation`),
            /** The digest of the tracking build's manifest. */
            build: field.string().optional().hidden(),
            /** The action's name. */
            name: field.string().labeled(t.context("label")`name`),
            /** The view's route pattern, absent outside a view. */
            route: field
                .string()
                .optional()
                .labeled(t.context("label")`route`),
            /** The session the action belongs to. */
            session: field
                .string()
                .optional()
                .labeled(t.context("label")`session`),
            /** The trace the action was tracked in. */
            trace: field
                .string()
                .optional()
                .labeled(t.context("label")`trace`),
            /** The visitor, as a hash. */
            visitor: field.string().optional().hidden(),
            /** The signed-in person, whose key seals their personal values. */
            person: field.string().optional().hidden(),
            /** The action's properties, the personal ones left out. */
            attributes: field.json(AttributeKey),
        },
        access: {
            permissions: {
                read: union(through("installation", "analyze"), through("scope", "analyze")),
                reveal: union(through("installation", "reveal"), through("scope", "reveal")),
                create: through("scope", "serve"),
            },
        },
    },
    (method) => ({
        /** Append the records an export carries. */
        append: method.createMany({
            isUndoable: false,
            visibility: "package",
            fields: [
                "installation",
                "build",
                "name",
                "route",
                "session",
                "trace",
                "visitor",
                "person",
                "attributes",
                "data",
            ],
        }),
    }),
);
