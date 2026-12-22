import { SwatchName } from "@destack/style";
import { IconName } from "@destack/icon/name";
import { Message } from "@destack/locale";
import { type JsonValue, schema } from "@destack/schema";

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
    /** The value as people read it from the other end of a relation, its title when absent. */
    inverse: Message.or(schema.string().min(1)).exactOptional(),
    /** One sentence on when to choose it. */
    description: Message.or(schema.string().min(1)).exactOptional(),
    /** The color, a swatch people pick. */
    color: SwatchName.exactOptional(),
    /** When people stopped choosing it, in UTC epoch milliseconds; values holding it stay. */
    archivedAt: schema.int().exactOptional(),
    /** Whether the value marks the object as succeeded or failed, such as a span's error. */
    outcome: Outcome.exactOptional(),
});
/** How a value of a field looks wherever it shows. */
export type ChoiceDefinition = schema.Infer<typeof ChoiceDefinition>;

/** A value a field stores one of: an enum's or a state's name, an integer's number, or a truth. */
export const ChoiceValue = schema.union([schema.string(), schema.number().int(), schema.boolean()]);
/** A value a field stores one of. */
export type ChoiceValue = schema.Infer<typeof ChoiceValue>;

/** A value a field stores one of, with how it looks where its declaration says. */
const fieldChoice = schema.object({
    /** The value: an enum's or a state's name, an integer's number, or a truth. */
    value: ChoiceValue,
    /** The value as people read it, absent to read it as stored. */
    title: Message.or(schema.string().min(1)).exactOptional(),
    /** The icon, by its name in the icon set. */
    icon: IconName.exactOptional(),
    /** The value as people read it from the other end of a relation, its title when absent. */
    inverse: Message.or(schema.string().min(1)).exactOptional(),
    /** One sentence on when to choose it. */
    description: Message.or(schema.string().min(1)).exactOptional(),
    /** The color, a swatch people pick. */
    color: SwatchName.exactOptional(),
    /** When people stopped choosing it, in UTC epoch milliseconds; values holding it stay. */
    archivedAt: schema.int().exactOptional(),
    /** Whether the value marks the object as succeeded or failed, such as a span's error. */
    outcome: Outcome.exactOptional(),
});
/** A value a field stores one of, with how it looks where its declaration says. */
export const FieldChoice = Object.assign(fieldChoice, {
    /** Report whether a choice's value stands for none: an integer's zero, as Protocol Buffers. */
    isNone: (value: JsonValue): boolean => value === 0,
});
/** A value a field stores one of, with how it looks where its declaration says. */
export type FieldChoice = schema.Infer<typeof fieldChoice>;
