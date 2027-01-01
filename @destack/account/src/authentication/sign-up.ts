import { LocaleTag } from "@destack/locale";
import { schema, TimeZone } from "@destack/schema";
import { AccountHandle } from "../address/handle.ts";
import { DisplayName } from "../object/display-name.ts";
import { RegionCode } from "../object/region.ts";

/** The schema of the time zone and locale a person stores. */
const SignUpPerson = schema.object({
    /** The IANA time zone the person lives in, one this runtime knows. */
    timeZone: TimeZone.refine((zone) => TimeZone.isKnown(zone), "unknown time zone"),
    /** The language and region the person reads. */
    locale: LocaleTag,
});

/** The schema of a sign-up. */
const SignUpValues = SignUpPerson.extend({
    /** The person's display name. */
    name: DisplayName,
    /** The handle the person's personal account claims. */
    handle: AccountHandle,
    /** The jurisdiction the person's personal account stores data in. */
    regionId: RegionCode,
});

/** What a person signs up with. */
export type SignUp = schema.Infer<typeof SignUpValues>;

/** What a person signs up with, which creates the user and their personal account together. */
export const SignUp = Object.assign(SignUpValues, {
    /** The schema of the time zone and locale the person stores. */
    person: SignUpPerson,
});
