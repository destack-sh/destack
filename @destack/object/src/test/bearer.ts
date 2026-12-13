import {
    type Authentication,
    type AuthenticationAssurance,
    Caller,
    principal,
} from "@destack/access";
import { PackageId } from "@destack/package";
import { Subject } from "@destack/sync";
import { SPACE_KEY, TOKEN_LIFETIME_MILLISECONDS } from "@destack/access/token";

/** The scheme a test request's authorization header puts its bearer under (RFC 6750 2.1). */
const BEARER_PREFIX = "Bearer ";

/** The header of a test request whose caller stepped up just now (RFC 9470 step-up). */
const STEP_UP_HEADER = "x-destack-step-up";

/** The header naming the actors of a test request's subject (RFC 8693 act). */
const ACTORS_HEADER = "x-destack-actors";

/** The header of a test request naming the package its token is for, as a token's audience does. */
const AUDIENCE_HEADER = "x-destack-audience";

/** The assurance of a second factor, NIST SP 800-63B's AAL2. */
const AAL2 = 2;

/** Test callers identifying themselves in a bearer, authenticated without a signature. */
export const TestBearer = {
    /** Write the authorization header a subject's test requests send: its key in base64url. */
    header(subject: Subject): string {
        const token = new TextEncoder()
            .encode(Subject.key(subject))
            .toBase64({ alphabet: "base64url", omitPadding: true });

        return `${BEARER_PREFIX}${token}`;
    },

    /** Write a subject's test request headers, through its actors, for an audience. */
    headers(
        subject: Subject,
        actors: readonly Subject[],
        isSteppedUp: boolean,
        audience?: PackageId,
    ): Record<string, string> {
        return {
            authorization: TestBearer.header(subject),
            ...(actors.length === 0
                ? {}
                : { [ACTORS_HEADER]: actors.map((actor) => Subject.key(actor)).join(" ") }),
            ...(isSteppedUp ? { [STEP_UP_HEADER]: "1" } : {}),
            ...(audience === undefined ? {} : { [AUDIENCE_HEADER]: audience }),
        };
    },

    /** Read the package a test request's token is for, the served one when it names none. */
    audience(request: Request, served: PackageId): PackageId {
        const named = request.headers.get(AUDIENCE_HEADER);

        return named === null ? served : PackageId.parse(named);
    },

    /** Read a test request's assurance: a second factor as it arrives, once stepped up. */
    assurance(request: Request, now: number): AuthenticationAssurance | undefined {
        return request.headers.has(STEP_UP_HEADER)
            ? { level: AAL2, authenticatedAt: now }
            : undefined;
    },

    /** Read the actors a test request acts through, none for its subject alone. */
    actors(request: Request): Subject[] {
        const header = request.headers.get(ACTORS_HEADER);

        return header === null ? [] : header.split(" ").map((key) => Subject.read(key));
    },

    /** Read the subject a test request's bearer is the key of, refusing a request without one. */
    subject(request: Request): Subject {
        const bytes = Uint8Array.fromBase64(TestBearer.read(request), { alphabet: "base64url" });

        return Subject.read(new TextDecoder().decode(bytes));
    },

    /** Read the bearer of a test request, refusing a request without one. */
    read(request: Request): string {
        const header = request.headers.get("authorization");
        if (header === null || !header.startsWith(BEARER_PREFIX)) {
            throw new TypeError("a test request has no authorization");
        }

        return header.slice(BEARER_PREFIX.length);
    },

    /** Authenticate a subject for a token's lifetime, at an assurance when given. */
    authenticate(
        subject: Subject,
        audience: PackageId,
        now: number,
        assurance?: AuthenticationAssurance,
    ): Authentication {
        const kind = principal.space.is(subject) ? SPACE_KEY : subject.type;

        return {
            caller: Caller.of(subject),
            credential: {
                kind,
                id: subject.id,
                audience,
                verifiedAt: now,
                expiresAt: now + TOKEN_LIFETIME_MILLISECONDS,
                ...(assurance === undefined ? {} : { assurance }),
            },
        };
    },
};
