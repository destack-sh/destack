import { installation } from "@destack/installation/object";
import { through, union } from "@destack/access";
import { space } from "@destack/account/object";
import { defineObject, field, presentable } from "@destack/object";
import { schema } from "@destack/schema";
import { PersonalAttributes } from "../event/attribute.ts";
import { EVENT_FLUSH, ANALYTICS_RETENTION } from "../event/policy.ts";
import { argument, plural, t } from "@destack/locale";

/** What a visit keeps beside its keys. */
export const VisitData = schema.object({
    /** The path opened. */
    path: schema.string().exactOptional(),
    /** The host the visitor came from. */
    referrer: schema.string().exactOptional(),
    /** The page's title. */
    title: schema.string().exactOptional(),
    /** The visitor's locale. */
    locale: schema.string().exactOptional(),
    /** The attributes the emitter marked personal. */
    personal: PersonalAttributes.exactOptional(),
});

/** A view a person opened. */
export const visit = defineObject(
    {
        name: "visit",
        plural: "visits",
        title: t`${plural(argument("count"), { one: "visit", other: "visits" })}`,
        scope: space,
        storage: {
            kind: "events",
            flush: EVENT_FLUSH,
            retention: ANALYTICS_RETENTION,
            delivery: "at-most-once",
            subject: "person",
        },
        traits: [presentable({ title: "route" })],
        fields: {
            /** The visit, its personal attributes concealed unless the reader may reveal them. */
            data: field.json(VisitData).guard({ read: "reveal" }),
            /** The installation whose view was opened. */
            installation: field
                .reference(installation)
                .local()
                .optional()
                .labeled(t.context("label")`installation`),
            /** The digest of the view's build manifest. */
            build: field.string().optional().hidden(),
            /** The view's route pattern. */
            route: field.string().labeled(t.context("label")`route`),
            /** The session the visit belongs to. */
            session: field
                .string()
                .optional()
                .labeled(t.context("label")`session`),
            /** The trace the visit was recorded in. */
            trace: field
                .string()
                .optional()
                .labeled(t.context("label")`trace`),
            /** The visitor, as a hash. */
            visitor: field.string().optional().hidden(),
            /** The signed-in person, whose key seals their personal values. */
            person: field.string().optional().hidden(),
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
                "route",
                "session",
                "trace",
                "visitor",
                "person",
                "data",
            ],
        }),
    }),
);
