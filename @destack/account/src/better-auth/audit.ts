import { HttpMethod } from "@destack/environment";
import { CallErrorCode, Failure } from "@destack/error";
import { AuditCaller, defineAuditAction } from "@destack/object";
import type { Outcome } from "@destack/sync";
import { AuditRecorder, type Journal } from "@destack/object/server";
import { Scope } from "@destack/sync";
import { present, schema, zip } from "@destack/schema";
import { SpanStatusCode, TelemetryScope, isSpanContextValid, type Span } from "@destack/telemetry";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, isAPIError } from "better-auth/api";
import { queueAfterTransactionHook } from "@better-auth/core/context";
import { principal, ANONYMOUS } from "@destack/access";
import type { Fetch } from "@destack/object";
import { sessionCreate } from "../object/session.ts";
import { PackageVersion } from "@destack/package";
import accountPackage from "../package.ts";
import { METADATA_PATHS } from "../authentication/path.ts";
import { ErrorResponse } from "../authentication/token.ts";

/** The authentication reads, which leave credentials and challenges unchanged. */
const READS = new Set([
    "/get-session",
    "/list-accounts",
    "/passkey/list-user-passkeys",
    "/oauth2/userinfo",
    ...METADATA_PATHS,
    "/ok",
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
    log(level: "debug" | "info" | "warn" | "error"): void {
        // route errors as warnings on the structured log
        const attributes = { "destack.authentication.level": level };
        if (level === "debug") {
            this.#scope.log.debug("destack.authentication.logged", attributes);
        } else if (level === "info") {
            this.#scope.log.info("destack.authentication.logged", attributes);
        } else {
            this.#scope.log.warn("destack.authentication.logged", attributes);
        }
    }

    /** Record an error as an exception, one of Better Auth's own as a diagnostic. */
    capture(error: unknown): void {
        if (isAPIError(error)) {
            this.log("error");
        } else {
            this.#scope.captureException(error);
        }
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
        const spanContext = span.spanContext();
        const recorder = new AuditRecorder(
            {
                caller,
                package: PackageVersion.of(accountPackage),
                scope: principal.user.is(caller.subject) ? caller.subject.id : Scope.universe.id,
                ...(isSpanContextValid(spanContext) ? { traceId: spanContext.traceId } : {}),
            },
            this.journal,
        );

        // answer reads without a record
        if (READS.has(route)) {
            return await BetterAuthAudit.#mark(request, await handler(request), span);
        }

        // run the request, then record its outcome
        const attempt = recorder.begin(authenticationRequest, {
            target: { type: "authentication-endpoint", id: route },
            details: { method: request.method },
        });
        const response = await BetterAuthAudit.#dispatch(request, handler, recorder, attempt, span);
        await recorder.append(
            recorder.finish(attempt, BetterAuthAudit.#outcome(request, response)),
        );

        return await BetterAuthAudit.#mark(request, response, span);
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

    /** Mark a response's status and a refusal's OAuth error on its span. */
    static async #mark(request: Request, response: Response, span: Span): Promise<Response> {
        // record the status, and the OAuth error of a refusal
        span.setAttribute("http.response.status_code", response.status);
        if (!BetterAuthAudit.#isRejected(request, response)) {
            return response;
        }

        // read the OAuth error from a redirect's query or a JSON body (RFC 6749 4.1.2.1, 5.2)
        const location = response.headers.get("location");
        const isJson =
            response.headers.get("content-type")?.startsWith("application/json") === true;
        const body: unknown =
            location === null && isJson ? await response.clone().json() : undefined;
        const carried =
            location !== null
                ? Object.fromEntries(new URL(location, request.url).searchParams)
                : body;
        const named = ErrorResponse.safeParse(carried);
        if (named.success) {
            const { error, error_description: description } = named.data;
            span.setAttributes({
                "error.type": error,
                ...(description === undefined ? {} : { "error.message": description }),
            });
        }

        return response;
    }

    /** Read a response's outcome, a rejecting redirect as unauthorized. */
    static #outcome(request: Request, response: Response): Outcome {
        const code = response.status >= 400 ? CallErrorCode.of(response.status) : "UNAUTHORIZED";

        return BetterAuthAudit.#isRejected(request, response)
            ? { kind: "failure", error: Failure.http(code, "authentication rejected") }
            : { kind: "success" };
    }

    /** Decide whether a response refuses the request. */
    static #isRejected(request: Request, response: Response): boolean {
        const location = response.headers.get("location");

        return (
            response.status >= 400 ||
            (location !== null && new URL(location, request.url).searchParams.has("error"))
        );
    }
}
