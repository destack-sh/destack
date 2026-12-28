import {
    CALL_ERROR_STATUSES,
    CallErrorCode,
    Failure,
    FailureReason,
    type ReasonOf,
} from "@destack/error";
import { AccessError } from "@destack/access";
import { schema } from "@destack/schema";
import { APIError } from "better-auth/api";
import { AccountError } from "../error/error.ts";

/** The domain of Better Auth's own refusal codes, such as INVALID_OTP. */
const BETTER_AUTH_DOMAIN = "better-auth";

/** The milliseconds in a second, as the rate limiter counts seconds. */
const MILLISECONDS_PER_SECOND = 1000;

/** The header with the seconds until Better Auth's rate limiter allows a request again. */
const RATE_LIMIT_HEADER = "x-retry-after";

/** The account reason and message of each mapped Better Auth code. */
const ACCOUNT_REFUSALS = new Map<string, readonly [ReasonOf<typeof AccountError>, string]>([
    ["INVALID_OTP", ["CODE_UNAUTHENTICATED", "authentication required: the code is wrong"]],
    ["OTP_EXPIRED", ["EXPIRED_CODE_UNAUTHENTICATED", "authentication required: the code expired"]],
    ["TOO_MANY_ATTEMPTS", ["CODE_ATTEMPTS_EXHAUSTED", "code attempts exceed their limit"]],
]);

/** A refusal's body as Better Auth answers it: its code and message, or an account's failure. */
const AnsweredRefusal = schema.looseObject({
    code: schema.string().exactOptional(),
    message: schema.string().exactOptional(),
});

/** Answer the account's refusals inside Better Auth as Better Auth answers its own. */
export async function refusing<Result>(work: () => Promise<Result>): Promise<Result> {
    try {
        return await work();
    } catch (error) {
        // answer an account or access failure as a Better Auth refusal
        throw AccountError.is(error) || AccessError.is(error)
            ? BetterAuthRefusal.answer(error)
            : error;
    }
}

/** Better Auth's refusals, read as the call errors Destack's callers receive. */
export const BetterAuthRefusal = {
    /** Answer an account failure as a Better Auth refusal. */
    answer(error: Error): APIError {
        const failure = Failure.of(error);

        return new APIError(
            "BAD_REQUEST",
            { ...failure },
            undefined,
            CALL_ERROR_STATUSES[failure.code],
        );
    },

    /** Answer a path's refused response with its call error, passing on every other response. */
    async failure(response: Response, path: string): Promise<Response> {
        // pass on a success or redirect, and a refusal that is no JSON
        const type = response.headers.get("content-type");
        if (response.status < 400 || type?.startsWith("application/json") !== true) {
            return response;
        }

        // read the response body
        const body: unknown = await response.json();
        const declared = Failure.safeParse(body);
        const answered = AnsweredRefusal.safeParse(body);
        const code = CallErrorCode.of(response.status);
        const reason = answered.success ? answered.data.code : undefined;
        const message =
            (answered.success ? answered.data.message : undefined) ?? response.statusText;
        const refusal = reason === undefined ? undefined : ACCOUNT_REFUSALS.get(reason);
        const seconds = response.headers.get(RATE_LIMIT_HEADER);

        // keep an account's failure
        let failure: Failure;
        if (declared.success) {
            failure = declared.data;
        }
        // read a limited rate with its wait
        else if (seconds !== null) {
            failure = AccountError.of("RATE_EXHAUSTED", `path '${path}' exceeds its rate`, {
                retryAfter: Number(seconds) * MILLISECONDS_PER_SECOND,
            }).toCallError();
        }
        // read a mapped code as its account reason
        else if (refusal !== undefined) {
            failure = AccountError.of(...refusal).toCallError();
        }
        // read any other code as Better Auth's reason
        else if (reason !== undefined && FailureReason.safeParse(reason).success) {
            failure = { code, reason, domain: BETTER_AUTH_DOMAIN, message };
        }
        // read the rest by its status
        else {
            failure = Failure.http(code, message);
        }

        // answer with the code's status and the response headers
        const headers = new Headers(response.headers);
        headers.delete("content-length");

        return Response.json(failure, { status: CALL_ERROR_STATUSES[failure.code], headers });
    },
};
