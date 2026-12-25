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
import { unavailable } from "./problem.ts";

/** The maximum response size: 2500 events of about 3 KB. */
const ANSWER_BYTES = 8 * 1024 * 1024;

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

    /** Report whether a URL belongs to the account's API. */
    covers(url: string): boolean {
        // compare the origin and whole path segments
        const { origin, pathname } = new URL(this.#lease.resource);
        const target = URL.parse(url);
        const base = pathname.replace(/\/$/u, "");

        return (
            target !== null &&
            target.origin === origin &&
            (target.pathname === base || target.pathname.startsWith(`${base}/`))
        );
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
