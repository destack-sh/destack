import { regexes } from "zod";
import * as schema from "../validate/index.ts";

/** The longest email address SMTP delivers, its path limit of 256 less the two angle brackets. */
const EMAIL_LENGTH = 254;

/** An email address, as the HTML standard's email input takes one. */
export const Email = schema
    .email({ pattern: regexes.html5Email })
    .max(EMAIL_LENGTH)
    .meta({ id: "schema.email", title: "Email address" });
/** An email address. */
export type Email = schema.Infer<typeof Email>;
