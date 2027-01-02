import { REPORT_ID, REPORT_TOKEN } from "@destack/connection/object";
import { copyRequest } from "@destack/environment";
import {
    CallError,
    PackageMount,
    TokenSignature,
    WEBHOOK_KIND,
    WebhookDescription,
    WebhookPath,
    type WebhookReceive,
    WebhookSignature,
} from "@destack/object";
import { type MountFetch, type ObjectStore, WebhookServer } from "@destack/object/server";
import type { ServerContext } from "@destack/object/workload";
import { DeclarationReference } from "@destack/package/declare";
import { schema } from "@destack/schema";
import { type Call, RequestId } from "@destack/sync";
import type { WatchInput } from "../declare/collection.ts";
import { BridgeError } from "../error/error.ts";
import { type Source, source } from "../object/source.ts";
import bridgePackage from "../package.ts";
import { SourceDeclaration } from "./declaration.ts";
import { isUnauthorized } from "./source.ts";

/** The name of the webhook for the reports about loans. */
const LOAN_NAME = "loan";

/** The path of a loan below its webhook. */
const LOAN_PATH = new WebhookPath("/{loan}");

/** The webhooks of bridges. */
export class SourceWebhook {
    /** The context of the installation. */
    readonly #context: Pick<ServerContext, "scope" | "url" | "resources" | "keys">;

    /** Serve the webhooks of an installation. */
    constructor(context: Pick<ServerContext, "scope" | "url" | "resources" | "keys">) {
        this.#context = context;
    }

    /** Read where a provider reports a source's changes, undefined without HTTPS. */
    async address(
        store: ObjectStore,
        id: Source["id"],
        webhook: DeclarationReference,
    ): Promise<Pick<WatchInput, "receiver" | "token"> | undefined> {
        // require an address that providers call
        const { url: origin } = this.#context;
        if (!origin.startsWith("https:")) {
            return undefined;
        }

        // write the path of the source
        const { template, server } = await this.#open(store, webhook);
        const path = template.format({ source: id });
        const bridge = PackageMount.path(bridgePackage.id);
        const mount = `${bridge}${bridgePackage.mounts.webhooks.path}`;
        const owner = PackageMount.path(webhook.packageId);

        return {
            receiver: `${origin}${mount}${owner}/${webhook.name}${path}`,
            token: await server.secret(path),
        };
    }

    /** Read where a client reports the changes of a lent account, undefined without HTTPS. */
    async loanAddress(id: string): Promise<Pick<WatchInput, "receiver" | "token"> | undefined> {
        // require an address that the lender's home calls
        const { url: origin } = this.#context;
        if (!origin.startsWith("https:")) {
            return undefined;
        }

        // write the path of the loan
        const path = LOAN_PATH.format({ loan: id });
        const mount = `${PackageMount.path(bridgePackage.id)}${bridgePackage.mounts.webhooks.path}`;

        return {
            receiver: `${origin}${mount}/${LOAN_NAME}${path}`,
            token: await this.#loanServer().secret(path),
        };
    }

    /** Verify a delivery and wake its source. */
    readonly fetch: MountFetch = async (request, caller, context, store) => {
        try {
            // find the webhook of `/<package>/<name>/<source>` or `/loan/<loan>`
            const mounted = PackageMount.of(request);
            const url = new URL(mounted?.request.url ?? request.url);
            const [, name = "", ...path] = url.pathname.split("/");
            const server =
                mounted === undefined && name === LOAN_NAME
                    ? this.#loanServer()
                    : (
                          await this.#open(
                              store,
                              DeclarationReference.parse({ packageId: mounted?.packageId, name }),
                          )
                      ).server;

            // serve the path below the webhook
            url.pathname = `/${path.join("/")}`;

            return await server.fetch(copyRequest(request, {}, url.href), caller, context, store);
        } catch (error) {
            return CallError.response(error, store.environment.telemetry);
        }
    };

    /** Open the server of the reports about loans. */
    #loanServer(): WebhookServer {
        return new WebhookServer(
            {
                package: bridgePackage,
                name: LOAN_NAME,
                template: LOAN_PATH,
                signature: new TokenSignature({ header: REPORT_TOKEN, id: [REPORT_ID] }),
                secret: null,
            },
            async ({ parameters }, store) =>
                await SourceWebhook.#wakeLoan(store, this.#context.scope, parameters["loan"]),
            this.#context,
        );
    }

    /** Open the server of a webhook from the manifest of its installed package. */
    async #open(
        store: ObjectStore,
        webhook: DeclarationReference,
    ): Promise<{ readonly template: WebhookPath; readonly server: WebhookServer }> {
        // read the declaration
        const { scope } = this.#context;
        const found = await SourceDeclaration.find(store, scope, WEBHOOK_KIND, webhook);
        const description = WebhookDescription.parse(found.description);
        const template = new WebhookPath(description.template);

        // verify its deliveries with a secret for each path
        const receive: WebhookReceive = async ({ parameters }) =>
            await SourceWebhook.#wake(store, scope, webhook, parameters["source"]);
        const server = new WebhookServer(
            {
                package: found.package,
                name: description.name,
                template,
                signature: WebhookSignature.of(description.signature),
                secret: null,
            },
            receive,
            this.#context,
        );

        return { template, server };
    }

    /** Wake a source that watches a webhook, refusing any other. */
    static async #wake(
        store: ObjectStore,
        scope: string,
        webhook: DeclarationReference,
        given: string | undefined,
    ): Promise<void> {
        // find the source
        const id = schema.identifier("source").safeParse(given).data;
        const row =
            id && (await store.database.snapshot().read(source.table).findFirst({ where: { id } }));
        const watched = row && (await SourceDeclaration.open(store, row)).methods.watch;
        const isWatching =
            watched?.by === "webhook" &&
            DeclarationReference.key(watched.webhook) === DeclarationReference.key(webhook);
        if (row === undefined || row.endedAt !== null || !isWatching) {
            throw BridgeError.of("SOURCE_NOT_FOUND", `source '${given ?? ""}' not found`);
        }

        // wake the source
        await SourceWebhook.#mutate(store, scope, [
            source.call("wake", { ...source.target(row), cause: "report" }),
        ]);
    }

    /** Wake the sources of a loan after a report, refusing a loan without an active source. */
    static async #wakeLoan(
        store: ObjectStore,
        scope: string,
        given: string | undefined,
    ): Promise<void> {
        // find the active sources of the loan
        const id = schema.identifier("loan").safeParse(given).data;
        const rows =
            id === undefined
                ? []
                : await store.database
                      .snapshot()
                      .read(source.table)
                      .findMany({ where: { endedAt: { isNull: true }, loan: { id } } });

        // refuse a loan without one
        if (rows.length === 0) {
            throw BridgeError.of("SOURCE_NOT_FOUND", `source of loan '${given ?? ""}' not found`);
        }

        // collect those that wait for a sign-in, and those that a client watches
        const waiting: Source[] = [];
        for (const row of rows) {
            if (
                isUnauthorized(row) ||
                (await SourceDeclaration.open(store, row)).methods.watch?.by === "client"
            ) {
                waiting.push(row);
            }
        }

        // wake them
        if (waiting.length > 0) {
            await SourceWebhook.#mutate(
                store,
                scope,
                waiting.map((row) =>
                    source.call("wake", { ...source.target(row), cause: "client" }),
                ),
            );
        }
    }

    /** Run calls as the sources. */
    static async #mutate(store: ObjectStore, scope: string, calls: readonly Call[]): Promise<void> {
        const mutation = { id: RequestId.create(store.environment), calls };
        await store.mutate(store.as(source, store.clock.now()), mutation, { scope });
    }
}
