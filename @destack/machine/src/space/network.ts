import { HostAddress, type Network, type SocketAddress } from "@destack/environment";
import { InstallationError } from "@destack/installation/error";
import { Sandbox } from "@destack/package";

/** The redirects a fetch follows at most, as the Fetch standard limits them. */
const MAX_REDIRECTS = 20;

/** The HTTP statuses a fetch follows as redirects. */
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** The headers a redirect drops toward another origin, as the Fetch standard's credentials. */
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];

/** The headers describing a request's body, which a redirect drops with the body (Fetch 4.4). */
const BODY_HEADERS = [
    "content-encoding",
    "content-language",
    "content-length",
    "content-location",
    "content-type",
];

/** Builds the sandboxed network an in-process installation reaches, following redirects safely. */
export class SpaceNetwork {
    /** The underlying host network. */
    readonly #network: Network;
    /** Whether every connection is restricted to public addresses, even explicitly listed hosts. */
    readonly #isPublicOnly: boolean;

    /** Create a sandboxed network factory over the host's network. */
    constructor(network: Network, isPublicOnly: boolean) {
        this.#network = network;
        this.#isPublicOnly = isPublicOnly;
    }

    /** Build the network an in-process installation reaches: only the hosts its sandbox lists. */
    for(name: string, sandbox: Sandbox): Network {
        const network = this.#network;
        const allow = (address: SocketAddress) => {
            // refuse Unix sockets and undeclared hosts; report whether a wildcard matched
            const matched = "unix" in address ? undefined : Sandbox.match(sandbox, address);
            if (matched === undefined) {
                const target =
                    "unix" in address ? address.unix : `${address.hostname}:${address.port}`;
                throw InstallationError.of(
                    "NETWORK_DENIED",
                    `network access to '${target}' is forbidden: not in the capabilities of installation '${name}'`,
                );
            }

            return this.#isPublicOnly || matched === "wildcard";
        };

        return {
            origin: network.origin,
            fetch: async (request, options) => {
                // send each hop manually, enforcing sandbox and public-only checks per hop
                let sent = request;
                for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
                    const isPublicOnly = allow(HostAddress.of(new URL(sent.url)));
                    const response = await network.fetch(
                        new Request(sent, { redirect: "manual" }),
                        { ...options, isPublicOnly },
                    );

                    // return non-redirect responses or manual-redirect requests directly
                    const location = response.headers.get("location");
                    if (
                        !REDIRECT_STATUSES.has(response.status) ||
                        location === null ||
                        sent.redirect === "manual"
                    ) {
                        return response;
                    }

                    // follow the redirect per Fetch standard
                    await response.body?.cancel();
                    sent = SpaceNetwork.#redirected(sent, response.status, location);
                }

                throw InstallationError.of(
                    "REDIRECT_EXHAUSTED",
                    `redirect chain of '${request.url}' exceeds ${MAX_REDIRECTS} redirects`,
                );
            },
            connect: (address, options) => {
                const isPublicOnly = allow(address);

                return network.connect(address, { ...options, isPublicOnly });
            },
            websocket: (url, protocols) => {
                // allow WebSockets only to explicitly listed hosts (not wildcards), checking resolution on servers
                const address = HostAddress.of(new URL(url));
                const matched = Sandbox.match(sandbox, address);
                if (matched === undefined || matched === "wildcard") {
                    throw InstallationError.of(
                        "NETWORK_DENIED",
                        `WebSocket to '${address.hostname}' is forbidden: not in the capabilities of installation '${name}'`,
                    );
                }

                return network.websocket(url, protocols, { isPublicOnly: this.#isPublicOnly });
            },
            forward: (_upgrade, url) => {
                throw InstallationError.of(
                    "NETWORK_DENIED",
                    `forwarded WebSocket to '${new URL(url).hostname}' is forbidden: opens with a client's headers, for installation '${name}'`,
                );
            },
            resolve: async (hostname) => {
                throw InstallationError.of(
                    "NETWORK_DENIED",
                    `name resolution of '${hostname}' is forbidden: fetches and connections only for installation '${name}'`,
                );
            },
            online: (signal) => network.online(signal),
            offline: (signal) => network.offline(signal),
            get isOnline() {
                return network.isOnline;
            },
        };
    }

    /** Build the next request for a redirect response per Fetch standard. */
    static #redirected(sent: Request, status: number, location: string): Request {
        // refuse redirects disallowed by the request or that would replay a consumed body
        const isGet =
            status === 303 || ((status === 301 || status === 302) && sent.method === "POST");
        if (sent.redirect === "error") {
            throw InstallationError.of(
                "REDIRECT_BLOCKED",
                `cannot follow the redirect of '${sent.url}': the request refuses redirects`,
            );
        } else if (!isGet && sent.body !== null) {
            throw InstallationError.of(
                "REDIRECT_BLOCKED",
                `cannot follow the ${status} redirect of '${sent.url}': it would send the body again`,
            );
        }

        // strip body headers on GET downgrade and credentials on cross-origin redirects
        const url = new URL(location, sent.url);
        const headers = new Headers(sent.headers);
        if (isGet) {
            BODY_HEADERS.forEach((header) => headers.delete(header));
        }
        if (url.origin !== new URL(sent.url).origin) {
            CREDENTIAL_HEADERS.forEach((header) => headers.delete(header));
        }

        return new Request(url.href, {
            method: isGet && sent.method !== "HEAD" ? "GET" : sent.method,
            headers,
            signal: sent.signal,
            redirect: sent.redirect,
        });
    }
}
