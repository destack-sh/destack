import { HttpMethod } from "@destack/environment";
import { CallErrorCode, Failure } from "@destack/error";
import { AuditCaller, defineAuditAction } from "@destack/object";
import type { Outcome } from "@destack/sync";
import { AuditRecorder, type Journal } from "@destack/object/server";
import { Scope } from "@destack/sync";
import { present, schema, zip } from "@destack/schema";
import {
    SpanStatusCode,
    SeverityNumber,
    TelemetryScope,
    isSpanContextValid,
    type Span,
} from "@destack/telemetry";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { queueAfterTransactionHook } from "@better-auth/core/context";
import { principal, ANONYMOUS } from "@destack/access";
import type { Fetch } from "@destack/object";
import { sessionCreate } from "../object/session.ts";
import { PackageVersion } from "@destack/package";
import accountPackage from "../package.ts";
import { METADATA_PATHS } from "../authentication/path.ts";

/** The authentication reads, which leave credentials and challenges unchanged. */
const READS = new Set([
    "/get-session",
    "/list-accounts",
    "/passkey/list-user-passkeys",
    "/oauth2/userinfo",
    ...METADATA_PATHS,
    "/ok",
]);

/** Authentication log severity in the shared telemetry model. */
const SEVERITIES = {
    debug: SeverityNumber.DEBUG,
    info: SeverityNumber.INFO,
    warn: SeverityNumber.WARN,
    error: SeverityNumber.ERROR,
};

/** A refused request's code and message. */
interface Refusal {
    /** The error code, such as `invalid_grant`. */
    readonly code: string;
    /** What went wrong, as the response says it. */
    readonly message: string;
}

/** A refusal's body: an OAuth error (RFC 6749 §5.2), or Better Auth's own error. */
const RefusalBody = schema.union([
    schema.object({ error: schema.string(), error_description: schema.string().exactOptional() }),
    schema.object({ code: schema.string(), message: schema.string() }),
]);

/** One authentication protocol request with its HTTP method. */
export const authenticationRequest = defineAuditAction({
    name: "authentication.request",
    target: schema.object({ type: schema.literal("authentication-endpoint"), id: schema.string() }),
    details: schema.object({ method: schema.string() }),
});

/** Record Better Auth's requests and the sessions it issues in the account database's journal. */
export class BetterAuthAudit {
    /** The journal of the account database's calls. */
    readonly journal: Journal;
    /** The path Better Auth answers below, the issuer's. */
    readonly basePath: string;
    /** The account's spans, durations and log records. */
    readonly #scope: TelemetryScope;

    /** Record authentication calls below a path in the account database's journal. */
    constructor(journal: Journal, basePath: string) {
        // take the journal and the path, and trace on the journal's telemetry
        this.journal = journal;
        this.basePath = basePath;
        this.#scope = TelemetryScope.of(
            PackageVersion.of(accountPackage),
            journal.environment.telemetry,
        );
    }

    /** Resolve the recorded caller of a request. */
    static caller(current: { user: { id: string } } | null): AuditCaller {
        return current === null
            ? { subject: ANONYMOUS }
            : {
                  subject: principal.user.reference(
                      Scope.universe.id,
                      schema.identifier("user").parse(current.user.id),
                  ),
              };
    }

    /** Record that Better Auth logged a diagnostic at a level, leaving out its message. */
    log(level: keyof typeof SEVERITIES): void {
        const { context, clock } = this.journal.environment.telemetry;
        this.#scope.logger.emit({
            eventName: "destack.authentication.logged",
            severityNumber: SEVERITIES[level],
            severityText: level.toUpperCase(),
            context: context.active(),
            timestamp: clock.now(),
            observedTimestamp: clock.now(),
        });
    }

    /** Record issued sessions after authentication plugins have completed their challenges. */
    plugin(): BetterAuthPlugin {
        return {
            id: "destack-audit",
            hooks: {
                after: [
                    {
                        matcher: (endpoint) =>
                            endpoint.context.newSession !== null &&
                            endpoint.context.newSession !== undefined,
                        handler: createAuthMiddleware(async (endpoint) => {
                            // record the sign-in for the new session
                            const current = present(
                                endpoint.context.newSession,
                                "the session a sign-in created",
                            );
                            const userId = schema.identifier("user").parse(current.user.id);
                            const sessionId = schema
                                .identifier("session")
                                .parse(current.session.id);
                            const recorder = new AuditRecorder(
                                {
                                    caller: BetterAuthAudit.caller(current),
                                    package: PackageVersion.of(accountPackage),
                                    scope: userId,
                                    sessionId,
                                },
                                this.journal,
                            );

                            // record the issued session's verified identity once the request commits
                            await queueAfterTransactionHook(async () => {
                                await this.journal.database.transaction((transaction) =>
                                    recorder.record(transaction, sessionCreate, {
                                        target: { type: "session", id: sessionId },
                                        details:
                                            endpoint.path === undefined
                                                ? {}
                                                : { path: endpoint.path },
                                        outcome: { kind: "success" },
                                    }),
                                );
                            });
                        }),
                    },
                ],
            },
        };
    }

    /** Trace a request and record its outcome once it ends. */
    async invoke(
        request: Request,
        caller: AuditCaller,
        routes: readonly string[],
        handler: Fetch,
    ): Promise<Response> {
        // match the request path against the audited routes
        const path = new URL(request.url).pathname.slice(this.basePath.length).split("/");
        const route = routes.find((candidate) => {
            const segments = candidate.split("/");

            return (
                segments.length === path.length &&
                zip(segments, path).every(
                    ([segment, expected]) => segment.startsWith(":") || segment === expected,
                )
            );
        });
        if (route === undefined) {
            return handler(request);
        }

        // run the route in its span below the request's server span, timed by route, method and status
        const method = HttpMethod.of(request.method);
        const attributes = {
            "http.route": `${this.basePath}${route}`,
            "http.request.method": method,
        };
        let status: number | undefined;
        const answered = () =>
            status === undefined
                ? attributes
                : { ...attributes, "http.response.status_code": status };

        return this.#scope.span(
            "destack.authentication.request",
            attributes,
            async (span) => {
                const response = await this.#record(request, route, caller, handler, span);
                status = response.status;

                return response;
            },
            { duration: { attributes: answered } },
        );
    }

    /** Record a request's outcome once it ends, a failure as an internal error. */
    async #record(
        request: Request,
        route: string,
        caller: AuditCaller,
        handler: Fetch,
        span: Span,
    ): Promise<Response> {
        // associate durable records with the verified caller and active trace
        const traced = span.spanContext();
        const recorder = new AuditRecorder(
            {
                caller,
                package: PackageVersion.of(accountPackage),
                scope: principal.user.is(caller.subject) ? caller.subject.id : Scope.universe.id,
                ...(isSpanContextValid(traced) ? { traceId: traced.traceId } : {}),
            },
            this.journal,
        );

        // answer reads without a record
        if (READS.has(route)) {
            const response = await handler(request);

            return BetterAuthAudit.#traced(
                response,
                await BetterAuthAudit.#refusal(request, response),
                span,
            );
        }

        // run the request, then record its outcome
        const attempt = recorder.begin(authenticationRequest, {
            target: { type: "authentication-endpoint", id: route },
            details: { method: request.method },
        });
        const response = await BetterAuthAudit.#dispatch(request, handler, recorder, attempt, span);
        const refusal = await BetterAuthAudit.#refusal(request, response);
        await recorder.append(
            recorder.finish(attempt, BetterAuthAudit.#outcome(response, refusal)),
        );

        return BetterAuthAudit.#traced(response, refusal, span);
    }

    /** Run a request, and record its failure. */
    static async #dispatch(
        request: Request,
        handler: Fetch,
        recorder: AuditRecorder,
        attempt: ReturnType<AuditRecorder["begin"]>,
        span: Span,
    ): Promise<Response> {
        try {
            return await handler(request);
        } catch (error) {
            // record the failure
            span.setStatus({ code: SpanStatusCode.ERROR });
            try {
                await recorder.append(
                    recorder.finish(attempt, {
                        kind: "failure",
                        error: Failure.http("INTERNAL_SERVER_ERROR", "internal error"),
                    }),
                );
            } catch (auditError) {
                throw new AggregateError(
                    [error, auditError],
                    "authentication and audit recording failed",
                    { cause: auditError },
                );
            }
            throw error;
        }
    }

    /** Mark a response's status on its span, and a refusal as an error with its reason. */
    static #traced(response: Response, refusal: Refusal | undefined, span: Span): Response {
        span.setAttribute("http.response.status_code", response.status);
        if (refusal !== undefined) {
            span.setAttributes({ "error.type": refusal.code, "error.message": refusal.message });
            span.setStatus({ code: SpanStatusCode.ERROR, message: refusal.message });
        }

        return response;
    }

    /** Read a response's outcome from its refusal. */
    static #outcome(response: Response, refusal: Refusal | undefined): Outcome {
        const code = response.status >= 400 ? CallErrorCode.of(response.status) : "UNAUTHORIZED";

        return refusal === undefined
            ? { kind: "success" }
            : {
                  kind: "failure",
                  error: Failure.http(
                      code,
                      `authentication rejected: ${refusal.message} (${refusal.code})`,
                  ),
              };
    }

    /** Read a refusal's code and message from a redirect or an error's body. */
    static async #refusal(request: Request, response: Response): Promise<Refusal | undefined> {
        // read a redirect's OAuth error (RFC 6749 §4.1.2.1)
        const location = response.headers.get("location");
        const query = location === null ? undefined : new URL(location, request.url).searchParams;
        const error = query?.get("error");
        if (error !== undefined && error !== null) {
            return { code: error, message: query?.get("error_description") ?? error };
        }
        // read an error response's body, keeping the response's own body unread
        else if (response.status >= 400) {
            const parsed = RefusalBody.safeParse(
                await response
                    .clone()
                    .json()
                    .catch(() => null),
            );

            // read a body other than an error, such as an empty one, as its status line
            if (!parsed.success) {
                const line = `${response.status} ${response.statusText}`.trim();

                return { code: CallErrorCode.of(response.status), message: line };
            }
            const body = parsed.data;

            return "error" in body
                ? { code: body.error, message: body.error_description ?? body.error }
                : { code: body.code, message: body.message };
        }

        return undefined;
    }
}
