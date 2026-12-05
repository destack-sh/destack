import { Caller, principal } from "@destack/access";
import { BuildStore } from "@destack/build/store";
import type { BuildLayer } from "@destack/package/manifest";
import type { Environment } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import type {} from "@destack/package/import-meta";
import { inArray, TABLE, type SelectRecord } from "@destack/db";
import { type BlobStore, type Snapshot, Transaction } from "@destack/db/database";
import { Lease } from "@destack/resource";
import { UniverseOrigin } from "@destack/account/address";
import { Directory } from "@destack/account/client";
import { account, claim, space } from "@destack/account/object";
import {
    Claim,
    claimTable,
    type MethodContext,
    type ObjectType,
    type Fetch,
    PackageMount,
    CallError,
    LATEST_CHANNEL,
} from "@destack/object";
import type { ObjectStore, ImplementationInput, RequestContext } from "@destack/object/server";
import { PackageName } from "@destack/package";
import { type Digest, type Identifier, present, schema, Version } from "@destack/schema";
import { RequestId, type ObjectReference, Scope } from "@destack/sync";
import type { PackageContext } from "@destack/object/workload";
import { channel, packageObject, reference, release, repository } from "@destack/registry/object";
import { NPM_PREFIX_HEADER, NpmPackument, NpmRelease, NpmTarball } from "@destack/registry/npm";
import forgePackage from "../package.ts";
import { credentialVault, repositoryStorage } from "../stack/index.ts";
import type { GitStorage } from "@destack/git";
import { ForgeError, type ForgeReason } from "../error/index.ts";
import { implementPackageObject } from "./package.ts";
import { implementChannel } from "./channel.ts";
import { implementRelease } from "./release.ts";
import { implementRepository, RepositoryHosting } from "./repository.ts";

/** How long the forge follows a read name: an hour, at most 2 renewals and 300 B per name. */
const CLAIM_TTL = { hours: 1 } as const;

/** How long the forge leases an unreleased pushed build: two weeks, as Git's gc.pruneExpire. */
export const UNRELEASED_MILLISECONDS = 14 * 24 * 60 * 60 * 1000;

/** The home, stores and URL the forge serves with. */
export interface ForgeOptions {
    /** The home the forge serves, which stores its account's packages. */
    readonly home: Identifier<"space">;
    /** The home's blobs, with the store's tables beside the forge's objects. */
    readonly blobs: BlobStore;
    /** The builds of the host's distribution, which the forge has without anyone pushing them. */
    readonly distribution: BuildLayer;
    /** The environment the store of builds runs in. */
    readonly environment: Environment;
    /** The URL clients call the forge at, below which they push and pull builds. */
    readonly endpoint: URL;
    /** The origin of the universe the forge lives in, whose npm address lists its tarballs. */
    readonly universe: string;
    /** The storage of platform repositories. */
    readonly storage: GitStorage;
    /** The fetch calling Git remotes. */
    readonly fetch: Fetch;
    /** The forge's own vault, which stores the credentials of Git remotes. */
    readonly vault: ObjectReference;
}

/** The reads a name lookup takes: claims it follows on demand, and the replicated rows. */
export interface ClaimReader {
    /** Follow a claim's key on demand, until its rows are here. */
    readonly acquire: MethodContext["acquire"];
    /** Read the replicated rows. */
    readonly read: Snapshot["read"];
}

/** The Git service that writes a repository, which leases it for writing (gitprotocol-http). */
const RECEIVE_PACK = "git-receive-pack";

/** The universe's npm address path, holding its identifier. */
const NPM_PREFIX = /^\/\.npm\/([^/]+)$/u;

/** The path npm clients ask below the mount: a package, or a release's tarball below `/-/`. */
const NPM_PATH = /\/@([^/]+)\/([^/]+?)(\/-\/[^/]+?-(\d[^/]*)\.tgz)?$/u;

/** The path of a builtin's npm tarball, attached to its image once packed. */
const NPM_TARBALL = "npm/package.tgz";

/** The path of what a listing says of a builtin's tarball, attached beside it. */
const NPM_LISTING = "npm/listing.json";

/** A builtin of the host's distribution, packed once as npm clients install it. */
interface Builtin {
    /** The version npm clients see it at. */
    readonly version: string;
    /** The packed tarball and what a listing says of it. */
    readonly packed: Awaited<ReturnType<typeof NpmTarball.pack>>;
}

/** The forge's repositories and packages as objects. */
export class Forge {
    /** The handled types the forge serves. */
    readonly handled: readonly ObjectType[];
    /** The store of builds and npm archives. */
    readonly store: BuildStore;
    /** The forge's options: its home, storage and endpoint. */
    readonly #options: ForgeOptions;
    /** Where repositories live: the forge's storage and Git remotes. */
    readonly #repositories: RepositoryHosting;
    /** The host's builtins npm clients install, each packed on first ask, by name. */
    #builtins: Promise<ReadonlyMap<string, () => Promise<Builtin>>> | undefined;

    /** Serve the forge over its home's storage and stores. */
    constructor(options: ForgeOptions) {
        // take the options and the server of published builds
        this.#options = options;
        this.store = Forge.openStore(options);

        // serve repositories at their origins, and releases packed from pushed builds
        this.#repositories = new RepositoryHosting({
            storage: options.storage,
            fetch: options.fetch,
            vault: options.vault,
        });
        this.handled = [
            implementRepository(this.#repositories),
            reference,
            implementPackageObject(this.store),
            implementRelease(),
            implementChannel(),
        ];
    }

    /** Run a read, reporting a refusal or a missing object as missing with a message. */
    static async conceal<Result>(
        reason: ForgeReason,
        message: string,
        read: () => Promise<Result>,
    ): Promise<Result> {
        try {
            return await read();
        } catch (error) {
            // rethrow other failures
            const known = CallError.of(error);
            if (known === undefined || (known.code !== "NOT_FOUND" && known.code !== "FORBIDDEN")) {
                throw error;
            }

            throw ForgeError.of(reason, message, { cause: known });
        }
    }

    /** Serve the forge as its installation: its bound storages and its URL. */
    static of(context: PackageContext): Forge {
        // serve npm and builds below the forge's package on the installation's URL
        return new Forge({
            home: schema.identifier("space").parse(context.scope),
            blobs: context.blobs,
            distribution: context.distribution,
            environment: context.environment,
            endpoint: new URL(`${context.url}${PackageMount.path(forgePackage.id)}`),
            universe: context.universe,
            storage: context.resources.get(repositoryStorage),
            fetch: (request) => context.fetch(request),
            vault: context.resources.get(credentialVault).reference,
        });
    }

    /** Define the forge's server: its objects, follows and mounts. */
    definition(): ImplementationInput<typeof forgePackage> {
        return {
            objects: this.handled,
            follows: [claim],
            // follow the row of each space calling the forge, which places it inside its account
            standing: [space],
            // answer builds, npm and Git
            mounts: {
                builds: (request, _caller, context, store) => this.#builds(request, context, store),
                npm: (request, _caller, context, store) => this.#npm(request, context, store),
                git: (request, _caller, context, store) => this.#git(request, context, store),
            },
        };
    }

    /** Open the store of pushed builds in the home's blobs over the host's distribution. */
    static openStore(
        options: Pick<ForgeOptions, "blobs" | "environment" | "distribution">,
    ): BuildStore {
        return new BuildStore({
            blobs: options.blobs,
            environment: options.environment,
            layer: options.distribution,
            leaseMilliseconds: UNRELEASED_MILLISECONDS,
        });
    }

    /** Find the package claiming a global name in a forge's home, following the claims it needs. */
    static async package(
        name: string,
        reader: ClaimReader,
        home: Identifier<"space">,
    ): Promise<ObjectReference> {
        const found = (await Forge.find(name, reader, home)).package;
        if (found === undefined) {
            throw ForgeError.of("PACKAGE_NOT_FOUND", `package '${name}' not found`);
        }

        return found;
    }

    /** Find the account of a name's handle, and the package claiming the name, absent for none. */
    static async find(
        name: string,
        reader: ClaimReader,
        home: Identifier<"space">,
    ): Promise<{
        readonly accountId: Identifier<"account">;
        readonly package: ObjectReference | undefined;
    }> {
        // resolve the account handle, refusing an unclaimed one
        const { handle, local } = PackageName.split(name);
        await Forge.#acquire(reader, Claim.key(account, "handle", [handle]));
        const accountId = await new Directory(reader).account(handle);
        if (accountId === undefined) {
            throw ForgeError.of("PACKAGE_NOT_FOUND", `package '${name}' not found`);
        }

        // find the package claiming the name within the account
        const keyed = Claim.key(packageObject, "name", [accountId, local]);
        await Forge.#acquire(reader, keyed);
        const found = await Claim.owner(reader.read(claimTable), keyed);
        const claimed =
            found === undefined
                ? undefined
                : { ...packageObject.reference(home, found.objectId), id: found.objectId };

        return { accountId, package: claimed };
    }

    /** Find a repository by its account's handle and its name, refusing an unknown one. */
    static async repository(
        handle: string,
        name: string,
        reader: ClaimReader,
        home: Identifier<"space">,
    ): Promise<SelectRecord<typeof repository.table>> {
        // resolve the account handle, then the repository claiming the name within the account
        await Forge.#acquire(reader, Claim.key(account, "handle", [handle]));
        const accountId = await new Directory(reader).account(handle);
        const keyed =
            accountId === undefined ? undefined : Claim.key(repository, "name", [accountId, name]);
        if (keyed !== undefined) {
            await Forge.#acquire(reader, keyed);
        }
        const claimed =
            keyed === undefined ? undefined : await Claim.owner(reader.read(claimTable), keyed);
        const found =
            claimed === undefined
                ? undefined
                : await reader.read(repository.table).findFirst({
                      where: { scope: home, id: repository.identifier(claimed.objectId) },
                  });
        if (found === undefined) {
            throw ForgeError.of(
                "REPOSITORY_NOT_FOUND",
                `repository '@${handle}/${name}' not found`,
            );
        }

        return found;
    }

    /** Find the version of a package's newest release. */
    static async newest(
        packageId: Identifier<"package">,
        context: Pick<MethodContext, "read">,
    ): Promise<string | undefined> {
        const published = await context
            .read(release)
            .findMany({ where: { parent: { id: packageId } } });
        const [newest] = published
            .map((each) => each.version)
            .toSorted((left, right) => Version.compare(right, left));

        return newest;
    }

    /** Refuse a builtin under a handle other than the host's builtins'. */
    static async requireBuiltin(name: string, store: BuildStore): Promise<void> {
        // read the handles of the bundled builtins
        const handles = (await store.builtins()).map((each) => PackageName.split(each).handle);

        // refuse a builtin under another handle, which only the platform's account holds
        const { handle } = PackageName.split(name);
        if (!handles.includes(handle)) {
            throw ForgeError.of(
                "BUILTIN_DENIED",
                `builtin '${name}' is forbidden: only the handle of the host's builtins publishes builtins`,
            );
        }
    }

    /** Follow a claim's key at the universe on demand. */
    static #acquire(reader: ClaimReader, claimed: ReturnType<typeof Claim.key>): Promise<void> {
        const query = claim.query({
            scopes: "every",
            where: { index: claimed.index, key: claimed.key },
        });

        return reader.acquire({ scope: Scope.universe.id, queries: [query] }, CLAIM_TTL);
    }

    /** Find the package of a global name, reporting one the caller may not read as missing. */
    async find(
        name: string,
        context: RequestContext,
        objects: ObjectStore,
    ): Promise<ObjectReference> {
        // read the package as the caller, concealing a refusal
        const view = objects.database.snapshot();
        const reader: ClaimReader = {
            acquire: (shape, ttl) => objects.acquire(shape, ttl, context.signal),
            read: (table) => view.read(table),
        };
        const found = await Forge.package(name, reader, this.#options.home);
        await Forge.conceal("PACKAGE_NOT_FOUND", `package '${name}' not found`, () =>
            objects.query(
                context.access(found.scope),
                packageObject.call("get", { spaceId: found.scope, id: found.id }),
            ),
        );

        return found;
    }

    /** Serve published builds by digest, and uploads below a package to its publishers. */
    async #builds(
        request: Request,
        context: RequestContext,
        objects: ObjectStore,
    ): Promise<Response> {
        return this.store.fetch(request, new URL("/", this.#options.endpoint), {
            pull: async (_request, digest) => {
                await this.#readable(digest, context, objects);
            },
            push: async (upload, scope) => this.#authorizeUpload(upload, scope, context, objects),
        });
    }

    /** Answer a package's npm listing, or one release's tarball, to the package's readers. */
    async #npm(request: Request, context: RequestContext, objects: ObjectStore): Promise<Response> {
        // read the handle, the name and a tarball's version from the path, as npm clients ask
        const path = decodeURIComponent(new URL(request.url).pathname);
        const asked = NPM_PATH.exec(path);
        const [, handle, name, , version] = asked ?? [];
        if (handle === undefined || name === undefined) {
            throw ForgeError.of("PACKAGE_NOT_FOUND", `package at '${path}' not found`);
        }

        // find the package of the name, and read it as the caller, concealing each refusal
        const snapshot = objects.database.snapshot();
        const reader: ClaimReader = {
            acquire: (shape, ttl) => objects.acquire(shape, ttl),
            read: (table) => snapshot.read(table),
        };
        const full = `@${handle}/${name}`;
        const home = schema.identifier("space").parse(objects.scope);
        const found = (await Forge.find(full, reader, home)).package;

        // list tarballs below the forwarded npm address
        const prefix = request.headers.get(NPM_PREFIX_HEADER);
        const id = schema
            .identifier("universe")
            .safeParse(prefix === null ? undefined : NPM_PREFIX.exec(prefix)?.[1]);
        if (!id.success) {
            throw ForgeError.of(
                "NPM_PREFIX_INVALID",
                "npm request is invalid: the universe forwards it with its npm address prefix",
            );
        }
        const npm = UniverseOrigin.npm(this.#options.universe, id.data);

        // answer a builtin of the host's distribution where no package claims its name
        if (found === undefined) {
            const builtin = await (await this.#builtinsOnce()).get(full)?.();
            if (builtin === undefined) {
                throw ForgeError.of("PACKAGE_NOT_FOUND", `package '${full}' not found`);
            } else if (version !== undefined && version !== builtin.version) {
                throw ForgeError.of("RELEASE_NOT_FOUND", `release '${version}' not found`);
            } else if (version !== undefined) {
                return new Response(builtin.packed.bytes, {
                    headers: { "content-type": "application/octet-stream" },
                });
            }

            return Response.json(
                NpmPackument.of(full, { [LATEST_CHANNEL]: builtin.version }, [
                    {
                        version: builtin.version,
                        listed: builtin.packed.listed,
                        tarball: `${npm}/${full}/-/${name}-${builtin.version}.tgz`,
                    },
                ]),
            );
        }
        // refuse a package the caller cannot read, as if it did not exist
        await Forge.conceal("PACKAGE_NOT_FOUND", `package '${full}' not found`, () =>
            objects.query(
                context.access(found.scope),
                packageObject.call("get", { spaceId: found.scope, id: found.id }),
            ),
        );
        const parentId = schema.identifier("package").parse(found.id);

        // answer one release's tarball, which an exact version reaches even once yanked
        if (version !== undefined) {
            const [released] = await snapshot
                .read(release.table)
                .findMany({ where: { parent: { id: parentId }, version }, limit: 1 });
            if (released === undefined) {
                throw ForgeError.of("RELEASE_NOT_FOUND", `release '${version}' not found`);
            }
            const stored = await this.store.blobs.bytes(released.tarball);

            return new Response(stored, {
                headers: { "content-type": "application/octet-stream" },
            });
        }

        // answer the listing of each release new installs take, with its channels as dist-tags
        const parent = { id: parentId };
        const published = await snapshot
            .read(release.table)
            .findMany({ where: { parent, yankedAt: { isNull: true } } });
        const channels = await snapshot.read(channel.table).findMany({ where: { parent } });
        const versions = new Map(published.map((each) => [each.id, each.version]));
        const listing = NpmPackument.of(
            full,
            Object.fromEntries(
                channels.map((each) => [
                    each.name,
                    present(versions.get(each.release.id), "a channel's release"),
                ]),
            ),
            published.map((each) => ({
                version: each.version,
                listed: each.npm,
                tarball: `${npm}/${full}/-/${name}-${each.version}.tgz`,
                ...(each.deprecation === null ? {} : { deprecation: each.deprecation }),
            })),
        );

        return Response.json(listing);
    }

    /** Map each builtin of the host's distribution to its packing, each packed on its first ask. */
    #builtinsOnce(): Promise<ReadonlyMap<string, () => Promise<Builtin>>> {
        this.#builtins ??= this.#readBuiltins();

        return this.#builtins;
    }

    /** Read each release of the host's distribution by package name. */
    async #readBuiltins(): Promise<ReadonlyMap<string, () => Promise<Builtin>>> {
        // read the distribution's releases at once
        const { store } = this;
        const { environment } = this.#options;
        const entries = await Promise.all(
            this.#options.distribution.releases.map(async (image) => {
                // read the release's name and version, npm seeing source as a prerelease
                const opened = await store.image(image);
                const { name, version } = (await store.get(opened.root)).package;

                // read it on its first ask, once, packed and attached the first time ever
                let packing: Promise<Builtin> | undefined;
                const pack = () => {
                    packing ??= Forge.#tarball(store, image, name, environment).then((packed) => ({
                        version,
                        packed,
                    }));

                    return packing;
                };

                return [name, pack] as const;
            }),
        );

        return new Map(entries);
    }

    /** Read a builtin's tarball attached to its image, else pack and attach it. */
    static async #tarball(
        store: BuildStore,
        image: Digest,
        name: string,
        environment: Environment,
    ): Promise<Builtin["packed"]> {
        // read the tarball and its listing, once attached, as the image's links decide its versions
        const [tarball, listing] = await Promise.all([
            store.attachment(image, NPM_TARBALL),
            store.attachment(image, NPM_LISTING),
        ]);
        if (tarball !== undefined && listing !== undefined) {
            const [bytes, listed] = await Promise.all([store.file(tarball), store.file(listing)]);

            return {
                bytes,
                listed: NpmRelease.parse(JSON.parse(new TextDecoder().decode(listed))),
            };
        }

        // pack it, then attach both, so this store packs each builtin once
        const scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
        const named = { "destack.package.name": name };
        const packed = await scope.span("destack.npm.pack", named, () =>
            NpmTarball.pack(store, image, environment),
        );
        const listed = new TextEncoder().encode(JSON.stringify(packed.listed));
        await store.attachBytes(image, [
            { path: NPM_TARBALL, bytes: packed.bytes, mediaType: "application/gzip" },
            { path: NPM_LISTING, bytes: listed, mediaType: "application/json" },
        ]);

        return packed;
    }

    /** Answer Git's smart HTTP below a repository, as the caller's open of it allows. */
    async #git(request: Request, context: RequestContext, objects: ObjectStore): Promise<Response> {
        // read the repository and the Git path, writing for receive-pack alone
        const { pathname, searchParams } = new URL(request.url);
        const link = UniverseOrigin.link(decodeURIComponent(pathname));
        if (link?.kind !== "repository") {
            throw ForgeError.of("REPOSITORY_NOT_FOUND", "repository not found");
        }
        const service =
            link.path === "/info/refs" ? searchParams.get("service") : link.path.slice(1);
        const mode = service === RECEIVE_PACK ? "write" : "read";

        // ask an anonymous caller to authenticate, as git asks its credential helper on a 401
        if (Caller.isAnonymous(context.access())) {
            throw ForgeError.of(
                "CREDENTIAL_UNAUTHENTICATED",
                "authentication required: caller credential is missing",
            );
        }

        // find the repository, and open it as the caller, concealing each refusal
        const snapshot = objects.database.snapshot();
        const reader: ClaimReader = {
            acquire: (shape, ttl) => objects.acquire(shape, ttl, context.signal),
            read: (table) => snapshot.read(table),
        };
        const target = await Forge.repository(link.handle, link.name, reader, this.#options.home);
        const lease = await Forge.conceal("REPOSITORY_NOT_FOUND", "repository not found", () =>
            objects.query(
                context.access(target.scope),
                repository.call(mode === "write" ? "push" : "pull", repository.target(target)),
            ),
        );
        const response = await this.#repositories.serve(
            target,
            Lease.parse(lease),
            link.path,
            request,
        );

        // answer a read as it streams, or a push once its references are refreshed
        if (link.path !== `/${RECEIVE_PACK}` || !response.ok) {
            return response;
        }
        const body = new Uint8Array(await response.arrayBuffer());
        await objects.mutate(
            objects.as(repository),
            {
                id: RequestId.create(objects.environment),
                calls: [repository.call("refresh", repository.target(target))],
            },
            { component: "git" },
        );

        return new Response(body, { status: response.status, headers: response.headers });
    }

    /** Authorize an upload below an account's handle: an enrolled machine's or a publisher's. */
    async #authorizeUpload(
        request: Request,
        scope: string | undefined,
        context: RequestContext,
        objects: ObjectStore,
    ): Promise<void> {
        // require an identified caller uploading below an account
        if (Caller.isAnonymous(context.access())) {
            throw ForgeError.of(
                "CREDENTIAL_UNAUTHENTICATED",
                "authentication required: caller credential is missing",
            );
        }
        if (scope === undefined) {
            throw ForgeError.of(
                "UPLOAD_OUTSIDE_ACCOUNT_NOT_FOUND",
                "upload target account not found",
            );
        }

        // stage an enrolled machine's upload
        const isMachine = principal.machine.is(context.access().subject);
        if (!isMachine && !(await this.#isPublisher(scope, context, objects))) {
            throw ForgeError.of(
                "UPLOAD_OUTSIDE_ACCOUNT_NOT_FOUND",
                "upload target account not found",
            );
        }
    }

    /** Decide whether the caller may publish packages of a handle's account. */
    async #isPublisher(
        handle: string,
        context: RequestContext,
        objects: ObjectStore,
    ): Promise<boolean> {
        // find the account claiming the handle
        const keyed = Claim.key(account, "handle", [handle]);
        const snapshot = objects.database.snapshot();
        const reader: ClaimReader = {
            acquire: (shape, ttl) => objects.acquire(shape, ttl),
            read: (table) => snapshot.read(table),
        };
        await Forge.#acquire(reader, keyed);
        const found = await Claim.owner(reader.read(claimTable), keyed);
        if (found === undefined) {
            return false;
        }

        // check publish on a new package of the account
        const scope = present(context.scope, "the upload's space");
        const authorization = await objects.authorize(
            Transaction.reading(objects.database),
            scope,
            context.access(scope),
        );
        const id = packageObject.generateId(objects.environment);
        const row = packageObject.table[TABLE].defaults({ id, scope, accountId: found.objectId });
        const decision = await authorization.checkRows(packageObject.permission("publish"), scope, [
            row,
        ]);

        return decision.permitted.has(0);
    }

    /** Require the caller to read a package whose release's image is the digest or lists it. */
    async #readable(digest: Digest, context: RequestContext, objects: ObjectStore): Promise<void> {
        // find the packages of the releases of the image
        const missing = `build '${digest}' not found`;
        const table = release.table;
        const images = [digest, ...(await this.store.referrers(digest))];
        const rows = await objects.database
            .selectDistinct({ scope: table.scope, id: table.parentId })
            .from(table)
            .where(inArray(table.image, images));

        // pass at the first package the caller reads, concealing every refusal
        for (const owner of rows) {
            const isReadable = await Forge.conceal("BUILD_NOT_FOUND", missing, () =>
                objects.query(
                    context.access(owner.scope),
                    packageObject.call("get", { spaceId: owner.scope, id: owner.id }),
                ),
            ).then(
                () => true,
                (error: unknown) => {
                    if (!ForgeError.is(error, "BUILD_NOT_FOUND")) {
                        throw error;
                    }

                    return false;
                },
            );
            if (isReadable) {
                return;
            }
        }
        throw ForgeError.of("BUILD_NOT_FOUND", missing);
    }
}
