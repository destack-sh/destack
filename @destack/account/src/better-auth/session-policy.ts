import { createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import type { DatabaseConnection } from "@destack/db/database";
import { Session } from "../object/session.ts";
import type { BetterAuthPlugin } from "better-auth";
import type { Clock } from "@destack/environment";
import { refusing } from "./refusal.ts";
import {
    CALLBACK_PATH,
    CODE_SIGN_IN_PATH,
    FACTOR_ENROLLMENT_PATH,
    FACTOR_PATH,
    RECOVERY_CODES_PATH,
} from "../authentication/path.ts";

/** Authentication changes requiring a recent ceremony. */
const SENSITIVE_PATHS = new Set([
    FACTOR_ENROLLMENT_PATH,
    FACTOR_PATH,
    RECOVERY_CODES_PATH,
    "/link-social",
    "/unlink-account",
    "/change-email",
]);

/** Apply session policy after credential plugins resolve native and browser credentials. */
export function betterAuthSessionPolicy(
    database: DatabaseConnection,
    clock: Clock,
): BetterAuthPlugin {
    return {
        id: "destack-session",
        hooks: {
            before: [{ matcher: () => true, handler: requireLiveSession(database, clock) }],
            after: [{ matcher: () => true, handler: recordAuthenticationMethod(clock) }],
        },
    };
}

/** Enforce shared suspension and revocation before authentication endpoints run. */
function requireLiveSession(database: DatabaseConnection, clock: Clock) {
    return createAuthMiddleware(async (context) => {
        // skip sign-out
        const path = context.path;
        if (path === "/sign-out") {
            return;
        }

        // resolve the session cookie
        const current = await getSessionFromCtx(context, { disableRefresh: true });

        // pass a request without a session
        if (current === null) {
            return;
        }

        // cache the resolved session for the endpoint
        context.context.session = current;

        // check authoritative revocation, and a confirmed person for a sensitive change
        const now = clock.now();
        await refusing(async () => {
            const live = await Session.read(current.session.id, database, now);
            if (path !== undefined && SENSITIVE_PATHS.has(path)) {
                Session.requireSudo(live, now);
            }
        });
    });
}

/** Record a first factor's method only after its protocol succeeds. */
function recordAuthenticationMethod(clock: Clock) {
    return createAuthMiddleware(async (context) => {
        // ignore registration, failures and challenges without a session
        const path = context.path;
        if (path === undefined) {
            return;
        }

        // take the verified method of a completed protocol
        const method = path.startsWith(CALLBACK_PATH)
            ? "oauth"
            : path === CODE_SIGN_IN_PATH
              ? "email-otp"
              : undefined;
        const result = context.context.returned;
        if (method === undefined || (isAPIError(result) && result.statusCode >= 400)) {
            return;
        }

        // find the session the protocol created
        const current = context.context.newSession;
        if (current === null || current === undefined) {
            return;
        }

        // retain the verified method through Better Auth's session store
        await context.context.internalAdapter.updateSession(current.session.token, {
            authenticatedAt: clock.now(),
            authenticationMethod: method,
        });
    });
}
