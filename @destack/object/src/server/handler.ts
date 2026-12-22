import type { Environment } from "@destack/environment";
import { CallError } from "../error/index.ts";
import { ObjectError } from "../error/error.ts";
import { OpenAPIHandler, type OpenAPIHandlerOptions } from "@orpc/openapi/fetch";
import { StandardRPCHandler } from "@orpc/server/standard";
import {
    type AnyProcedure,
    isProcedure,
    isLazy,
    type AnyRouter,
    type Lazyable,
    type Context,
    type Router,
} from "@orpc/server";
import type { ProcedureAccess, ProcedureRouter } from "../procedure/index.ts";
import { ProcedureMetadata, EDITION_HEADER, VERSION_HEADER } from "../procedure/procedure.ts";
import {
    type JsonSchema,
    mapValues,
    present,
    Edition,
    schema,
    toJsonSchema,
    Version,
} from "@destack/schema";
import { Expression } from "@destack/db";
import type { PackageVersion } from "@destack/package";
import type { Package } from "../declare/package.ts";

import type { Health } from "./health.ts";
import { ProcedureCall, type ProcedureAudit, type ProcedureContext } from "./procedure.ts";
import { traceCalls } from "../procedure/telemetry.ts";
import { SmartCoercionPlugin } from "@orpc/json-schema";
import type { ConditionalSchemaConverter, JSONSchema } from "@orpc/openapi";

/** An input as a request decodes it before coercion: a JSON object. */
const JsonInput = schema.jsonObject();

/** Read a Destack JSON Schema as oRPC's declaration of the same draft 2020-12 document. */
function toOpenApiSchema(description: JsonSchema): Exclude<JSONSchema, boolean> {
    return mapValues<JsonSchema, Exclude<JSONSchema, boolean>>(description, (entry) => entry);
}

/** Implement a package's procedures. */
export { createRouterClient, implement } from "@orpc/server";

/** Precomputed metadata and access requirements for one procedure. */
interface ProcedureEntry {
    /** The declared procedure metadata. */
    readonly meta: ProcedureMetadata;
    /** The access requirements passed to ProcedureCall. */
    readonly access: ProcedureAccess;
    /** The highest input edition this procedure serves. */
    readonly servedEdition: number;
}

/** Maximum distinct version headers cached per handler instance. */
const VERSION_CACHE_LIMIT = 64;

/** Dispatch requests to a package's procedures. */
export class RequestHandler<State extends RequestState> extends OpenAPIHandler<State> {
    /** The health. */
    readonly health: Health;
    /** The options and connection router used to build the RPC handler on first connection. */
    readonly #connectionOptions:
        | {
              readonly router: Router<ProcedureRouter, State>;
              readonly options: HandlerOptions<State>;
              readonly versions: Map<string, Version | undefined>;
          }
        | undefined;
    /** The cached connection RPC handler, built on first connection. */
    #connections: StandardRPCHandler<State> | undefined;

    /** The procedures a connection calls, checked and traced as requests are, absent for none. */
    get connections(): StandardRPCHandler<State> | undefined {
        // build the connection RPC handler once on first use
        if (this.#connections === undefined && this.#connectionOptions !== undefined) {
            this.#connections = RequestHandler.forConnections(
                this.#connectionOptions.router,
                this.#connectionOptions.options,
                this.#connectionOptions.versions,
            );
        }

        return this.#connections;
    }

    /** Create the handler. */
    constructor(router: Router<ProcedureRouter, State>, options: HandlerOptions<State>) {
        // reject missing enforcement, and collect the payloads and each procedure's requirements
        const metas = new Map<string, ProcedureEntry>();
        const versions = new Map<string, Version | undefined>();
        const payloads = new Set(
            RequestHandler.#checkAccess(router, options, [], new Set(), metas),
        );

        // report failures and extract trace context
        super(router, {
            ...options,
            plugins: [
                new SmartCoercionPlugin({
                    schemaConverters: [RequestHandler.#converter(payloads)],
                }),
                RequestHandler.#releasePlugin<State>(
                    options.package,
                    metas,
                    versions,
                    options.environment.telemetry,
                ),
                ...(options.plugins ?? []),
            ],
            clientInterceptors: [
                ...RequestHandler.#callInterceptors(options, metas, versions),
                ...(options.clientInterceptors ?? []),
            ],

            adapterInterceptors: [...(options.adapterInterceptors ?? [])],
        });
        this.health = options.health;

        // defer connection RPC handler construction until a connection actually upgrades
        const { connections } = options;
        this.#connectionOptions =
            connections === undefined ? undefined : { router: connections, options, versions };
    }

    /** Build the handler of a connection's calls, checked and traced as requests are. */
    static forConnections<State extends RequestState>(
        connections: Router<ProcedureRouter, State>,
        options: HandlerOptions<State>,
        versions: Map<string, Version | undefined> = new Map(),
    ): StandardRPCHandler<State> {
        // reject missing enforcement, and collect each procedure's requirements
        const metas = new Map<string, ProcedureEntry>();
        RequestHandler.#checkAccess(connections, options, [], new Set(), metas);

        return new StandardRPCHandler(connections, {
            plugins: [
                RequestHandler.#releasePlugin<State>(
                    options.package,
                    metas,
                    versions,
                    options.environment.telemetry,
                ),
            ],
            clientInterceptors: [
                ...RequestHandler.#callInterceptors(options, metas, versions),
                ...(options.clientInterceptors ?? []),
            ],
        });
    }

    /** Convert a procedure's payload schema for HTTP decoding once a request needs it. */
    static #converter(payloads: ReadonlySet<schema.Schema>): ConditionalSchemaConverter {
        const converted = new WeakMap<schema.Schema, [boolean, Exclude<JSONSchema, boolean>]>();

        return {
            condition: (validator) => validator instanceof schema.Schema,
            convert: (validator) => {
                // refuse a schema none of the procedures takes or answers
                if (!(validator instanceof schema.Schema) || !payloads.has(validator)) {
                    throw new TypeError("the handler only converts its procedures' payloads");
                }
                const cached = converted.get(validator);
                if (cached !== undefined) {
                    return cached;
                }
                const entry: [boolean, Exclude<JSONSchema, boolean>] = [
                    true,
                    toOpenApiSchema(toJsonSchema(validator)),
                ];
                converted.set(validator, entry);

                return entry;
            },
        };
    }

    /** Refuse unserved releases and convert earlier inputs as JSON. */
    static #releasePlugin<State extends RequestState>(
        served: Package,
        metas: ReadonlyMap<string, ProcedureEntry>,
        versions: Map<string, Version | undefined>,
        telemetry: Environment["telemetry"],
    ): NonNullable<OpenAPIHandlerOptions<State>["plugins"]>[number] {
        return {
            order: 1,
            init: (handler) => {
                handler.clientInterceptors ??= [];
                handler.clientInterceptors.unshift((call) => {
                    // refuse releases the procedure's package does not serve, and convert earlier inputs as JSON
                    const entry = RequestHandler.#meta(metas, call.path);
                    RequestHandler.#requireRelease(
                        call.context.request,
                        entry.meta.package,
                        served,
                        versions,
                    );
                    const input = RequestHandler.#convert(
                        call.procedure,
                        entry,
                        call.input,
                        RequestHandler.#requireEdition(call.context.request, entry),
                    );

                    return call.next({ ...call, input });
                });

                // report the release checks' failures as procedures report theirs, passing reported ones on
                handler.clientInterceptors.unshift(async (call) => {
                    try {
                        return await call.next();
                    } catch (error) {
                        throw CallError.is(error) ? error : CallError.report(error, telemetry);
                    }
                });
            },
        };
    }

    /** Trace each call with the caller's release, and check access before its handler. */
    static #callInterceptors<State extends RequestState>(
        options: HandlerOptions<State>,
        metas: ReadonlyMap<string, ProcedureEntry>,
        versions: Map<string, Version | undefined>,
    ): NonNullable<OpenAPIHandlerOptions<State>["clientInterceptors"]> {
        const trace = traceCalls("server", "orpc", options.environment);

        return [
            (call) =>
                trace(call.path, () => call.next(), {
                    labels: {
                        "destack.caller.version": RequestHandler.#observedRelease(
                            call.context.request,
                            versions,
                        ),
                    },
                    signal: call.signal,
                }),
            async (interception) => {
                // check access before the handler
                const { access } = RequestHandler.#meta(metas, interception.path);
                const procedure: ProcedureContext<State> = {
                    access,
                    path: interception.path,
                    input: interception.input,
                    request: interception.context,
                    ...(interception.signal === undefined ? {} : { signal: interception.signal }),
                };

                return new ProcedureCall(procedure, options).run(() => interception.next());
            },
        ];
    }

    /** Answer probes before dispatching. */
    override async handle(
        ...args: Parameters<OpenAPIHandler<State>["handle"]>
    ): ReturnType<OpenAPIHandler<State>["handle"]> {
        // answer probes
        const response = this.health.probe(args[0]);
        if (response) {
            return { matched: true, response };
        }

        return super.handle(...args);
    }

    /** Parse and cache a version header value per handler instance. */
    static #parseVersion(
        header: string,
        versions: Map<string, Version | undefined>,
    ): Version | undefined {
        if (versions.has(header)) {
            return versions.get(header);
        }
        const parsed = Version.safeParse(header).data;
        if (versions.size < VERSION_CACHE_LIMIT) {
            versions.set(header, parsed);
        }

        return parsed;
    }

    /** Read a request's release for telemetry, bounded to releases and two markers. */
    static #observedRelease(request: Request, versions: Map<string, Version | undefined>): string {
        const header = request.headers.get(VERSION_HEADER);

        return header === null
            ? "absent"
            : RequestHandler.#parseVersion(header, versions) !== undefined
              ? header
              : "invalid";
    }

    /** Require a request's release, refusing one the served package retired. */
    static #requireRelease(
        request: Request,
        defining: PackageVersion,
        served: Package,
        versions: Map<string, Version | undefined>,
    ): Version {
        // read the caller's release, and the oldest one a served package's procedures take
        const header = request.headers.get(VERSION_HEADER);
        const caller = header === null ? undefined : RequestHandler.#parseVersion(header, versions);
        const { name } = defining;
        const since = defining.id === served.id ? served.since : undefined;

        // require a release
        if (header === null) {
            throw ObjectError.of(
                "VERSION_REQUIRED",
                `'${VERSION_HEADER}' for package '${name}' is required`,
            );
        }
        // refuse a header that is not a release
        else if (caller === undefined) {
            throw ObjectError.of(
                "VERSION_INVALID",
                `${VERSION_HEADER} '${header}' is invalid: must be a version`,
            );
        }
        // refuse a retired release
        else if (since !== undefined && Version.compare(caller, since) < 0) {
            throw ObjectError.of(
                "VERSION_BLOCKED",
                `cannot call package '${name}': retired releases before '${since}'`,
            );
        }

        return caller;
    }

    /** Read the edition of a procedure's input its caller was built against. */
    static #requireEdition(request: Request, entry: ProcedureEntry): number {
        // require an edition up to the one served
        const header = request.headers.get(EDITION_HEADER);
        const served = entry.servedEdition;
        const caller = header === null || header.length === 0 ? NaN : Number(header);
        if (!Number.isInteger(caller) || caller < 1 || caller > served) {
            throw ObjectError.of(
                "VERSION_INVALID",
                `${EDITION_HEADER} '${header}' is invalid: must be an edition up to '${served}'`,
            );
        }

        return caller;
    }

    /** Convert an input of an earlier edition through each later edition's conversion. */
    static #convert(
        procedure: AnyProcedure,
        entry: ProcedureEntry,
        input: unknown,
        caller: number,
    ): unknown {
        // take an input of this edition as it is
        const convert = entry.meta.convert;
        const served = entry.servedEdition;
        if (
            convert === undefined ||
            caller === served ||
            Edition.between(convert, caller, served).length === 0
        ) {
            return input;
        }

        // require a decoded JSON object input and assign each release's fields in order
        const decoded = JsonInput.safeParse(input);
        if (!decoded.success) {
            throw ObjectError.of(
                "CONVERSION_INVALID",
                "converted input is invalid: must be a JSON object",
            );
        }
        const converted = Expression.upgrade(convert, decoded.data, caller, served);

        // take only the fields this release declares and the earlier ones the conversions read
        const inputSchema: unknown = procedure["~orpc"].inputSchema;
        const shape =
            typeof inputSchema === "object" &&
            inputSchema !== null &&
            "shape" in inputSchema &&
            typeof inputSchema.shape === "object" &&
            inputSchema.shape !== null
                ? inputSchema.shape
                : undefined;

        return shape === undefined
            ? converted
            : Object.fromEntries(Object.entries(converted).filter(([field]) => field in shape));
    }

    /** Read the requirements the handler recorded for the procedure at a path of its router. */
    static #meta(
        metas: ReadonlyMap<string, ProcedureEntry>,
        path: readonly string[],
    ): ProcedureEntry {
        return present(
            metas.get(path.join(".")),
            `the requirements of procedure ${path.join(".")}`,
        );
    }

    /** Require enforcement for every procedure, recording its requirements by path. */
    static #checkAccess<State extends Context>(
        router: Lazyable<AnyRouter>,
        options: Pick<HandlerOptions<State>, "authorize" | "audit">,
        path: readonly string[],
        ancestors: Set<object>,
        metas: Map<string, ProcedureEntry>,
    ): schema.Schema[] {
        // reject lazy routers
        if (isLazy(router)) {
            throw new TypeError("procedures must be declared before hosting");
        }

        // reject a router that contains itself
        if (ancestors.has(router)) {
            throw new TypeError("routers must not contain cycles");
        }

        // require the callbacks each procedure needs
        if (isProcedure(router)) {
            const meta = ProcedureMetadata.of(router);
            const { convert: _convert, package: _package, ...access } = meta;
            metas.set(path.join("."), {
                meta,
                access,
                servedEdition: Edition.of(meta.convert ?? {}),
            });
            if (
                (meta.authentication !== "public" || meta.permission !== "anyone") &&
                !options.authorize
            ) {
                throw new TypeError("protected procedures require authorization");
            }
            if (meta.audit !== false && !options.audit) {
                throw new TypeError("audited procedures require audit recording");
            }

            // collect the payloads the HTTP layer decodes
            const { inputSchema, outputSchema } = router["~orpc"];

            return [inputSchema, outputSchema].filter(
                (payload) => payload instanceof schema.Schema,
            );
        }
        // check nested routers
        else {
            ancestors.add(router);
            const described = Object.entries(router).flatMap(([name, child]) =>
                RequestHandler.#checkAccess(child, options, [...path, name], ancestors, metas),
            );
            ancestors.delete(router);

            return described;
        }
    }
}

/** The state of every call of a request handler: at least its request. */
export type RequestState = Context & { readonly request: Request };

/** The options of a request handler. */
export interface HandlerOptions<State extends Context> extends OpenAPIHandlerOptions<State> {
    /** The package the handler serves, with the release callers must use. */
    package: Package;
    /** The health. */
    health: Health;
    /** The environment calls run in, whose tracers, meters and clock time them. */
    readonly environment: Environment;
    /** Authorize a call. */
    authorize?(call: ProcedureContext<State>): Promise<void>;
    /** Record an audit event. */
    audit?(event: ProcedureAudit<State>): Promise<void>;
    /** The procedures a connection calls over its socket alone, absent for none. */
    readonly connections?: Router<ProcedureRouter, State>;
}

export type { Context, Middleware, Router } from "@orpc/server";
