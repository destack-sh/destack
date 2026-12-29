import { copyRequest } from "@destack/environment";
import {
    CallError,
    PackageMount,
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
import { RequestId } from "@destack/sync";
import type { WatchInput } from "../declare/collection.ts";
import { BridgeError } from "../error/error.ts";
import { type Source, source } from "../object/source.ts";
import bridgePackage from "../package.ts";
import { SourceDeclaration } from "./declaration.ts";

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
    ): Promise<Pick<WatchInput, "url" | "token"> | undefined> {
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
            url: `${origin}${mount}${owner}/${webhook.name}${path}`,
            token: await server.secret(path),
        };
    }

    /** Verify a delivery and wake its source. */
    readonly fetch: MountFetch = async (request, caller, context, store) => {
        try {
            // find the webhook of `/<package>/<name>/<source>`
            const mounted = PackageMount.of(request);
            const url = new URL(mounted?.request.url ?? request.url);
            const [, name = "", ...path] = url.pathname.split("/");
            const reference = { packageId: mounted?.packageId, name };
            const { server } = await this.#open(store, DeclarationReference.parse(reference));

            // serve the path below the webhook
            url.pathname = `/${path.join("/")}`;

            return await server.fetch(copyRequest(request, {}, url.href), caller, context, store);
        } catch (error) {
            return CallError.response(error, store.environment.telemetry);
        }
    };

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
        const watched = row && (await SourceDeclaration.open(store, row)).methods.watch?.webhook;
        const isWatching =
            watched !== undefined &&
            DeclarationReference.key(watched) === DeclarationReference.key(webhook);
        if (row === undefined || row.endedAt !== null || !isWatching) {
            throw BridgeError.of("SOURCE_NOT_FOUND", `source '${given ?? ""}' not found`);
        }

        // wake it
        const mutation = {
            id: RequestId.create(store.environment),
            calls: [source.call("wake", { ...source.target(row), cause: "report" })],
        };
        await store.mutate(store.as(source, store.clock.now()), mutation, { scope });
    }
}
