import { BasicCredential, type Environment } from "@destack/environment";
import { OriginPath } from "@destack/package";
import { eq, Table } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { Digest, schema } from "@destack/schema";
import { OAuthError } from "../authentication/token.ts";
import { TokenResource } from "./resource.ts";
import { client, DEVICE_CLIENT_NAME } from "../object/client.ts";
import { OAUTH_SCOPES, type Application, application } from "../object/application.ts";
import {
    InstallationOrigin,
    SpaceOrigin,
    LOOPBACK_DOMAIN,
    SpaceAddress,
    type UniverseOrigin,
} from "../address/address.ts";

/** The grant type of a device's sign-in by a code a person approves (RFC 8628 3.4). */
export const DEVICE_CODE = "urn:ietf:params:oauth:grant-type:device_code";

/** The grant type of a mailed sign-in code exchanged for a person's tokens on a new client. */
export const EMAIL_CODE = "urn:destack:params:oauth:grant-type:email-code";

/** The grants a device's client uses: a browser, a device code or a mailed code, then refreshes. */
const DEVICE_GRANTS: ReadonlySet<string> = new Set([
    "authorization_code",
    "refresh_token",
    DEVICE_CODE,
    EMAIL_CODE,
]);

/** The hosts of a native client's loopback redirect (RFC 8252 7.3). */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "[::1]"]);

/** The path of a native client's loopback redirect. */
const LOOPBACK_PATH = "/callback";

/** The scopes an installation's origin may ask: the person and their profile, no refresh tokens. */
const INSTALLATION_SCOPES: readonly string[] = ["openid", "profile", "email"];

/** The grants an installation's origin uses: the code a person's sign-in returns to it. */
const INSTALLATION_GRANTS: ReadonlySet<string> = new Set(["authorization_code"]);

/** The default grants a Client ID Metadata Document client uses when omitted. */
const DOCUMENT_DEFAULT_GRANTS: readonly string[] = ["authorization_code", "refresh_token"];

/** The maximum byte length accepted for a fetched Client ID Metadata Document: 64 KiB. */
const MAX_DOCUMENT_BYTES = 64 * 1024;

/** Pattern matching dotted-quad IPv4 literals rejected for CIMD URLs to prevent SSRF. */
const IPV4_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/u;

/** Local or private host suffixes rejected for CIMD URLs to prevent SSRF. */
const PRIVATE_HOST_SUFFIXES: readonly string[] = [".localhost", ".local", ".internal"];

/** An OAuth Client ID Metadata Document (draft-ietf-oauth-client-id-metadata-document). */
export const ClientMetadataDocument = schema.object({
    /** The client identifier URL, which must match the fetched URL exactly. */
    client_id: schema.string().min(1),
    /** Optional human-readable name shown on the consent page. */
    client_name: schema.string().min(1).exactOptional(),
    /** The redirect URIs registered by the client. */
    redirect_uris: schema.array(schema.url()).min(1),
    /** Optional grant types requested by the client. */
    grant_types: schema.array(schema.string().min(1)).exactOptional(),
    /** Optional response types requested by the client. */
    response_types: schema.array(schema.string().min(1)).exactOptional(),
    /** Only public clients (`none`) are supported for metadata documents. */
    token_endpoint_auth_method: schema.literal("none").exactOptional(),
    /** Optional space-separated scopes the client may request. */
    scope: schema.string().min(1).exactOptional(),
});
/** An OAuth Client ID Metadata Document. */
export type ClientMetadataDocument = schema.Infer<typeof ClientMetadataDocument>;

/** How the server knows a client: a device, an application, an origin, or a CIMD document. */
export type OAuthClientRegistration =
    | {
          /** A device's client, known by its identifier and its loopback or mobile redirect. */
          readonly kind: "device";
      }
    | {
          /** An application people registered. */
          readonly kind: "application";
          /** Its registration. */
          readonly application: Application;
      }
    | {
          /** An installation's origin, its own identifier (OAuth Client ID Metadata Document). */
          readonly kind: "installation";
          /** The origin, such as https://notes--home--ada.destack.space. */
          readonly origin: string;
          /** The installation's name in the origin's label, null for a branch's digest. */
          readonly installation: string | null;
          /** The address of the installation's space, whose key signs the client's requests. */
          readonly space: string;
      }
    | {
          /** A public client discovered from its HTTPS Client ID Metadata Document URL. */
          readonly kind: "document";
          /** The validated metadata document fetched from `clientId`. */
          readonly metadata: ClientMetadataDocument;
      };

/** A client of the authorization server: a device, an application, or an origin. */
export class OAuthClient {
    /** The client's public identifier. */
    readonly clientId: string;
    /** The name the consent and device pages show. */
    readonly name: string;
    /** How the server knows the client. */
    readonly registration: OAuthClientRegistration;
    /** The universe this client is authenticating against. */
    readonly #universe: UniverseOrigin;

    /** Describe a client by its identifier, name, registration and universe. */
    private constructor(
        clientId: string,
        name: string,
        registration: OAuthClientRegistration,
        universe: UniverseOrigin,
    ) {
        // store the client's identifier, display name, registration, and universe
        this.clientId = clientId;
        this.name = name;
        this.registration = registration;
        this.#universe = universe;
    }

    /** Report whether a client identifier is a public HTTPS CIMD URL. */
    static isMetadataUrl(clientId: string): boolean {
        // require a public https URL with a non-root path, no userinfo, no fragment, and no dot segments
        const url = URL.parse(clientId);
        if (
            url === null ||
            url.protocol !== "https:" ||
            url.pathname === "/" ||
            url.username !== "" ||
            url.password !== "" ||
            url.hash !== ""
        ) {
            return false;
        }
        const host = url.hostname.toLowerCase();
        const isPrivateHost =
            host === "localhost" ||
            host.startsWith("[") ||
            IPV4_PATTERN.test(host) ||
            PRIVATE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
        if (isPrivateHost) {
            return false;
        }
        const rawPath = clientId.slice(url.origin.length).split("?")[0] ?? "";
        const segments = rawPath.split("/");

        return !segments.some((segment) => segment === "." || segment === "..");
    }

    /** Find a client by its identifier, refusing an unknown or withdrawn one. */
    static async find(
        clientId: string,
        database: Pick<DatabaseConnection, "snapshot" | "select">,
        universe: UniverseOrigin,
        network?: Pick<Environment["network"], "fetch">,
    ): Promise<OAuthClient> {
        // read a device's client, accepting one its program has yet to register
        if (client.identifies(clientId)) {
            const row = await database
                .snapshot()
                .read(client.table)
                .findFirst({ where: { id: client.identifier(clientId) } });
            if (row !== undefined && row.revokedAt !== null) {
                throw OAuthError.of(
                    "CLIENT_UNAUTHENTICATED",
                    `authentication required: client '${clientId}' was revoked`,
                );
            }

            return new OAuthClient(
                clientId,
                row?.name ?? DEVICE_CLIENT_NAME,
                { kind: "device" },
                universe,
            );
        }

        // read an installation's origin, its own identifier, named by its installation, else its hostname for a digest label
        const origin = OAuthClient.#origin(clientId, universe);
        if (origin !== undefined) {
            const name = origin.digest === undefined ? origin.name : new URL(clientId).hostname;

            return new OAuthClient(
                clientId,
                name,
                {
                    kind: "installation",
                    origin: clientId,
                    installation: origin.digest === undefined ? origin.name : null,
                    space: SpaceAddress.of({ space: origin.space, handle: origin.handle }),
                },
                universe,
            );
        }

        // read a Client ID Metadata Document URL when network access is available
        if (OAuthClient.isMetadataUrl(clientId) && network !== undefined) {
            const metadata = await OAuthClient.#fetchDocument(clientId, network);
            const name = metadata.client_name ?? new URL(clientId).hostname;

            return new OAuthClient(clientId, name, { kind: "document", metadata }, universe);
        }

        // read a registered application
        const [found] = await database
            .select()
            .from(application.table)
            .where(eq(application.table.clientId, clientId))
            .limit(1);
        const registration =
            found === undefined ? undefined : Table.record(application.table, found);
        if (registration === undefined) {
            throw OAuthError.of(
                "CLIENT_UNAUTHENTICATED",
                `authentication required: client '${clientId}' is unknown`,
            );
        }

        return new OAuthClient(
            clientId,
            registration.name,
            { kind: "application", application: registration },
            universe,
        );
    }

    /** The application's registration, absent for another client. */
    get application(): Application | undefined {
        return this.registration.kind === "application" ? this.registration.application : undefined;
    }

    /** Refuse scopes beyond the client's registered ones, every supported one otherwise. */
    requireScopes(scopes: readonly string[]): void {
        // determine the allowed scope list by client registration kind
        const supported: readonly string[] = OAUTH_SCOPES;
        const allowed: readonly string[] =
            this.registration.kind === "installation"
                ? INSTALLATION_SCOPES
                : this.registration.kind === "document" &&
                    this.registration.metadata.scope !== undefined
                  ? this.registration.metadata.scope
                        .split(/\s+/u)
                        .filter((each) => supported.includes(each))
                  : (this.application?.scopes ?? OAUTH_SCOPES);
        if (scopes.some((scope) => !allowed.includes(scope))) {
            throw OAuthError.of(
                "SCOPE_INVALID",
                "scope is invalid: the client may not ask for these scopes",
            );
        }
    }

    /** Refuse an unknown resource, and any resource for an application. */
    requireResource(resource: string | undefined): void {
        // refuse a resource that is neither a package nor a space MCP endpoint
        const isKnown =
            resource === undefined ||
            TokenResource.package(resource) !== undefined ||
            TokenResource.isMcpEndpoint(resource, this.#universe);
        if (!isKnown) {
            throw OAuthError.of(
                "TARGET_INVALID",
                `resource '${resource}' is invalid: missing package`,
            );
        }
        // refuse a package or space endpoint for an application
        else if (resource !== undefined && this.registration.kind === "application") {
            throw OAuthError.of(
                "TARGET_INVALID",
                `resource '${resource}' is invalid: applications only sign people in`,
            );
        }
    }

    /** Refuse new authorizations of a disabled application. */
    requireEnabled(): void {
        if (this.application?.isDisabled === true) {
            throw OAuthError.of("CLIENT_INVALID", "client is invalid: disabled");
        }
    }

    /** Refuse a redirect the client did not register, its loopback or its origin's callback. */
    requireRedirect(uri: string): void {
        // match a registered redirect exactly
        const { registration } = this;
        if (registration.kind === "application") {
            if (!registration.application.redirectUris.includes(uri)) {
                throw OAuthError.of("REQUEST_INVALID", "redirect_uri is invalid: not registered");
            }
        }
        // match an installation origin's callback exactly
        else if (registration.kind === "installation") {
            if (uri !== `${registration.origin}${OriginPath.callback}`) {
                throw OAuthError.of(
                    "REQUEST_INVALID",
                    "redirect_uri is invalid: not the origin's callback",
                );
            }
        }
        // match a Client ID Metadata Document's redirect URIs exactly
        else if (registration.kind === "document") {
            if (!registration.metadata.redirect_uris.includes(uri)) {
                throw OAuthError.of("REQUEST_INVALID", "redirect_uri is invalid: not registered");
            }
        }
        // match a phone's redirect exactly, or a computer's loopback redirect on any port
        else if (uri !== this.#universe.mobileRedirect) {
            const url = URL.parse(uri);
            const isLoopback =
                url !== null &&
                url.protocol === "http:" &&
                LOOPBACK_HOSTS.has(url.hostname) &&
                url.pathname === LOOPBACK_PATH &&
                url.search === "" &&
                url.hash === "";
            if (!isLoopback) {
                throw OAuthError.of(
                    "REQUEST_INVALID",
                    "redirect_uri is invalid: not a device's redirect",
                );
            }
        }
    }

    /** Refuse a grant the client may not use. */
    requireGrant(grantType: string): void {
        const { registration } = this;
        const grants: ReadonlySet<string> =
            registration.kind === "application"
                ? new Set(registration.application.grantTypes)
                : registration.kind === "installation"
                  ? INSTALLATION_GRANTS
                  : registration.kind === "document"
                    ? new Set(registration.metadata.grant_types ?? DOCUMENT_DEFAULT_GRANTS)
                    : DEVICE_GRANTS;
        if (!grants.has(grantType)) {
            throw OAuthError.of("CLIENT_INVALID", `client is invalid: may not use '${grantType}'`);
        }
    }

    /** Fetch and validate a Client ID Metadata Document from its HTTPS URL. */
    static async #fetchDocument(
        clientId: string,
        network: Pick<Environment["network"], "fetch">,
    ): Promise<ClientMetadataDocument> {
        // fetch the metadata document without following redirects and refuse non-2xx or oversized bodies
        let response: Response;
        try {
            response = await network.fetch(
                new Request(clientId, {
                    headers: { accept: "application/json" },
                    redirect: "error",
                }),
                // client metadata documents are public HTTPS URLs by standard (OAuth CIMD)
                { isPublicOnly: true },
            );
        } catch (cause) {
            throw OAuthError.of(
                "CLIENT_UNAUTHENTICATED",
                `authentication required: could not fetch client metadata '${clientId}'`,
                { cause },
            );
        }
        if (!response.ok) {
            throw OAuthError.of(
                "CLIENT_UNAUTHENTICATED",
                `authentication required: client metadata '${clientId}' answered '${response.status}'`,
            );
        }
        const contentType = response.headers.get("content-type");
        if (contentType !== null && !contentType.toLowerCase().includes("json")) {
            throw OAuthError.of(
                "CLIENT_INVALID",
                `client '${clientId}' is invalid: metadata document is not JSON`,
            );
        }
        const text = await response.text();
        if (new TextEncoder().encode(text).byteLength > MAX_DOCUMENT_BYTES) {
            throw OAuthError.of(
                "CLIENT_INVALID",
                `client '${clientId}' is invalid: metadata document exceeds ${MAX_DOCUMENT_BYTES} bytes`,
            );
        }

        // parse the JSON document and require client_id to match the URL exactly
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch (cause) {
            throw OAuthError.of(
                "CLIENT_INVALID",
                `client '${clientId}' is invalid: metadata document is not JSON`,
                { cause },
            );
        }
        const document = ClientMetadataDocument.safeParse(parsed);
        if (!document.success || document.data.client_id !== clientId) {
            throw OAuthError.of(
                "CLIENT_INVALID",
                `client '${clientId}' is invalid: metadata document does not match client_id`,
            );
        }

        return document.data;
    }

    /** Read the installation origin a client identifier is: a space's or a loopback one. */
    static #origin(clientId: string, universe: UniverseOrigin): InstallationOrigin | undefined {
        // require a bare origin, a name below the spaces' domain or http on a loopback machine
        const url = URL.parse(clientId);
        if (url === null || url.origin !== clientId) {
            return undefined;
        }

        // read a name below the spaces' domain
        let domain: string;
        if (universe.url(url.hostname) === clientId) {
            domain = universe.domains.space;
        }
        // read a name on a loopback machine
        else if (url.protocol === "http:") {
            domain = LOOPBACK_DOMAIN;
        }
        // refuse any other origin
        else {
            return undefined;
        }

        // read the Home of a space origin, else an installation
        const space = SpaceOrigin.parse(url.hostname, domain);

        return space === undefined
            ? InstallationOrigin.parse(url.hostname, domain)
            : SpaceOrigin.installation(space);
    }
}

/** What a client's authentication reads its registration and digests its secret with. */
export interface ClientAuthenticationOptions {
    /** The account database with the clients' registrations. */
    readonly database: DatabaseConnection;
    /** The universe, below whose domains installations' clients answer. */
    readonly universe: UniverseOrigin;
    /** The WebCrypto digesting a client's secret and optional network fetching CIMD documents. */
    readonly environment: Pick<Environment, "crypto"> & {
        readonly network?: Pick<Environment["network"], "fetch">;
    };
}

/** The authentication of a client by its secret, or by its identifier alone. */
export const ClientAuthentication = {
    /** Verify an enabled client allowed a grant type, and read its request by a shape. */
    async grant<Shape extends schema.Schema>(
        request: { readonly body: Readonly<Record<string, string>>; readonly headers: Headers },
        grantType: string,
        shape: Shape,
        options: ClientAuthenticationOptions,
    ): Promise<{ readonly party: OAuthClient; readonly asked: schema.Infer<Shape> }> {
        // verify the client, enabled and allowed the grant type
        const { body, headers } = request;
        const party = await ClientAuthentication.verify(body, headers, options);
        party.requireEnabled();
        party.requireGrant(grantType);

        // read the request by its shape
        const parsed = shape.safeParse(body);
        if (!parsed.success) {
            throw OAuthError.of(
                "REQUEST_INVALID",
                `'${grantType}' request is invalid: does not match its schema`,
            );
        }

        return { party, asked: parsed.data };
    },

    /** Verify a request's client by its basic or posted secret, refusing a wrong or missing one. */
    async verify(
        body: Readonly<Record<string, string>>,
        headers: Headers,
        options: ClientAuthenticationOptions,
    ): Promise<OAuthClient> {
        // read the client's identifier and secret from the basic header, else from the form
        const basic = headers.get("authorization");
        const isBasic = BasicCredential.is(basic);
        const [clientId, secret] = isBasic
            ? ClientAuthentication.basic(basic)
            : [body["client_id"], body["client_secret"]];
        if (clientId === undefined) {
            throw OAuthError.of(
                "CLIENT_UNAUTHENTICATED",
                "authentication required: missing client",
            );
        }

        // find the client and how it sent its secret
        const { database, universe } = options;
        const { crypto, network } = options.environment;
        const party = await OAuthClient.find(clientId, database, universe, network);
        const method = party.application?.tokenEndpointAuthMethod ?? "none";
        const sent = isBasic ? "client_secret_basic" : "client_secret_post";

        // refuse a secret for a public client
        if (method === "none" && secret !== undefined) {
            throw OAuthError.of(
                "CLIENT_UNAUTHENTICATED",
                "authentication required: public client without a secret",
            );
        }
        // refuse a secret sent another way than the client registered
        else if (method !== "none" && secret !== undefined && method !== sent) {
            throw OAuthError.of(
                "CLIENT_UNAUTHENTICATED",
                `authentication required: the client authenticates with '${method}'`,
            );
        }
        // refuse a confidential client's missing or wrong secret
        else if (method !== "none") {
            const digest = secret === undefined ? undefined : await Digest.of(secret, crypto);
            if (digest === undefined || digest !== party.application?.clientSecret) {
                throw OAuthError.of(
                    "CLIENT_UNAUTHENTICATED",
                    "authentication required: the client_secret is invalid",
                );
            }
        }

        return party;
    },

    /** Read a basic header's client identifier and secret, each form-encoded (RFC 6749 2.3.1). */
    basic(authorization: string | null): [string, string] {
        // read the pair and decode each half, refusing malformed base64 or escapes
        const read = BasicCredential.read(authorization);
        try {
            if (read !== undefined) {
                return [formDecode(read.username), formDecode(read.password)];
            }
        } catch (error) {
            throw OAuthError.of(
                "CLIENT_UNAUTHENTICATED",
                "authentication required: the basic credentials are malformed",
                { cause: error },
            );
        }
        throw OAuthError.of(
            "CLIENT_UNAUTHENTICATED",
            "authentication required: the basic credentials are malformed",
        );
    },
};

/** Decode a form-encoded value (WHATWG URL application/x-www-form-urlencoded). */
function formDecode(value: string): string {
    return decodeURIComponent(value.replaceAll("+", " "));
}
