import { Hue } from "@destack/style";
import { IconName } from "@destack/icon/name";
import { Message } from "@destack/locale";
import { schema } from "@destack/schema";

/** How an object ended: it succeeded or it failed. */
export const Outcome = schema.enum(["success", "failure"]);
/** How an object ended: it succeeded or it failed. */
export type Outcome = schema.Infer<typeof Outcome>;

/** How a value of a field looks wherever it shows. */
export const ChoiceDefinition = schema.object({
    /** The value as people read it. */
    title: Message.or(schema.string().min(1)),
    /** The icon, by its name in the icon set. */
    icon: IconName.exactOptional(),
    /** One sentence on when to choose it. */
    description: Message.or(schema.string().min(1)).exactOptional(),
    /** The color. */
    color: Hue.exactOptional(),
    /** When people stopped choosing it, in UTC epoch milliseconds; values holding it stay. */
    archivedAt: schema.int().exactOptional(),
    /** Whether the value marks the object as succeeded or failed, such as a span's error. */
    outcome: Outcome.exactOptional(),
});
/** How a value of a field looks wherever it shows. */
export type ChoiceDefinition = schema.Infer<typeof ChoiceDefinition>;

/** How each value of an enum looks, by value, in a person's own words or translated messages. */
export const ChoiceMap = schema.record(schema.string(), ChoiceDefinition);
/** How each value of an enum looks, by value, in a person's own words or translated messages. */
export type ChoiceMap = schema.Infer<typeof ChoiceMap>;

/** A value a field stores one of, with how it looks where its declaration says. */
export const FieldChoice = schema.object({
    /** The value: an enum's or a state's name, or an integer's number. */
    value: schema.union([schema.string(), schema.number().int()]),
    /** The value as people read it, absent to read it as stored. */
    title: Message.or(schema.string().min(1)).exactOptional(),
    /** The icon, by its name in the icon set. */
    icon: IconName.exactOptional(),
    /** One sentence on when to choose it. */
    description: Message.or(schema.string().min(1)).exactOptional(),
    /** The color. */
    color: Hue.exactOptional(),
    /** When people stopped choosing it, in UTC epoch milliseconds; values holding it stay. */
    archivedAt: schema.int().exactOptional(),
    /** Whether the value marks the object as succeeded or failed, such as a span's error. */
    outcome: Outcome.exactOptional(),
});
/** A value a field stores one of, with how it looks where its declaration says. */
export type FieldChoice = schema.Infer<typeof FieldChoice>;

/** How each value of a field looks, by value, as code declares it in translated messages. */
export type ChoiceDefinitions = Readonly<
    Record<string, ChoiceDefinition & { readonly title: Message; readonly description?: Message }>
>;
