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
import { type Call, ObjectReference } from "@destack/sync";
import type { ProviderRequest } from "../declare/collection.ts";
import { unavailable } from "./problem.ts";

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
    /** The key of its loan. */
    readonly key: string;
    /** The protocol, the credential and the API. */
    readonly #lease: ConnectionLease;

    /** Create an account from a lease of a loan. */
    constructor(key: string, lease: ConnectionLease) {
        this.key = key;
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
            const lease = await query(loan.call("lease", target));

            return new SourceAccount(ObjectReference.key(reference), lease);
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

    /** The base URL of the API. */
    get resource(): string {
        return this.#lease.resource;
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

    /** Report whether a request sends files to a path at the origin of the account's API. */
    takes({ url, method, headers = {} }: ProviderRequest, path: string): boolean {
        const target = URL.parse(url);
        const isReplaced = Object.keys(headers).some((name) => OVERRIDE.test(name));

        return (
            method === "POST" &&
            !isReplaced &&
            target?.origin === new URL(this.#lease.resource).origin &&
            target.pathname === path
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

        return await HttpTransport.sourceOf(environment.network).fetch(sent, {
            isPublicOnly: true,
            ...(certificate === undefined ? {} : { certificate }),
        });
    }
}
