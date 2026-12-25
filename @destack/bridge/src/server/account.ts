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

/** The largest answer of a provider once decoded: 2500 events of about 3 KB. */
const ANSWER_BYTES = 8 * 1024 * 1024;

/** The longest a provider takes to answer. */
const ANSWER_MILLISECONDS = 30_000;

/** What requests to a provider are sent with. */
interface AccountEnvironment {
    /** The network of the host. */
    readonly network: Network;
    /** The clock of the host. */
    readonly clock: Clock;
    /** The WebCrypto that signs requests. */
    readonly crypto: Crypto;
}

/** A person's account at a provider, leased for one pass. */
export class SourceAccount {
    /** The protocol, the credential and the API they are for. */
    readonly #lease: ConnectionLease;

    /** Read with a lease. */
    constructor(lease: ConnectionLease) {
        this.#lease = lease;
    }

    /** Lease the account of a loan, refusing with the problem a person sees. */
    static async lease(
        reference: ObjectReference,
        query: <Result>(call: Call<Result>) => Promise<Result>,
    ): Promise<SourceAccount> {
        // ask the home of the person who lent it
        const target = { scope: reference.scope, id: loan.identifier(reference.id) };
        try {
            return new SourceAccount(await query(loan.call("lease", target)));
        } catch (error) {
            // tell an account that the person ended or signed out of from a missing right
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

    /** Report whether a URL is below the account's API, the only place its credential goes. */
    covers(url: string): boolean {
        // compare the origin, and the path by whole segments
        const { origin, pathname } = new URL(this.#lease.resource);
        const asked = URL.parse(url);
        const base = pathname.replace(/\/$/u, "");

        return (
            asked !== null &&
            asked.origin === origin &&
            (asked.pathname === base || asked.pathname.startsWith(`${base}/`))
        );
    }

    /** Send a request with the credential, following no redirect to another place. */
    async fetch(request: Request, environment: AccountEnvironment): Promise<Response> {
        // wait for an answer as long as a person would
        const { clock, crypto } = environment;
        const { protocol, credential } = this.#lease;
        const now = clock.now();
        const deadline = Deadline.after(ANSWER_MILLISECONDS, clock, request.signal);

        // authenticate it, and send it without this host's trace
        const signed = await ConnectionRequest.of(protocol, credential, request, now, crypto);
        const sent = new Request(signed.request, { redirect: "manual", signal: deadline.signal });
        const { certificate } = signed;
        const response = await HttpTransport.sourceOf(environment.network).fetch(sent, {
            isPublicOnly: true,
            ...(certificate === undefined ? {} : { certificate }),
        });

        // read the answer up to the limit
        const bytes = await RequestBody.bytes(response, "the answer of the provider", ANSWER_BYTES);
        const { status, headers } = response;

        return new Response(bytes.length === 0 ? null : bytes, { status, headers });
    }
}
