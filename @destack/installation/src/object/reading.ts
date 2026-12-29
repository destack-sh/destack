import { installation } from "./installation.ts";
import { through } from "@destack/access";
import { account, space } from "@destack/account/object";
import { defineObject, field } from "@destack/object";
import { Retention, schema } from "@destack/schema";
import { argument, plural, t } from "@destack/locale";

/** When readings flush into a segment: hourly, in 2,000 readings each. */
const READING_FLUSH = { maxAge: { hours: 1 }, maxRows: 2000 } as const;

/** What a reading keeps beside its keys: the level of an averaged meter when read. */
export const ReadingData = schema.object({
    /** The level, absent for a counter. */
    level: schema.number().exactOptional(),
});
/** What a reading keeps beside its keys. */
export type ReadingData = schema.Infer<typeof ReadingData>;

/** One increment of a meter a space used, with its SKU and the account whose payer it bills. */
export const reading = defineObject(
    {
        name: "reading",
        plural: "readings",
        title: t`${plural(argument("count"), { one: "reading", other: "readings" })}`,
        restore: "none",
        scope: space,
        storage: {
            kind: "events",
            flush: READING_FLUSH,
            retention: Retention.year,
            delivery: "exactly-once",
        },
        fields: {
            /** The meter the reading increments, by its declaration's key. */
            meter: field.string(),
            /** The installation that used it, absent for the space itself. */
            installation: field.reference(installation).local().optional(),
            /** The SKU rating the use where it was read, by its declaration's key. */
            sku: field.string(),
            /** The account the space belongs to, whose payer the use is billed to. */
            account: field.reference(account),
            /** The increment in the meter's unit: a delta, or a level times milliseconds. */
            value: field.number(),
            /** The level of an averaged meter when read. */
            data: field.json(ReadingData),
        },
        access: {
            permissions: {
                read: through("scope", "observe"),
                create: through("scope", "serve"),
            },
        },
    },
    (method) => ({
        /** Append the readings a machine measured. */
        append: method.createMany({
            isUndoable: false,
            visibility: "package",
            fields: ["meter", "installation", "sku", "account", "value", "data"],
        }),
    }),
);
