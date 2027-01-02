import { Caller, principal } from "@destack/access";
import accountPackage from "@destack/account/package";
import { Account, accreditation } from "@destack/account/object";
import { type Loan, loan } from "@destack/connection/object";
import type { Snapshot } from "@destack/db/database";
import type { Clock, Crypto, Network, Telemetry } from "@destack/environment";
import { Failure } from "@destack/error";
import { type Installation, installation } from "@destack/installation/object";
import {
    type CallInput,
    EVERY_SCOPE,
    type FindResult,
    ListPage,
    MAX_PAGE_LIMIT,
    type MethodCall,
    type MethodCallOf,
} from "@destack/object";
import { TelemetryScope } from "@destack/telemetry";
import type { ObjectStore } from "@destack/object/server";
import type { ServerContext } from "@destack/object/workload";
import { DeclarationReference } from "@destack/package/declare";
import { type JsonObject, JsonValue, nth, schema } from "@destack/schema";
import { packageObject } from "@destack/registry/object";
import { type Call, type ObjectReference, RequestId, Scope, Subject } from "@destack/sync";
import {
    ANSWER,
    BatchAnswer,
    Busy,
    COLLECTION_KIND,
    CollectionAccount,
    type CollectionCall,
    type CollectionDescription,
    Expired,
    FETCH,
    Listing,
    type ListInput,
    Missing,
    type ReadInput,
    Download,
    ProviderRequest,
    type RecordWrite,
    Unsupported,
    Watch,
    type WatchInput,
    WatchRefusal,
    type Step,
    type Write,
} from "../declare/collection.ts";
import { SOURCE_KIND } from "../declare/source.ts";
import { BridgeError } from "../error/error.ts";
import type { SourceProblem } from "../object/problem.ts";
import {
    type BridgePackage,
    type ProviderAppearance,
    type ProviderDescription,
    type Source,
    source,
} from "../object/source.ts";
import { PublicFile } from "./file.ts";
import { SourceAccount } from "./account.ts";
import { type FileReader, RequestBody } from "./body.ts";
import type { SourceDeclaration } from "./declaration.ts";
import { EncodedFile } from "./encoded.ts";
import { problemOf, unavailable } from "./problem.ts";
import type { SourceWebhook } from "./webhook.ts";

/** A minute in milliseconds. */
const MINUTE = 60_000;

/** The most bytes of a file: Gmail accepts emails of 50 MB. */
const MAX_FILE_BYTES = 50_000_000;

/** The accounts that publish bridges. */
const { account: publisher } = accountPackage.objects;

/** The most rows of a page. */
const PAGE = { limit: MAX_PAGE_LIMIT };

/** The answer to a watch of a loan. */
const LoanTarget = schema.looseObject({ target: schema.string().nullable() });

/** The environment that connects to providers. */
export interface ProviderEnvironment {
    /** The network. */
    readonly network: Network;
    /** The clock. */
    readonly clock: Clock;
    /** The WebCrypto for signatures. */
    readonly crypto: Crypto;
    /** The telemetry that failed runs log to. */
    readonly telemetry: Telemetry;
    /** Run an export of a bridge. */
    readonly run: NonNullable<ServerContext["run"]>;
    /** Lease the account of a loan. */
    readonly lease: typeof Provider.lease;
    /** The webhooks that providers call after changes. */
    readonly webhook: Pick<SourceWebhook, "address" | "loanAddress">;
    /** Report the changes of a lent account to an address. */
    readonly report: typeof Provider.report;
}

/** A collection of an installed bridge. */
interface BridgeCollection {
    /** The appearance of the bridge. */
    readonly appearance: ProviderAppearance;
    /** The collection. */
    readonly description: CollectionDescription;
    /** The collection of the parent records, absent for none. */
    readonly of?: CollectionDescription;
}

/** Where a space's installations are read. */
interface InstallationReader {
    /** Read a table of the space's database. */
    readonly read: Snapshot["read"];
    /** The space. */
    readonly scope: string;
}

/** Who a lent account is. */
export type LoanAccount = Pick<Loan, "subject" | "title">;

/** A provider, opened for one address. */
export class Provider {
    /** The environment. */
    readonly #environment: ProviderEnvironment;
    /** The bridge's collection. */
    readonly #collection: DeclarationReference;
    /** The address. */
    readonly #address: string;
    /** The account, absent for a public address. */
    readonly #account: SourceAccount | undefined;

    /** The limit of requests a minute, absent for none. */
    readonly #limit: number | undefined;
    /** The paths that take changes. */
    readonly #paths: readonly string[];
    /** The path at the origin of the API that takes files, absent for none. */
    readonly #upload: string | undefined;
    /** The earliest time of the next request. */
    #nextAt = 0;

    /** Open an address through a collection. */
    constructor(
        environment: ProviderEnvironment,
        collection: DeclarationReference,
        address: string,
        account: SourceAccount | undefined,
        {
            limit,
            paths = [],
            methods,
        }: Partial<Pick<SourceDeclaration, "limit" | "paths" | "methods">> = {},
    ) {
        // store the environment, the address, the account and what it may do
        this.#environment = environment;
        this.#collection = collection;
        this.#address = address;
        this.#account = account;
        this.#limit = limit;
        this.#paths = paths;
        this.#upload = methods?.create?.files?.path;
    }

    /** List one page. */
    async list(input: Omit<ListInput, "address">): Promise<Listing | Busy | Expired> {
        // repeat it once after its isolate ended, as a listing changes nothing at the provider
        const answer = await this.#run("list", input).catch(async (error: unknown) => {
            if (!isEnded(error)) {
                throw error;
            }

            return await this.#run("list", input);
        });

        return schema.union([Listing, Busy, Expired]).parse(answer);
    }

    /** Find a file of a record and read the bytes, refusing a file that is too large. */
    async read(
        input: Omit<ReadInput, "address">,
        signal: AbortSignal,
    ): Promise<Pick<Download, "name" | "type"> & { readonly body: AsyncIterable<Uint8Array> }> {
        // find the file
        const found = schema.union([Download, Missing, Busy]).parse(await this.#run("read", input));
        if (found.kind !== "file") {
            throw unavailable(found.kind === "busy" ? "Unreachable" : "Missing");
        } else if (found.size > MAX_FILE_BYTES) {
            throw BridgeError.of(
                "FILE_SIZE_INVALID",
                `file '${input.file}' is invalid: larger than ${MAX_FILE_BYTES} bytes`,
            );
        }

        // request the bytes within the limit
        const { name, type, path, property } = found;
        const account = this.#account;
        const url = `${account?.resource ?? this.#address}${path}`;
        if (!this.#covers({ url })) {
            throw BridgeError.of(
                "ADDRESS_INVALID",
                `address of file '${input.file}' is invalid: must be inside the collection`,
            );
        }
        await this.#pace(signal);
        const request = new Request(url, { signal });
        const response = await (account === undefined
            ? PublicFile.fetch(url, request, this.#environment)
            : account.fetch(request, this.#environment));

        // require a success
        const problem = problemOf(response.status);
        if (problem !== undefined || response.body === null || !response.ok) {
            await response.body?.cancel();
            throw unavailable(problem ?? "Invalid");
        }
        const body = property === null ? response.body : EncodedFile.read(response.body, property);

        return { name, type, body: limited(body, MAX_FILE_BYTES) };
    }

    /** List the first page for a preview, refusing a busy provider. */
    async preview(values: JsonObject): Promise<Listing> {
        const answer = await this.list({ cursor: null, values });
        if ("kind" in answer) {
            throw unavailable(answer.kind === "busy" ? "Unreachable" : "Invalid");
        }

        return answer;
    }

    /**
     * Send a batch of changes and handle each answer.
     *
     * An error in the bridge's code refuses only its own change.
     */
    async write(
        changes: readonly {
            /** The change. */
            readonly write: RecordWrite;
            /** Read a file to send. */
            readonly read: FileReader;
        }[],
        accept: (
            index: number,
            answer: Write | Step | Busy | { readonly kind: "failed" },
        ) => Promise<void>,
        report: (error: unknown) => void,
    ): Promise<void> {
        const take = async (
            input: JsonObject,
            problem: (change: number) => SourceProblem | undefined,
        ) => {
            // end the batch on a provider or account error
            const { index, answer: given, message = "" } = BatchAnswer.parse(input);
            const found = given === null ? problem(index) : undefined;
            if (found !== undefined && found !== "Invalid") {
                throw unavailable(found);
            }

            // report an error of the bridge
            if (given === null) {
                report(unavailable("Invalid", new TypeError(message)));
            }
            await accept(index, given ?? { kind: "failed" });
        };
        await this.#run(
            "write",
            { changes: JsonValue.of(changes.map(({ write }) => write)) },
            take,
            (change, key) => changes[change]?.read(key),
        );
    }

    /** Watch the address, absent where the provider refuses it now. */
    async watch(
        input: Omit<WatchInput, "address">,
    ): Promise<Watch | Unsupported | WatchRefusal | undefined> {
        // ask the provider
        const answer = await this.#run("watch", input).catch((error: unknown) => {
            if (BridgeError.is(error, "SOURCE_UNAVAILABLE")) {
                return undefined;
            }
            throw error;
        });
        if (answer === undefined) {
            return undefined;
        }

        // take a busy provider as one that refuses
        const watch = schema.union([Watch, Unsupported, WatchRefusal, Busy]).parse(answer);

        return "kind" in watch && watch.kind === "busy" ? undefined : watch;
    }

    /** End a watch. */
    async unwatch(state: Watch["state"]): Promise<void> {
        await this.#run("unwatch", { state }).catch((error: unknown) => {
            if (!BridgeError.is(error, "SOURCE_UNAVAILABLE")) {
                throw error;
            }
        });
    }

    /** Run an export of the collection, throwing a problem on errors. */
    async #run(
        method: CollectionCall["method"],
        input: JsonObject,
        take?: (
            input: JsonObject,
            problem: (change: number) => SourceProblem | undefined,
        ) => Promise<void>,
        read?: (change: number, key: string) => ReturnType<FileReader>,
    ): Promise<JsonValue> {
        // read the address and the account
        const [collection, address, account] = [this.#collection, this.#address, this.#account];

        // send requests and keep their problems, the last status and the last error
        const problems = new Map<number | undefined, SourceProblem | undefined>();
        const last: { host?: string; status?: number; error?: unknown } = {};
        const fetch = async (sent: JsonObject, signal: AbortSignal) => {
            // require the account's API and paths, or the host of the address
            const asked = ProviderRequest.parse(sent);
            const { url, headers = {}, method: verb = "GET", body, change } = asked;
            last.host = URL.parse(url)?.host ?? "";
            if (!this.#covers(asked)) {
                last.error = BridgeError.of(
                    "ADDRESS_INVALID",
                    `request '${verb}' '${url}' is invalid: must be inside the collection`,
                );
                throw last.error;
            }

            // note the problem of a failed request or body
            const note = (error: unknown) => {
                const isAway = BridgeError.is(error, "FILE_UNAVAILABLE");
                problems.set(change, isAway ? "Unreachable" : "Invalid");
                last.error = error;
            };

            // send the request within the limit
            await this.#pace(signal);
            problems.set(change, "Unreachable");
            try {
                const content =
                    body === undefined
                        ? undefined
                        : await RequestBody.of(body, (key) => read?.(change ?? 0, key));
                const request = new Request(url, {
                    method: verb,
                    headers,
                    signal,
                    ...(content === undefined ? {} : { body: content }),
                });
                const response = await (account === undefined
                    ? PublicFile.fetch(url, request, this.#environment)
                    : account.fetch(request, this.#environment));
                const { status } = response;
                last.status = status;
                problems.set(change, problemOf(status));

                // pass the response on
                return new Response(response.body && reportErrors(response.body, note), response);
            } catch (error) {
                note(error);
                throw error;
            }
        };

        // handle each answer of a batch
        let failure: { readonly error: unknown } | undefined;
        const answer = async (taken: JsonObject): Promise<null> => {
            try {
                await take?.(taken, (change) => problems.get(change));
            } catch (error) {
                failure ??= { error };
                throw error;
            }

            return null;
        };

        // run the export, and find the cause of an error
        try {
            return await this.#environment.run(
                collection.packageId,
                { subpath: `./collection/${collection.name}.handler`, name: "default" },
                [{ method, input: { address, ...input } }],
                { [FETCH]: fetch, [ANSWER]: answer },
                account?.key ?? address,
            );
        } catch (error) {
            if (failure !== undefined) {
                throw failure.error;
            }
            const own = isEnded(error)
                ? "Unreachable"
                : Failure.of(error).code === "NOT_FOUND"
                  ? "Uninstalled"
                  : "Invalid";
            const problem = problems.get(undefined) ?? own;

            // log the cause without its message, which can have content
            const { code, reason } = Failure.of(last.error ?? error);
            const { telemetry } = this.#environment;
            TelemetryScope.of(import.meta.destack.package, telemetry).log.warn(
                "destack.source.failed",
                {
                    "destack.source.collection": DeclarationReference.key(collection),
                    "destack.source.problem": problem,
                    "error.type": reason ?? code,
                    ...(last.host === undefined ? {} : { "server.address": last.host }),
                    ...(last.status === undefined
                        ? {}
                        : { "http.response.status_code": last.status }),
                },
            );
            throw unavailable(problem, error);
        }
    }

    /** Open the provider of a source, with the account, null for a public address. */
    static async open(
        environment: ProviderEnvironment,
        {
            store,
            row,
            now,
        }: { readonly store: ObjectStore; readonly row: Source; readonly now: number },
        declaration: SourceDeclaration,
    ): Promise<{
        readonly provider: Provider;
        readonly leased: Awaited<ReturnType<typeof Provider.lease>> | null;
    }> {
        // read a public address
        const { loan: lent, collection, address, delegator, subject, title } = row;
        if (lent === null) {
            const provider = new Provider(environment, collection, address, undefined, declaration);

            return { provider, leased: null };
        }

        // lease the account at its home
        const caller = store.as(source, now);
        const home = { scope: lent.scope, object: loan };
        const read: Snapshot["read"] = (table) => store.database.snapshot().read(table);
        const follower = await Provider.installation({ read, scope: row.scope }, row.definition);
        const known = title === null ? null : { subject, title };
        const leased = await environment.lease(
            lent,
            {
                personId: delegator.id,
                allows: (each) => follower !== undefined && Subject.same(each, follower),
                collection,
                known,
            },
            { query: (call) => store.query(caller, call, undefined, { home }), read },
        );

        // refuse another account
        if (known !== null && !Provider.isSame(known, leased.lent)) {
            throw unavailable("Unauthorized");
        }

        return {
            provider: new Provider(environment, collection, address, leased.account, declaration),
            leased,
        };
    }

    /** Report whether a request stays in the account's API, or at the origin of the address. */
    #covers(request: ProviderRequest): boolean {
        const { url, method = "GET", body } = request;

        // stay at the origin of a public address
        if (this.#account === undefined) {
            return URL.parse(url)?.origin === new URL(this.#address).origin && method === "GET";
        }
        // send files to the declared path alone
        else if (Array.isArray(body)) {
            return this.#upload !== undefined && this.#account.takes(request, this.#upload);
        } else {
            return this.#account.covers(request, this.#paths);
        }
    }

    /** Wait for the next request within the limit. */
    async #pace(signal: AbortSignal): Promise<void> {
        if (this.#limit === undefined) {
            return;
        }
        const { clock } = this.#environment;
        const at = Math.max(clock.now(), this.#nextAt);
        this.#nextAt = at + MINUTE / this.#limit;
        if (at > clock.now()) {
            await clock.sleep(at - clock.now(), signal);
        }
    }

    /** List the installed providers for an app, with the caller's loans. */
    static async all(
        call: MethodCallOf<typeof source, "providers", unknown>,
    ): Promise<ProviderDescription[]> {
        // find the follower, the collections and the caller's loans
        const collections = await Provider.collections(call, call.input.definition);
        const person = call.caller.subject;
        const follower = await Provider.installation(call, call.input.definition);
        if (follower === undefined) {
            throw unavailable("Uninstalled");
        }
        const isVisible = principal.user.is(person) && Provider.isFrom(call.caller, follower);
        const isLendable =
            isVisible && collections.some(({ description }) => description.account !== null);
        const lent = isLendable
            ? await call.query(
                  call.self,
                  loan.call("list", { scope: Account.home(Account.personal(person.id)) }),
              )
            : { items: [] };

        // describe each bridge once
        const borrower = Subject.parse(call.self.subject);
        const providers = new Map<string, ProviderDescription>();
        for (const { appearance, description, of } of collections) {
            const { installation: bridge } = appearance;
            const known = providers.get(bridge.id);
            const needs = [known?.account, of?.account, description.account].filter(
                (need) => need !== undefined && need !== null,
            );
            const [need = null] = needs;
            const scopes = [...new Set(needs.flatMap((each) => each.scopes))];
            const account = need === null ? null : { ...need, scopes };
            providers.set(bridge.id, {
                ...appearance,
                packageId: description.package.id,
                borrower,
                follower,
                publisher: nth(description.package.name.slice(1).split("/"), 0),
                account,
                collections: [
                    ...(known?.collections ?? []),
                    {
                        collection: DeclarationReference.of(description),
                        of: of === undefined ? null : DeclarationReference.of(of),
                        isPublic: description.account === null,
                    },
                ],
                loans: !isVisible
                    ? null
                    : lent.items
                          .filter(
                              (each) =>
                                  each.object.id === bridge.id &&
                                  Subject.same(each.installation, follower) &&
                                  account !== null &&
                                  CollectionAccount.matches(account, each),
                          )
                          .map((each) => ({
                              loan: loan.reference(each.scope, each.id),
                              title: each.title,
                          })),
            });
        }

        return [...providers.values()];
    }

    /** List the bridges of accredited publishers that a space can add for an app, by name. */
    static async bridges(
        call: MethodCallOf<typeof source, "bridges", unknown>,
    ): Promise<BridgePackage[]> {
        // read the accredited accounts
        const scope = Scope.universe.id;
        const accredited = await Array.fromAsync(
            ListPage.all(
                (input: CallInput<typeof accreditation, "list">) =>
                    call.queryRemote(accreditation.call("list", input), {
                        scope,
                        object: accreditation,
                    }),
                PAGE,
            ),
        );
        const accounts = accredited.map((each) => each.account.id);

        // read their public bridges as the installation
        const [bridges, publishers] = await Promise.all([
            Array.fromAsync(
                ListPage.all(
                    (input: CallInput<typeof packageObject, "list">) =>
                        call.queryRemote(packageObject.call("list", input), {
                            scope,
                            object: packageObject,
                        }),
                    {
                        ...PAGE,
                        spaceId: EVERY_SCOPE,
                        where: {
                            role: "bridge",
                            visibility: "public",
                            account: { id: { in: accounts } },
                        },
                        orderBy: { name: "asc" },
                    },
                ),
            ),
            Array.fromAsync(
                ListPage.all(
                    (input: CallInput<typeof publisher, "list">) =>
                        call.queryRemote(publisher.call("list", input), {
                            scope,
                            object: publisher,
                        }),
                    { ...PAGE, scope: EVERY_SCOPE, where: { id: { in: accounts } } },
                ),
            ),
        ]);
        const handles = new Map(publishers.map((each) => [each.id, each.handle]));

        // take those the space lacks
        const types = await Provider.#types(call, call.input.definition);
        const installed = await call
            .read(installation.table)
            .findMany({ where: { scope: call.scope, deletedAt: { isNull: true } } });
        const added = new Set<string>(installed.map(({ packageId }) => packageId));
        const fitting = bridges
            .filter(({ id }) => !added.has(id))
            .map((bridge) => ({
                bridge,
                provides: bridge.provides.filter((each) =>
                    types.has(DeclarationReference.key(each)),
                ),
            }))
            .filter(({ provides }) => provides.length > 0);

        // leave out a bridge whose publisher the space cannot read
        return fitting.flatMap(({ bridge, provides }) => {
            const { scope: home, id, name, title, description, icon, color } = bridge;
            const handle = handles.get(bridge.account.id);

            return handle === undefined
                ? []
                : [
                      {
                          package: packageObject.reference(home, id),
                          title: title ?? name,
                          publisher: handle,
                          isPublic: provides.every((each) => each.isPublic === true),
                          ...(description === null ? {} : { description }),
                          ...(icon === null || "file" in icon ? {} : { icon }),
                          ...(color === null ? {} : { color }),
                      },
                  ];
        });
    }

    /** Find the installation that declares a source, undefined without it. */
    static async installation(
        context: InstallationReader,
        { packageId }: DeclarationReference,
    ): Promise<ObjectReference | undefined> {
        const found = await Provider.#installation(context, packageId);

        return found && installation.reference(found.scope, found.id);
    }

    /** Find how the provider of a collection appears, undefined without its bridge. */
    static async find(
        context: InstallationReader,
        { packageId }: DeclarationReference,
    ): Promise<ProviderAppearance | undefined> {
        const found = await Provider.#installation(context, packageId);

        return found && Provider.appearance(found);
    }

    /** Find the installation of a package in a space, undefined without it. */
    static async #installation(
        context: InstallationReader,
        packageId: DeclarationReference["packageId"],
    ): Promise<Installation | undefined> {
        const where = { scope: schema.identifier("space").parse(context.scope), packageId };

        return await context.read(installation.table).findFirst({ where });
    }

    /** Describe how the provider of a bridge appears. */
    static appearance(bridge: Installation): ProviderAppearance {
        const { scope, id, title, name, icon, color } = bridge;

        return {
            installation: installation.reference(scope, id),
            title: title ?? name,
            // leave out a stored image, which only its readers can open
            ...(icon === null || "file" in icon ? {} : { icon }),
            ...(color === null ? {} : { color }),
        };
    }

    /** Report whether a call comes from an app, or from a person without any app. */
    static isFrom(
        caller: Pick<Caller, "subject" | "actors">,
        app: ObjectReference | undefined,
    ): boolean {
        const sender = Caller.sender(caller);

        return principal.user.is(sender) || (app !== undefined && Subject.same(sender, app));
    }

    /** Read the keys of the record types that an app's source reads. */
    static async #types(
        call: Pick<MethodCall, "declarations">,
        { packageId, name }: DeclarationReference,
    ): Promise<ReadonlySet<string>> {
        const declared = await call.declarations(SOURCE_KIND, packageId);

        return new Set(
            declared
                .filter((each) => each.name === name)
                .flatMap(({ description }) => description.inside)
                .map(({ type }) => DeclarationReference.key(type)),
        );
    }

    /** Find the installed collections for an app's source. */
    static async collections(
        call: Pick<MethodCall, "read" | "declarations" | "scope">,
        definition: DeclarationReference,
    ): Promise<BridgeCollection[]> {
        // find the collections with the record types of the app
        const types = await Provider.#types(call, definition);
        const installed = await call.read(installation.table).findMany({
            where: { scope: call.scope },
            orderBy: { packageId: "asc" },
        });
        const found: BridgeCollection[] = [];
        for (const bridge of installed) {
            const all = (await call.declarations(COLLECTION_KIND, bridge.packageId)).map(
                ({ description }) => description,
            );
            for (const description of all) {
                const of = all.find(({ name }) => name === description.of);
                if (description.types.some((type) => types.has(DeclarationReference.key(type)))) {
                    found.push({
                        appearance: Provider.appearance(bridge),
                        description,
                        ...(of === undefined ? {} : { of }),
                    });
                }
            }
        }

        return found;
    }

    /** Report the changes of a lent account to an address, returning the target, null for none. */
    static async report(
        store: ObjectStore,
        { scope, id }: Pick<Loan, "scope" | "id">,
        address: Pick<WatchInput, "receiver" | "token">,
    ): Promise<string | null> {
        // watch the loan as the sources
        const mutation = {
            id: RequestId.create(store.environment),
            calls: [loan.call("watch", { scope, id, ...address })],
        };
        const caller = store.as(source, store.clock.now());
        const [answer] = await store.mutate(caller, mutation);

        return LoanTarget.parse(answer).target;
    }

    /** Lease the account of a loan for a collection. */
    static async lease(
        reference: ObjectReference,
        options: {
            /** The person who lends the account. */
            readonly personId: string | undefined;
            /** Report whether an app may use the account. */
            readonly allows: (app: ObjectReference) => boolean;
            /** The collection. */
            readonly collection: DeclarationReference;
            /** The account that a source reads, null before its first lease. */
            readonly known: LoanAccount | null;
        },
        context: {
            /** Query as the installation that borrows the account. */
            readonly query: <Result>(call: Call<Result>) => Promise<Result>;
            /** Read rows of the space. */
            readonly read: Snapshot["read"];
        },
    ): Promise<{
        readonly account: SourceAccount;
        /** Who the account is. */
        readonly lent: LoanAccount;
        /** The loan, another one once the person connected the account again. */
        readonly loan: ObjectReference;
    }> {
        // read the loan, else the one that the person made for the same account since
        const { query, read } = context;
        const target = { scope: reference.scope, id: loan.identifier(reference.id) };
        const lent = await query(loan.call("get", target)).catch(async (error: unknown) => {
            if (Failure.of(error).code !== "NOT_FOUND") {
                throw error;
            }
            const again = await Provider.#lentAgain(reference.scope, options, context);
            if (again === undefined) {
                throw unavailable("Unauthorized", error);
            }

            return again;
        });

        // refuse loans of other people or bridges
        const bridge = await read(installation.table).findFirst({
            where: { id: installation.identifier(lent.object.id) },
        });
        if (
            options.personId !== lent.person.id ||
            bridge?.packageId !== options.collection.packageId
        ) {
            throw unavailable("Forbidden");
        }
        // require a loan of its own for each app
        else if (!options.allows(lent.installation)) {
            throw unavailable("Unauthorized");
        }

        // lease it
        const found = loan.reference(lent.scope, lent.id);

        return {
            account: await SourceAccount.lease(found, query),
            lent: { subject: lent.subject, title: lent.title },
            loan: found,
        };
    }

    /** Report whether two are one account, by the provider's identifier, else by the title. */
    static isSame(one: LoanAccount, other: LoanAccount): boolean {
        return one.subject === null && other.subject === null
            ? one.title === other.title
            : one.subject === other.subject;
    }

    /** Find the newest loan of the same account for the same person, app and bridge. */
    static async #lentAgain(
        home: string,
        { personId, allows, collection, known }: Parameters<typeof Provider.lease>[1],
        { query, read }: Parameters<typeof Provider.lease>[2],
    ): Promise<FindResult<typeof loan, typeof loan> | undefined> {
        // skip a source that never read its account
        if (known === null) {
            return undefined;
        }

        // list the loans in the person's home, and the installations of the bridge
        const { items } = await query(loan.call("list", { scope: home }));
        const where = { packageId: collection.packageId };
        const bridges = await read(installation.table).findMany({ where });
        const ids = new Set<string>(bridges.map(({ id }) => id));

        // take the newest of the same account
        return items
            .filter(
                (each) =>
                    Provider.isSame(known, each) &&
                    each.person.id === personId &&
                    ids.has(each.object.id) &&
                    allows(each.installation),
            )
            .toSorted((one, other) => other.createdAt - one.createdAt)[0];
    }
}

/** Report whether the isolate of a run ended, by its own run or another one. */
function isEnded(error: unknown): boolean {
    const { reason } = Failure.of(BridgeError.is(error) ? error.cause : error);

    return reason === "ISOLATE_UNAVAILABLE";
}

/** Pass a body on, and report the error that ends it. */
function reportErrors(
    body: ReadableStream<Uint8Array<ArrayBuffer>>,
    report: (error: unknown) => void,
): ReadableStream<Uint8Array<ArrayBuffer>> {
    const reader = body.getReader();

    return new ReadableStream({
        pull: async (controller) => {
            try {
                const { done, value } = await reader.read();
                if (done) {
                    controller.close();
                } else {
                    controller.enqueue(value);
                }
            } catch (error) {
                report(error);
                throw error;
            }
        },
        cancel: async (reason) => await reader.cancel(reason),
    });
}

/** Pass bytes on up to a limit. */
async function* limited(
    body: AsyncIterable<Uint8Array>,
    limit: number,
): AsyncGenerator<Uint8Array, void> {
    let size = 0;
    for await (const each of body) {
        size += each.byteLength;
        if (size > limit) {
            throw BridgeError.of(
                "FILE_SIZE_INVALID",
                `file is invalid: larger than ${limit} bytes`,
            );
        }
        yield each;
    }
}
