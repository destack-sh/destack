import { SecretReading } from "@destack/resource";
import { CallError } from "../error/index.ts";
import type { WebhookVerifier } from "../webhook/signature.ts";
import type { Webhook, WebhookReceive } from "../webhook/webhook.ts";
import type { ServerContext } from "../workload/workload.ts";
import type { MountFetch } from "./implementation.ts";

/** The status of an accepted delivery (RFC 9110 15.3.3). */
const ACCEPTED = 202;

/** The status of a request of another method than a delivery's POST (RFC 9110 15.5.6). */
const METHOD_NOT_ALLOWED = 405;

/** The label of the secrets derived for paths. */
const SECRET_LABEL = "@destack/object/webhook";

/** A webhook as one installation answers it: each delivery verified, then received. */
export class WebhookServer {
    /** The served webhook. */
    readonly #webhook: Pick<Webhook, "package" | "name" | "template" | "signature" | "secret">;
    /** What takes the verified deliveries. */
    readonly #receive: WebhookReceive;
    /** The installation's resources and keys. */
    readonly #server: Pick<ServerContext, "resources" | "keys">;
    /** The verifier of the deliveries, which has the public keys of a sender. */
    #verify: WebhookVerifier | undefined;

    /** Answer a webhook's deliveries for an installation. */
    constructor(
        webhook: Pick<Webhook, "package" | "name" | "template" | "signature" | "secret">,
        receive: WebhookReceive,
        server: Pick<ServerContext, "resources" | "keys">,
    ) {
        this.#webhook = webhook;
        this.#receive = receive;
        this.#server = server;
    }

    /** Verify a delivery below the webhook's path with its secrets and hand it over. */
    readonly fetch: MountFetch = async (request, _caller, _context, store) => {
        // refuse a request that is no delivery
        if (request.method !== "POST") {
            return new Response(null, { status: METHOD_NOT_ALLOWED, headers: { allow: "POST" } });
        }

        try {
            // verify the delivery and hand it over
            const { signature, template } = this.#webhook;
            const receivedAt = store.clock.now();
            const { pathname } = new URL(request.url);
            const parameters = template.match(pathname);
            this.#verify ??= signature.verifier(store.environment);
            const delivery = await this.#verify(
                request,
                await this.#secrets(pathname),
                parameters,
                receivedAt,
            );
            await this.#receive(delivery, store);

            return new Response(null, { status: ACCEPTED });
        } catch (error) {
            return CallError.response(error, store.environment.telemetry);
        }
    };

    /** Derive the secret of a path, for a webhook without a bound one. */
    async secret(path: string): Promise<string> {
        // derive it for the package, the webhook and the path
        const { package: owner, name } = this.#webhook;
        const context = `${owner.id}/${name}${path}`;
        const secret = await this.#server.keys.derive({ label: SECRET_LABEL, context });

        return secret.toHex();
    }

    /** Read the bound secret's live versions, the current one first, or derive the path's. */
    async #secrets(path: string): Promise<readonly [string, ...string[]]> {
        // derive the secret of a webhook without a bound one
        const { secret } = this.#webhook;
        if (secret === null) {
            return [await this.secret(path)];
        }

        // read the bound versions
        const [current, ...previous] = await this.#server.resources.get(secret).versions();

        return [
            SecretReading.text(current),
            ...previous.map((reading) => SecretReading.text(reading)),
        ];
    }
}
