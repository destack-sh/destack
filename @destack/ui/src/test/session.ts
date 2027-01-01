import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import {
    defineObject,
    field,
    type FindResult,
    Layout,
    link,
    type ObjectType,
    presentable,
    timed,
} from "@destack/object";
import { Repeat, TimeZone } from "@destack/schema";

/** A session where a space's writers meet, at a time or over whole days, once or repeating. */
export const session = defineObject(
    {
        name: "session",
        plural: "sessions",
        icon: "calendar",
        title: t`${plural(argument("count"), { one: "session", other: "sessions" })}`,
        scope: [principal.space],
        fields: {
            /** What the session is about. */
            title: field.string().labeled(t.context("label")`title`),
            /** When the session happens, a repeating one for the first time. */
            when: field
                .variant({
                    timed: {
                        title: t.context("option")`At a time`,
                        members: {
                            startsAt: field.time().labeled(t.context("label")`start`),
                            endsAt: field.time().labeled(t.context("label")`end`),
                            zone: field.string(TimeZone).labeled(t.context("label")`time zone`),
                        },
                    },
                    days: {
                        title: t.context("option")`All day`,
                        members: {
                            startsOn: field.date().labeled(t.context("label")`first day`),
                            endsOn: field.date().labeled(t.context("label")`last day`),
                        },
                    },
                })
                .labeled(t.context("label")`when`),
            /** When the session repeats. */
            repeat: field
                .json(Repeat)
                .optional()
                .labeled(t.context("label")`repeat`),
            /** The date of a repeating session this one replaces. */
            replaces: field
                .struct({
                    series: field
                        .reference((): ObjectType => session)
                        .local()
                        .inverse("changes")
                        .labeled(t.context("label")`series`),
                    date: field.date().labeled(t.context("label")`date`),
                })
                .optional()
                .hidden(),
        },
        attachments: [link.attach({ by: "write" })],
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [
            timed({
                in: "when",
                kinds: {
                    timed: { start: "startsAt", end: "endsAt", zone: "zone" },
                    days: { start: "startsOn", end: "endsOn" },
                },
                repeat: "repeat",
                replaces: "replaces",
                by: "write",
            }),
            presentable({
                layouts: [
                    Layout.of({
                        name: "calendar",
                        title: t.context("title")`Sessions`,
                        display: { kind: "calendar", by: "when" },
                        fields: [],
                    }),
                    Layout.of({
                        name: "table",
                        title: t.context("title")`Table`,
                        icon: "table",
                        orderBy: { title: "asc" },
                        display: { kind: "table" },
                        fields: ["when"],
                    }),
                    Layout.of({
                        name: "timeline",
                        title: t.context("title")`Timeline`,
                        icon: "calendar",
                        orderBy: { title: "asc" },
                        display: { kind: "timeline" },
                        fields: ["when"],
                    }),
                ],
            }),
        ],
    },
    (method) => ({
        create: method.create({ title: t.context("action")`New session` }),
        update: method.update(),
        delete: method.delete(),
    }),
);

/** A session as a read gives it. */
export type Session = FindResult<typeof session, typeof session>;
