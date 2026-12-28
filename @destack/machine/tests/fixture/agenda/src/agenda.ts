import { through } from "@destack/access";
import { space } from "@destack/account/object";
import { defineSource } from "@destack/bridge/declare";
import { CalendarRecord, EventRecord } from "@destack/bridge/record";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, nested } from "@destack/object";

/** An agenda of a space. */
export const agenda = defineObject(
    {
        name: "agenda",
        plural: "agendas",
        title: t`${plural(argument("count"), { one: "agenda", other: "agendas" })}`,
        scope: space,
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        fields: {
            /** The name. */
            name: field.string(),
        },
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
        list: method.list(),
    }),
);

/** An entry in an agenda. */
export const entry = defineObject(
    {
        name: "entry",
        plural: "entries",
        title: t`${plural(argument("count"), { one: "entry", other: "entries" })}`,
        scope: space,
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        fields: {
            /** The title. */
            title: field.string(),
        },
        traits: [nested({ in: agenda, add: "write", delete: "delete", move: "write" })],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
        list: method.list(),
    }),
);

/** What fills an agenda and its entries. */
export const agendaSource = defineSource({
    name: "agenda",
    object: agenda,
    record: CalendarRecord,
    fields: ["name"],
    inside: [{ object: entry, record: EventRecord, fields: ["title"] }],
});
