import type { Telemetry } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import type { Connector, Lease, LeaseMode } from "@destack/resource";
import { schema } from "@destack/schema";
import type { Fetch } from "@destack/object";
import { GitError } from "../error/index.ts";
import { GitAdvertisement, GitReference, GitRemote } from "../storage/index.ts";
import type { GitListing, GitStorage } from "../storage/index.ts";

/** The provider code of Git storages in Cloudflare Artifacts. */
export const ARTIFACTS_PROVIDER = "cloudflare-artifacts";

/** How long a Git token lives, in seconds: an hour, as GitHub installation tokens do. */
const TOKEN_TTL_SECONDS = 3600;

/** The separator between a storage's prefix and a repository's identifier in an Artifacts name. */
const NAME_SEPARATOR = ".";

/** The most repositories one list page answers, the binding's maximum. */
const LIST_LIMIT = 200;

/** A repository as Artifacts describes it: its name and its credential-free Git remote. */
const ArtifactsRepository = schema.looseObject({
    name: schema.string().min(1),
    remote: schema.url(),
});

/** A Git token as Artifacts issues it: the token and its ISO 8601 expiry. */
const ArtifactsToken = schema.looseObject({
    plaintext: schema.string().min(1),
    expiresAt: schema.string().min(1),
});

// TODO #Incomplete: verify on the live service once access exists: name length limits, get right after create, Bearer leases for push and fetch
/** An Artifacts namespace binding, whose answers its caller disposes, as Workers RPC requires. */
export interface ArtifactsNamespace {
    /** Create a repository with HEAD on a branch, refusing a name in use with ALREADY_EXISTS. */
    readonly create: (
        name: string,
        options: { readonly setDefaultBranch: string },
    ) => Promise<Disposable & { readonly name: string; readonly remote: string }>;
    /** Open a repository's handle, refusing a missing one with NOT_FOUND. */
    readonly get: (name: string) => Promise<ArtifactsRepositoryHandle>;
    /** List a page of repositories, with the cursor of the next page while one follows. */
    readonly list: (options: { readonly limit: number; readonly cursor?: string }) => Promise<
        Disposable & {
            readonly repos: readonly { readonly name: string }[];
            readonly cursor?: string;
        }
    >;
    /** Delete a repository and its tokens, answering false for a missing one. */
    readonly delete: (name: string) => Promise<boolean>;
}

/** A handle of one Artifacts repository. */
export interface ArtifactsRepositoryHandle extends Disposable {
    /** Read the repository's description, with its credential-free Git remote. */
    readonly info: () => Promise<Disposable & { readonly name: string; readonly remote: string }>;
    /** Issue a Git token with a scope that lives for some seconds. */
    readonly createToken: (
        scope: "read" | "write",
        ttl: number,
    ) => Promise<Disposable & { readonly plaintext: string; readonly expiresAt: string }>;
}

/** Repositories stored in an Artifacts namespace binding, named below a prefix. */
export class ArtifactsStorage implements GitStorage {
    /** The name of the provider that repositories stored here record. */
    readonly provider = ARTIFACTS_PROVIDER;
    /** The namespace binding. */
    readonly #namespace: ArtifactsNamespace;
    /** The prefix of the storage's repository names, its resource's reference. */
    readonly #prefix: string;
    /** The fetch reading Git's advertisement. */
    readonly #fetch: Fetch;
    /** The spans and durations of the storage's verbs. */
    readonly #scope: TelemetryScope;

    /** Store repositories in a namespace below a name prefix. */
    constructor(namespace: ArtifactsNamespace, prefix: string, fetch: Fetch, telemetry: Telemetry) {
        // keep the storage's place and transport, instrumenting on the host's telemetry
        this.#namespace = namespace;
        this.#prefix = prefix;
        this.#fetch = fetch;
        this.#scope = TelemetryScope.of(import.meta.destack.package, telemetry);
    }

    /** Build the connector opening the storages a host binds to a namespace. */
    static connector(
        namespace: ArtifactsNamespace,
        fetch: Fetch,
        telemetry: Telemetry,
    ): Connector<GitStorage> {
        return {
            code: ARTIFACTS_PROVIDER,
            connect: async (binding) =>
                Object.assign(
                    new ArtifactsStorage(namespace, binding.reference, fetch, telemetry),
                    {
                        [Symbol.asyncDispose]: async () => {},
                    },
                ),
        };
    }

    /** Build the Artifacts name of a repository below a prefix. */
    static name(prefix: string, id: string): string {
        return `${prefix}${NAME_SEPARATOR}${id}`;
    }

    /** Run a storage verb in its span, recording its duration by the provider. */
    #span<Value>(name: string, run: () => Promise<Value>): Promise<Value> {
        const provider = { "destack.git.provider": ARTIFACTS_PROVIDER };

        return this.#scope.span(name, provider, run, { duration: { attributes: provider } });
    }

    /** Create an empty repository, or leave an existing one, and return its remote. */
    create(id: string): Promise<string> {
        return this.#span("destack.git.create", async () => {
            // create the repository under its name, answering an existing one's remote
            const name = ArtifactsStorage.name(this.#prefix, id);
            const options = { setDefaultBranch: GitReference.initial };
            using answered = await this.#namespace
                .create(name, options)
                .catch(async (error: unknown) => {
                    if (
                        typeof error === "object" &&
                        error !== null &&
                        "code" in error &&
                        error.code === "ALREADY_EXISTS"
                    ) {
                        using existing = await this.#namespace.get(name);

                        return await existing.info();
                    }
                    throw error;
                });
            const created = ArtifactsRepository.parse(answered);

            // refuse a repository created under another name
            if (created.name !== name) {
                throw GitError.of(
                    "STORAGE_UNREACHABLE",
                    `could not create cloudflare artifact '${name}': got '${created.name}'`,
                );
            }

            return created.remote;
        });
    }

    /** Delete a repository and its tokens, accepting one already gone. */
    delete(id: string): Promise<void> {
        return this.#span("destack.git.delete", async () => {
            await this.#namespace.delete(ArtifactsStorage.name(this.#prefix, id));
        });
    }

    /** Delete every repository below the prefix, listing them all before deleting any. */
    async deleteAll(): Promise<void> {
        // list the names below the prefix across every page, as the binding lists by no prefix
        const prefix = ArtifactsStorage.name(this.#prefix, "");
        const names: string[] = [];
        let cursor: string | undefined;
        do {
            using page = await this.#namespace.list({
                limit: LIST_LIMIT,
                ...(cursor === undefined ? {} : { cursor }),
            });
            names.push(
                ...page.repos.map((repo) => repo.name).filter((name) => name.startsWith(prefix)),
            );
            cursor = page.cursor;
        } while (cursor !== undefined);

        // delete them in parallel once listed, so no deletion moves a page
        await Promise.all(names.map((name) => this.#namespace.delete(name)));
    }

    /** List the branches and tags of Git's advertisement. */
    references(id: string): Promise<GitListing> {
        return this.#span("destack.git.references", async () => {
            return GitAdvertisement.read(await this.open(id, "read"), this.#fetch);
        });
    }

    /** Forward a smart HTTP request to the repository's remote with the lease's token. */
    serve(lease: Lease, path: string, request: Request): Promise<Response> {
        return GitRemote.forward(lease, path, request, this.#fetch);
    }

    /** Lease a Git client a Bearer token scoped to the repository and mode for an hour. */
    open(id: string, mode: LeaseMode): Promise<Lease> {
        return this.#span("destack.git.open", async () => {
            // issue a token for the repository and mode at its remote
            using repository = await this.#namespace.get(ArtifactsStorage.name(this.#prefix, id));
            using described = await repository.info();
            using token = await repository.createToken(mode, TOKEN_TTL_SECONDS);
            const { remote } = ArtifactsRepository.parse(described);
            const issued = ArtifactsToken.parse(token);

            // refuse an unreadable expiry
            const expiresAt = Date.parse(issued.expiresAt);
            if (Number.isNaN(expiresAt)) {
                throw GitError.of(
                    "STORAGE_UNREACHABLE",
                    `could not read token expiry '${issued.expiresAt}' from cloudflare artifacts`,
                );
            }

            return {
                url: remote,
                mode,
                headers: { authorization: `Bearer ${issued.plaintext}` },
                expiresAt,
            };
        });
    }
}
