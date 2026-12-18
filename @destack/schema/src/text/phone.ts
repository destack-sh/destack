import * as schema from "../validate/index.ts";

/** A phone number as people type it: digits, an optional leading plus, and spacing punctuation. */
const PHONE_NUMBER = /^\+?[0-9(][0-9 ().\-/]*[0-9]$/u;

/** The longest phone number E.164 dials, 15 digits, with room for a plus and spacing. */
const PHONE_LENGTH = 32;

/** A phone number as people type it, which a tel link dials. */
export const Phone = schema
    .string()
    .max(PHONE_LENGTH)
    .regex(PHONE_NUMBER)
    .meta({ id: "schema.phone", title: "Phone number" });
/** A phone number. */
export type Phone = schema.Infer<typeof Phone>;
