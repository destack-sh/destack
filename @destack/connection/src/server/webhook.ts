import { copyRequest } from "@destack/environment";
import { CallError, WebhookPath, WebhookSignature } from "@destack/object";
import { type MountFetch, type ObjectStore, WebhookServer } from "@destack/object/server";
import type { ServerContext } from "@destack/object/workload";
import { canonicalize, type JsonValue, schema } from "@destack/schema";
import { ConnectionError } from "../error/error.ts";
import { integration, type IntegrationWebhook } from "../object/integration.ts";
import { watch } from "../object/watch.ts";
import connectionPackage from "../package.ts";
import { Runner } from "./token.ts";

/** The label of the digests of accounts. */
const ACCOUNT_LABEL = "@destack/connection/account";

/** The path below the integration, which takes every report. */
const REPORT_PATH = new WebhookPath("/");

/** An object of a JSON document. */
const JsonMembers = schema.record(schema.string(), schema.json());

/** The server of each integration's webhook, which takes the reports for all accounts. */
export class IntegrationWebhookServer {
    /** The resources and keys of the installation. */
    readonly #context: Pick<ServerContext, "resources" | "keys">;
    /** The server of each integration, with the canonical form of the webhook. */
    readonly #servers: Map<string, { readonly key: string; readonly server: WebhookServer }>;

    /** Serve the webhooks of an installation. */
    constructor(context: Pick<ServerContext, "resources" | "keys">) {
        this.#context = context;
        this.#servers = new Map();
    }

    /** Digest an account of an integration, which the store has in place of the account. */
    async digest(id: string, account: string): Promise<string> {
        const context = `${id}:${account}`;
        const digest = await this.#context.keys.derive({ label: ACCOUNT_LABEL, context });

        return digest.toHex();
    }

    /** Verify a report at `/<integration>` and mark the watches of its account. */
    readonly fetch: MountFetch = async (request, caller, context, store) => {
        try {
            // find the integration
            const url = new URL(request.url);
            const id = schema.identifier("integration").safeParse(url.pathname.slice(1)).data;
            const row =
                id &&
                (await store.database
                    .snapshot()
                    .read(integration.table)
                    .findFirst({ where: { id } }));
            if (row === undefined || row.webhook === null) {
                throw ConnectionError.of(
                    "INTEGRATION_NOT_FOUND",
                    `integration '${url.pathname.slice(1)}' with a webhook not found`,
                );
            }

            // serve the path below the integration
            const server = this.#server(row.id, row.webhook);
            url.pathname = REPORT_PATH.template;

            return await server.fetch(copyRequest(request, {}, url.href), caller, context, store);
        } catch (error) {
            return CallError.response(error, store.environment.telemetry);
        }
    };

    /** Open the server of a webhook, again only after a change. */
    #server(id: string, webhook: IntegrationWebhook): WebhookServer {
        // return the one of the same webhook
        const key = canonicalize(webhook);
        const known = this.#servers.get(id);
        if (known?.key === key) {
            return known.server;
        }

        // open a new one
        const server = new WebhookServer(
            {
                package: connectionPackage,
                name: id,
                template: REPORT_PATH,
                signature: WebhookSignature.of(webhook.signature),
                secret: null,
            },
            async ({ payload }, store) => {
                const account = IntegrationWebhookServer.account(webhook, payload);
                await IntegrationWebhookServer.#mark(store, await this.digest(id, account));
            },
            this.#context,
        );
        this.#servers.set(id, { key, server });

        return server;
    }

    /** Mark each watch of an account as reported. */
    static async #mark(store: ObjectStore, account: string): Promise<void> {
        const runner = Runner.of(store);
        const rows = await runner.read(watch.table).findMany({ where: { account } });
        if (rows.length > 0) {
            await runner.mutate(
                runner.self,
                rows.map((row) =>
                    watch.call("update", { ...watch.target(row), reportedAt: runner.now }),
                ),
            );
        }
    }

    /** Read the account of a report, refusing a report without one. */
    static account({ account }: IntegrationWebhook, payload: JsonValue): string {
        // read the value, or the one inside its JSON
        const { pointer, inside } = account;
        const value = IntegrationWebhookServer.#find(payload, pointer);
        const found =
            inside === undefined
                ? value
                : IntegrationWebhookServer.#find(IntegrationWebhookServer.#decode(value), inside);

        return IntegrationWebhookServer.#text(found);
    }

    /** Read the account in an answer about a token, refusing an answer without one. */
    static identity({ identity }: IntegrationWebhook, answer: JsonValue): string {
        return IntegrationWebhookServer.#text(
            IntegrationWebhookServer.#find(answer, identity.pointer),
        );
    }

    /** Require a text as account. */
    static #text(value: JsonValue | undefined): string {
        if (typeof value !== "string" || value === "") {
            throw ConnectionError.of("REPORT_INVALID", "report is invalid: must have an account");
        }

        return value;
    }

    /** Decode JSON in Base64 of either alphabet, undefined for other values. */
    static #decode(value: JsonValue | undefined): JsonValue | undefined {
        // leave other values
        if (typeof value !== "string") {
            return undefined;
        }

        // read either alphabet
        try {
            const encoded = value.replaceAll("+", "-").replaceAll("/", "_");
            const bytes = Uint8Array.fromBase64(encoded, { alphabet: "base64url" });

            return schema.json().parse(JSON.parse(new TextDecoder().decode(bytes)));
        } catch {
            return undefined;
        }
    }

    /** Find the value at a pointer of object members (RFC 6901), undefined without one. */
    static #find(document: JsonValue | undefined, pointer: string): JsonValue | undefined {
        const names = pointer
            .slice(1)
            .split("/")
            .map((name) => name.replaceAll("~1", "/").replaceAll("~0", "~"));

        return names.reduce<JsonValue | undefined>((value, name) => {
            const members = JsonMembers.safeParse(value).data;

            return members !== undefined && Object.hasOwn(members, name)
                ? members[name]
                : undefined;
        }, document);
    }
}
