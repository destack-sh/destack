import { ConnectionRequest } from "@destack/connection/client";
import { type ConnectionLease, loan } from "@destack/connection/object";
import {
    type Clock,
    type Crypto,
    Deadline,
    HttpTransport,
    type Network,
} from "@destack/environment";
import { Failure } from "@destack/error";
import { RequestBody } from "@destack/object";
import type { Call, ObjectReference } from "@destack/sync";
import type { ProviderRequest } from "../declare/collection.ts";
import { unavailable } from "./problem.ts";

/** The maximum response size: 2500 events of about 3 KB. */
const ANSWER_BYTES = 8 * 1024 * 1024;

/** The headers that replace the method of a request at some providers, such as Google. */
const OVERRIDE = /^x-(?:http-)?method(?:-override)?$/iu;

/** A slash inside a segment, which a provider may decode into two segments. */
const ENCODED_SLASH = /%(?:2f|5c)/iu;

/** The timeout of a request. */
const ANSWER_MILLISECONDS = 30_000;

/** The environment of a request. */
interface AccountEnvironment {
    /** The network. */
    readonly network: Network;
    /** The clock. */
    readonly clock: Clock;
    /** The WebCrypto for signatures. */
    readonly crypto: Crypto;
}

/** A leased account at a provider. */
export class SourceAccount {
    /** The protocol, the credential and the API. */
    readonly #lease: ConnectionLease;

    /** Create an account from a lease. */
    constructor(lease: ConnectionLease) {
        this.#lease = lease;
    }

    /** Lease the account of a loan. */
    static async lease(
        reference: ObjectReference,
        query: <Result>(call: Call<Result>) => Promise<Result>,
    ): Promise<SourceAccount> {
        // request a lease from the lender's home
        const target = { scope: reference.scope, id: loan.identifier(reference.id) };
        try {
            return new SourceAccount(await query(loan.call("lease", target)));
        } catch (error) {
            // map each error to a problem
            const { code, reason } = Failure.of(error);
            const isEnded = code === "NOT_FOUND" || reason === "CONNECTION_BLOCKED";
            if (isEnded || reason === "SCOPES_REQUIRED") {
                throw unavailable("Unauthorized", error);
            } else if (code === "FORBIDDEN") {
                throw unavailable("Forbidden", error);
            } else {
                throw error;
            }
        }
    }

    /** Report whether a request reads the account's API, or changes one of some paths. */
    covers(
        { url, method = "GET", headers = {} }: ProviderRequest,
        paths: readonly string[],
    ): boolean {
        // compare the origin and whole path segments
        const { origin, pathname } = new URL(this.#lease.resource);
        const target = URL.parse(url);
        const base = pathname.replace(/\/$/u, "");
        const isInside =
            target !== null &&
            target.origin === origin &&
            (target.pathname === base || target.pathname.startsWith(`${base}/`));

        // refuse a header that replaces the method
        const isReplaced = Object.keys(headers).some((name) => OVERRIDE.test(name));
        if (!isInside || isReplaced) {
            return false;
        } else if (method === "GET") {
            return true;
        }

        // match a change by segments, without an encoded slash
        const segments = target.pathname.slice(base.length).split("/");

        return paths.some((path) => {
            const expected = path.split("/");

            return (
                expected.length === segments.length &&
                expected.every((each, index) => {
                    const segment = segments[index] ?? "";

                    return each === "*"
                        ? segment !== "" && !ENCODED_SLASH.test(segment)
                        : each === segment;
                })
            );
        });
    }

    /** Send a request with the credential, without redirects. */
    async fetch(request: Request, environment: AccountEnvironment): Promise<Response> {
        // limit the waiting time
        const { clock, crypto } = environment;
        const { protocol, credential } = this.#lease;
        const now = clock.now();
        const deadline = Deadline.after(ANSWER_MILLISECONDS, clock, request.signal);

        // authenticate and send the request, without a trace
        const signed = await ConnectionRequest.of(protocol, credential, request, now, crypto);
        const sent = new Request(signed.request, { redirect: "manual", signal: deadline.signal });
        const { certificate } = signed;
        const response = await HttpTransport.sourceOf(environment.network).fetch(sent, {
            isPublicOnly: true,
            ...(certificate === undefined ? {} : { certificate }),
        });

        // read the response up to the limit
        const bytes = await RequestBody.bytes(response, "the answer of the provider", ANSWER_BYTES);
        const { status, headers } = response;

        return new Response(bytes.length === 0 ? null : bytes, { status, headers });
    }
}
