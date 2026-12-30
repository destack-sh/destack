import { Instant, schema } from "@destack/schema";
import type { Failure } from "@destack/error";
import { Denial } from "../declare/permission.ts";

/** The highest authentication assurance level: phishing-resistant factors. */
export const HIGHEST_ASSURANCE = 3;

/** How strongly and how recently a caller authenticated. */
export const AuthenticationAssurance = schema.object({
    /** The assurance level: 1 for one factor, 2 for several, 3 for phishing-resistant ones. */
    level: schema.number().int().min(1).max(HIGHEST_ASSURANCE),
    /** The authentication time in UTC epoch milliseconds. */
    authenticatedAt: Instant,
});
/** How strongly and how recently a caller authenticated. */
export type AuthenticationAssurance = schema.Infer<typeof AuthenticationAssurance>;

/** The schema of an elevation: the assurance level a caller authenticated at, and how recently. */
const elevationSchema = schema.object({
    /** The lowest assurance: 1 for one factor, 2 for several, 3 for phishing-resistant. */
    assurance: schema.number().int().min(1).max(HIGHEST_ASSURANCE),
    /** The longest time since the caller authenticated at that level, in milliseconds. */
    maxAge: schema.number().int().positive(),
});

/** The authentication of a sensitive permission: an assurance level achieved recently enough. */
export type Elevation = schema.Infer<typeof elevationSchema>;

/** The schema of a step-up challenge: assurance level, and elevation age if set (RFC 9470). */
const stepUpSchema = schema.object({
    /** The lowest assurance: 1 for one factor, 2 for several, 3 for phishing-resistant. */
    assurance: schema.number().int().min(1).max(HIGHEST_ASSURANCE),
    /** The longest time since the caller authenticated at that level, in milliseconds. */
    maxAge: schema.number().int().positive().exactOptional(),
});

/** The authentication a step-up asks of a refused caller: assurance level and elevation age. */
export type StepUp = schema.Infer<typeof stepUpSchema>;

/** A call refused until its caller steps up: what it refused, and the step-up it asks. */
export const AssuranceDenial = Object.assign(Denial.extend(stepUpSchema.shape), {
    /** Report whether a refusal requires a recent sign-in, as elevated permissions alone do. */
    isElevated({ reason, data }: Pick<Failure, "reason" | "data">): boolean {
        const denial = AssuranceDenial.safeParse(data);

        return (
            reason === "ASSURANCE_UNAUTHENTICATED" &&
            denial.success &&
            denial.data.maxAge !== undefined
        );
    },
});
/** A call refused until its caller steps up. */
export type AssuranceDenial = schema.Infer<typeof AssuranceDenial>;

/** The authentication a step-up challenge asks of a refused caller. */
export const StepUp = {
    /** The schema of a step-up challenge. */
    schema: stepUpSchema,

    /** Write a step-up as a URL's query, as a request for a stepped-up token sends it. */
    query(stepUp: StepUp): URLSearchParams {
        const { assurance, maxAge } = stepUp;

        return new URLSearchParams({
            assurance: String(assurance),
            ...(maxAge === undefined ? {} : { maxAge: String(maxAge) }),
        });
    },

    /** Read the step-up a URL's query asks, or nothing where it asks none. */
    ofQuery(query: URLSearchParams): StepUp | undefined {
        // read no step-up from a query without an assurance
        const assurance = query.get("assurance");
        const maxAge = query.get("maxAge");
        if (assurance === null) {
            return undefined;
        }

        return stepUpSchema.parse({
            assurance: Number(assurance),
            ...(maxAge === null ? {} : { maxAge: Number(maxAge) }),
        });
    },
};

/** The authentication of a sensitive permission, like OpenID Connect `acr_values` and `max_age`. */
export const Elevation = {
    /** The schema of an elevation. */
    schema: elevationSchema,

    /** Report whether an authentication meets the elevation's level before its age ends. */
    meets(
        elevation: Elevation,
        assurance: AuthenticationAssurance | undefined,
        now: number,
    ): boolean {
        return (
            assurance !== undefined &&
            Number.isFinite(assurance.authenticatedAt) &&
            assurance.level >= elevation.assurance &&
            assurance.authenticatedAt <= now &&
            now - assurance.authenticatedAt < elevation.maxAge
        );
    },

    /** Read the moment an accepted authentication grows too old for the elevation. */
    until(
        elevation: Elevation,
        assurance: AuthenticationAssurance | undefined,
        now: number,
    ): number | undefined {
        return assurance !== undefined && Elevation.meets(elevation, assurance, now)
            ? assurance.authenticatedAt + elevation.maxAge
            : undefined;
    },
};
