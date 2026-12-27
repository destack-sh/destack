import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint, createAuthMiddleware } from "better-auth/api";
import type { Environment } from "@destack/environment";
import { AccountError } from "../error/error.ts";
import { EmailCode } from "./code.ts";
import { BetterAuthRefusal } from "./refusal.ts";
import type { DatabaseConnection } from "@destack/db/database";
import { claimTable } from "@destack/object";
import { Locale, LocaleTag, SOURCE_LOCALE } from "@destack/locale";
import { schema, TimeZone } from "@destack/schema";
import { AccountHandle } from "../address/handle.ts";
import { DisplayName } from "../object/display-name.ts";
import { RegionCode } from "../object/region.ts";
import { Account } from "../object/account.ts";
import { CODE_SIGN_IN_PATH, HANDLE_CHECK_PATH } from "../authentication/path.ts";
import { HandleCheck } from "../authentication/request.ts";

/** The query of a handle's check: the handle as the person typed it. */
const HandleQuery = schema.object({
    /** The handle as typed. */
    handle: schema.string().max(64),
});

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

/** What a code sign-in carries: the email, and the handle a sign-up through it adds. */
const CodeSignIn = schema.looseObject({
    /** The email the code went to. */
    email: schema.string(),
    /** The code. */
    otp: schema.string(),
    /** The handle of a sign-up, absent for a sign-in. */
    handle: schema.string().exactOptional(),
});

/** What a person signs up with. */
export type SignUp = schema.Infer<typeof SignUpValues>;

/** What a person signs up with, which creates the user and their personal account together. */
export const SignUp = Object.assign(SignUpValues, {
    /** The schema of the time zone and locale the person stores. */
    person: SignUpPerson,

    /** Answer what a sign-up asks before the person exists: handles and regions. */
    plugin(
        database: DatabaseConnection,
        environment: Pick<Environment, "clock" | "crypto">,
    ): BetterAuthPlugin {
        return {
            id: "destack-sign-up",
            hooks: {
                // send a code sign-in of an email nobody signed up with to sign-up, before it creates a person
                before: [
                    {
                        matcher: (context) => context.path === CODE_SIGN_IN_PATH,
                        handler: createAuthMiddleware(async (context) => {
                            // leave a sign-up, which carries a handle, and anything that is no code sign-in
                            const asked = CodeSignIn.safeParse(context.body);
                            if (!asked.success || asked.data.handle !== undefined) {
                                return;
                            }

                            // refuse the right code of an email nobody has, leaving any other to the endpoint
                            const { internalAdapter } = context.context;
                            const person = await internalAdapter.findUserByEmail(asked.data.email);
                            const isLive = await EmailCode.isLive(
                                asked.data,
                                (identifier) => internalAdapter.findVerificationValue(identifier),
                                environment,
                            );
                            if (person === null && isLive) {
                                throw BetterAuthRefusal.answer(
                                    AccountError.of(
                                        "SIGN_UP_REQUIRED",
                                        "sign-up is required: nobody signed up with this email",
                                    ),
                                );
                            }
                        }),
                    },
                ],
            },
            endpoints: {
                /** Report whether a handle is free, taken, or invalid. */
                checkHandle: createAuthEndpoint(
                    HANDLE_CHECK_PATH,
                    { method: "GET", query: HandleQuery },
                    async (context) => {
                        const { handle } = context.query;
                        const claims = database.snapshot().read(claimTable);

                        return context.json(
                            HandleCheck.parse({
                                handle,
                                availability: await Account.availability(claims, handle),
                            }),
                        );
                    },
                ),
            },
        };
    },

    /** Read the first well-formed tag a request's Accept-Language asks for. */
    locale(headers: Headers): LocaleTag {
        return firstLocale(headers.get("accept-language") ?? "") ?? SOURCE_LOCALE;
    },

    /** Read a sign-up from its fields. */
    require(values: Readonly<Record<string, unknown>>): SignUp {
        // refuse a missing or unknown time zone or locale
        const person = { timeZone: values["timeZone"], locale: values["locale"] };
        if (!SignUpPerson.safeParse(person).success) {
            throw BetterAuthRefusal.answer(
                AccountError.of(
                    "SIGN_UP_INVALID",
                    "sign-up is invalid: needs a known time zone and a locale",
                ),
            );
        }

        // refuse a missing or overlong name
        const name = DisplayName.safeParse(values["name"]);
        if (!name.success) {
            throw BetterAuthRefusal.answer(
                AccountError.of("SIGN_UP_INVALID", "sign-up is invalid: needs a name"),
            );
        }

        // refuse a missing or malformed handle or region
        const parsed = SignUpValues.safeParse({
            ...person,
            name: name.data,
            handle: values["handle"],
            regionId: values["regionId"],
        });
        if (!parsed.success) {
            throw BetterAuthRefusal.answer(
                AccountError.of(
                    "SIGN_UP_INVALID",
                    "sign-up is invalid: needs a handle and a region",
                ),
            );
        }

        // take the time zone's region for a locale without one
        const locale = Locale.regional(parsed.data.locale, parsed.data.timeZone);

        return { ...parsed.data, locale };
    },

    /** Read a provider's well-formed name, zoneinfo and locale claims. */
    claimed(
        profile: object,
        state: Readonly<Record<string, unknown>>,
    ): Record<keyof SignUp, unknown> {
        // read the claims a sign-up takes
        const name = "name" in profile ? DisplayName.safeParse(profile.name) : undefined;
        const zone =
            "zoneinfo" in profile
                ? SignUpPerson.shape.timeZone.safeParse(profile.zoneinfo)
                : undefined;
        const tag =
            "locale" in profile && typeof profile.locale === "string"
                ? firstLocale(profile.locale)
                : undefined;

        return {
            name: name?.success === true ? name.data : state["name"],
            timeZone: zone?.success === true ? zone.data : state["timeZone"],
            locale: tag ?? state["locale"],
            handle: state["handle"],
            regionId: state["regionId"],
        };
    },
});

/** Read the first well-formed tag of an Accept-Language header or a single tag. */
function firstLocale(header: string): LocaleTag | undefined {
    return Locale.accepted(header).find((tag) => LocaleTag.safeParse(tag).success);
}
