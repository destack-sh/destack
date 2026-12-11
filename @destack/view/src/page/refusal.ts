import { type CallErrorCode, type Failure, HTTP_DOMAIN } from "@destack/error";
import { type Message, t } from "@destack/locale";
import type { PackageReason } from "@destack/object";

/** The text people read for a refusal of a reason its package does not describe. */
const UNDESCRIBED = t`That did not work. Try again.`;

/** The text people read for refusals of the HTTP domain, which no package declares. */
const HTTP_DESCRIPTIONS = {
    TOO_MANY_REQUESTS: t`Too many tries. Wait a moment, then try again.`,
    SERVICE_UNAVAILABLE: t`Destack is not reachable right now. Try again in a moment.`,
} satisfies Partial<Record<CallErrorCode, Message>>;

/** The text people read for refusals, from the reasons of the packages a page calls. */
export class Refusals {
    /** What people read for each described reason, by `<domain>/<reason>`. */
    readonly #descriptions: ReadonlyMap<string, Message>;

    /** Collect what people read for the HTTP domain's and packages' described reasons. */
    constructor(packages: readonly { readonly errors: readonly PackageReason[] }[]) {
        // read the HTTP domain's reasons
        const http = Object.entries(HTTP_DESCRIPTIONS).map(
            ([reason, description]) => [`${HTTP_DOMAIN}/${reason}`, description] as const,
        );

        // read each package's described reasons
        const described = packages.flatMap((each) =>
            each.errors.flatMap(({ domain, reason, description }) =>
                description === null ? [] : [[`${domain}/${reason}`, description] as const],
            ),
        );
        this.#descriptions = new Map([...http, ...described]);
    }

    /** Read what people read for a refusal, reporting a reason its package does not describe. */
    describe(failure: Failure): Message {
        // read the reason's description
        const key = `${failure.domain}/${failure.reason}`;
        const description = this.#descriptions.get(key);

        // report a reason without one, and answer the general text
        if (description === undefined) {
            globalThis.reportError(new TypeError(`reason '${key}' is invalid: undescribed`));

            return UNDESCRIBED;
        }

        return description;
    }
}
