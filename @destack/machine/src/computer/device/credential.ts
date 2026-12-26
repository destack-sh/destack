import { StepUp } from "@destack/access";
import { TokenCache } from "@destack/access/token";
import type { TokenBinding } from "@destack/account/client";
import type { Login, LoginCredential } from "@destack/account/native";
import { CallError, PackageMount } from "@destack/object";
import type { PackageId } from "@destack/package";
import { schema } from "@destack/schema";
import machinePackage from "../../package.ts";
import type { Loopback } from "../process/index.ts";
import { MachineError } from "../../error/index.ts";

/** The path below which the device forwards the machine owner's calls as a signed-in person. */
export const PEOPLE_PATH = "/people";

/** The credential of the people signed in on this computer, asked of its machine. */
export class LoopbackCredential implements LoginCredential {
    /** The owner's loopback connection to the machine. */
    readonly #loopback: Loopback;
    /** The access tokens of each login's client, by client. */
    readonly #tokens = new Map<string, TokenCache>();

    /** Ask the machine behind a loopback connection for logins' tokens and proofs. */
    constructor(loopback: Loopback) {
        this.#loopback = loopback;
    }

    /** Read the cache of a login's access tokens. */
    tokens(row: Login["row"]): TokenCache {
        // reuse the client's cache, else start it
        const known = this.#tokens.get(row.client.id);
        if (known !== undefined) {
            return known;
        }
        const tokens = new TokenCache();
        this.#tokens.set(row.client.id, tokens);

        return tokens;
    }

    /** Ask the machine for a login's account token, at the authentication a step-up asks. */
    async issue(person: Login, stepUp?: StepUp): Promise<string> {
        // send the step-up as the token's query
        const path = stepUp === undefined ? "token" : `token?${StepUp.query(stepUp).toString()}`;
        const { token } = schema
            .object({ token: schema.string() })
            .parse(await this.#read(person.row.id, path, "GET"));

        return token;
    }

    /** Ask the machine for a login's package token, reusing the machine's token cache. */
    async exchange(
        person: Login,
        audience: PackageId,
        binding: TokenBinding,
        stepUp?: StepUp,
    ): Promise<string | undefined> {
        // delegate standard partition/access/lifetime bindings to the machine's long-lived cache
        if (
            binding.subject !== undefined ||
            binding.grants !== undefined ||
            binding.requested !== undefined ||
            binding.credential !== undefined
        ) {
            return undefined;
        }
        const path = stepUp === undefined ? "token" : `token?${StepUp.query(stepUp).toString()}`;
        const { token } = schema.object({ token: schema.string() }).parse(
            await this.#read(person.row.id, path, "POST", {
                audience,
                binding: {
                    ...(binding.partition === undefined ? {} : { partition: binding.partition }),
                    ...(binding.access === undefined ? {} : { access: binding.access }),
                    ...(binding.lifetime === undefined ? {} : { lifetime: binding.lifetime }),
                },
            }),
        );

        return token;
    }

    /** Ask the machine to forget a signed-out login: its refresh token and its login here. */
    async forget(row: Login["row"]): Promise<void> {
        await this.#read(row.id, "forget", "POST", { client: row.client.id });
        this.#tokens.delete(row.client.id);
    }

    /** Ask the machine to prove a login's client. */
    async prove(person: Login): Promise<string> {
        const { proof } = schema
            .object({ proof: schema.string() })
            .parse(await this.#read(person.row.id, "proof", "GET"));

        return proof;
    }

    /** Read what the machine answers below a login's path. */
    async #read(
        login: string,
        path: string,
        method: "GET" | "POST",
        payload?: unknown,
    ): Promise<unknown> {
        // call the machine as its owner
        const url = LoopbackCredential.url(login, path);
        const options: RequestInit =
            payload === undefined
                ? { method }
                : {
                      method,
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify(payload),
                  };
        const response = await this.#loopback.fetch(new Request(url, options));
        const body: unknown = await response.json();
        if (!response.ok) {
            throw (
                CallError.fromJson(body) ??
                MachineError.of("MACHINE_ANSWER_BROKEN", `the machine answered ${response.status}`)
            );
        }

        return body;
    }

    /** Build the loopback URL of a path below a login. */
    static url(login: string, path: string): string {
        return `http://127.0.0.1${PackageMount.path(machinePackage.id)}${PEOPLE_PATH}/${login}/${path}`;
    }
}
