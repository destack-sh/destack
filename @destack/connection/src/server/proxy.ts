import type { Environment } from "@destack/environment";
import { Token } from "../credential/credential.ts";
import { ConnectionError } from "../error/error.ts";
import { type Integration, integration, IntegrationIssuer } from "../object/integration.ts";
import { AuthorizationGrant } from "../oauth/grant.ts";
import {
    type AuthorizationClient,
    type AuthorizationPage,
    AuthorizationServer,
    DeviceAuthorization,
} from "../oauth/server.ts";
import { schema } from "@destack/schema";
import type { Fetch } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import type { ObjectRemote } from "@destack/object/client";

/** The authorization server of an integration that another home stores, reached through it. */
export class AuthorizationProxy implements AuthorizationClient {
    /** The issuer identifier. */
    readonly issuer: string;
    /** The endpoints. */
    readonly endpoints: Integration["endpoints"];
    /** The integration. */
    readonly #reference: ObjectReference;
    /** The connections of the integration's home. */
    readonly #home: ObjectRemote;
    /** The server as the public client writes its pages. */
    readonly #pages: AuthorizationServer;

    /** Call a replicated integration's server through its primary, at the time of the work. */
    constructor(
        row: Integration,
        reference: ObjectReference,
        home: ObjectRemote,
        fetch: Fetch,
        now: number,
        environment: Pick<Environment, "crypto" | "random">,
    ) {
        // take the server, the integration and its primary
        this.issuer = IntegrationIssuer.url(row.issuer);
        this.endpoints = row.endpoints;
        this.#reference = reference;
        this.#home = home;

        // write pages as the public client, which needs no secret
        this.#pages = new AuthorizationServer({
            issuer: this.issuer,
            endpoints: row.endpoints,
            client: { clientId: row.clientId, authentication: row.authentication },
            fetch,
            now,
            environment,
        });
    }

    /** Write the authorization page a person approves a code grant on. */
    authorizationUrl(request: AuthorizationPage): URL {
        return this.#pages.authorizationUrl(request);
    }

    /** Request a token through the primary, refusing grants without possession. */
    async token(grant: Readonly<Record<string, string>>): Promise<Token> {
        // refuse a grant that only the home may present
        const parsed = AuthorizationGrant.safeParse(grant);
        if (!parsed.success) {
            throw ConnectionError.of(
                "PRIMARY_DENIED",
                `grant '${grant["grant_type"] ?? "missing"}' is forbidden: only the primary of integration '${this.#reference.id}' requests it`,
            );
        }

        // ask the home, which authenticates as the client
        const { scope } = this.#reference;
        const call = integration.call("requestToken", { ...this.#target(), grant: parsed.data });

        return Token.parse(await this.#home.call(scope, call));
    }

    /** Start a device authorization through the primary. */
    async authorizeDevice(
        scopes: readonly string[],
        resource: string | undefined,
    ): Promise<DeviceAuthorization> {
        // ask the home, which authenticates as the client
        const { scope } = this.#reference;
        const call = integration.call("authorizeDevice", {
            ...this.#target(),
            request: { scopes: [...scopes], ...(resource === undefined ? {} : { resource }) },
        });

        return DeviceAuthorization.parse(await this.#home.call(scope, call));
    }

    /** Revoke a token through the primary. */
    async revoke(token: string, hint: "refresh_token" | "access_token"): Promise<void> {
        // ask the home, which authenticates as the client
        const { scope } = this.#reference;
        await this.#home.call(
            scope,
            integration.call("revokeToken", { ...this.#target(), revocation: { token, hint } }),
        );
    }

    /** Select the integration as the connection package's procedures take it. */
    #target() {
        const { scope, id } = this.#reference;

        return { scope, id: schema.identifier("integration").parse(id) };
    }
}
