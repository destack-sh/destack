import type { HealthState } from "@destack/object/server";
import type * as Cloudflare from "@cloudflare/workers-types";
import { Directory, MachineKey } from "@destack/account/client";
import { TokenVerifier } from "@destack/access/token";
import * as accountObject from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { UniverseOrigin } from "@destack/account/address";
import type { ArtifactsNamespace } from "@destack/git/cloudflare";
import type { DatabaseConnection, Snapshot } from "@destack/db/database";
import {
    DurableObjectReader,
    Jurisdiction,
    DurableObjectDatabaseHost,
    type DurableObjectStorage,
} from "@destack/db/cloudflare";
import {
    HttpTransport,
    UpgradeSocket,
    copyRequest,
    type Environment,
    type FetchOptions,
} from "@destack/environment";
import { CONNECTING_IP_HEADER, WorkerdEnvironment } from "@destack/environment/workerd";
import { type LocalKeyring, MemoryKeychain } from "@destack/identity";
import { Envelope, EnvelopeConfiguration } from "@destack/identity/aws";
import { MailSender } from "@destack/email/sender";
import { mailConnector } from "@destack/email/transport";
import { CallKey, type Fetch, PackageMount, tablesOf } from "@destack/object";
import { principal } from "@destack/access";
import { Failure } from "@destack/error";
import { RelayHost } from "@destack/relay/server";
import { Scope } from "@destack/sync";
import { type Identifier, present, schema } from "@destack/schema";
import type { DurableObjectNamespace, PartitionBindings } from "./runtime/index.ts";
import { defineDatabase } from "@destack/db";
import { DIRECTORY_PREFIX, directoryConfiguration, directoryWorkload } from "./directory.ts";
import { R2Bucket } from "@destack/bucket/cloudflare";
import { BucketBlobStorage } from "@destack/bucket/blob";
import { BuildBundle } from "@destack/build/bundle";
import { DistributionManifest } from "@destack/package";
import { BuildLayer, type AssetBinding } from "@destack/package/manifest";
import { WorkerdDistribution } from "@destack/package/workerd";
import type { DurableObjectWorkloadInstance } from "@destack/object/cloudflare";
import { ObjectConnection } from "@destack/object/client";
import { WorkloadInstance } from "@destack/object/workload";
import { ResourceContext } from "@destack/resource/context";
import { SPACE_RETRY_MILLISECONDS } from "../space/partition.ts";
import machinePackage from "../package.ts";
import { MachineError } from "../error/index.ts";
import { BundleFiles } from "../gateway/file.ts";
import { OriginView } from "../gateway/view.ts";
import type { MachineEnrollment } from "../machine/enrollment.ts";
import { BuildCache, DRAIN_TIMEOUT_MILLISECONDS, Machine } from "../machine/index.ts";

/** The name of the object running the region's relay's root, and below it each tunnel's. */
const RELAY_OBJECT = "relay";

// NOTE #Architecture: module state, read-only and fixed to the Worker version
/** The releases the Worker version ships, whose values the isolate's objects share. */
let releases: BuildLayer | undefined;

// NOTE #Architecture: module state, shared by the isolate's space objects
/** The object types images declare, declared once per isolate for its space objects. */
let types: ReturnType<typeof BuildCache.typeCache> | undefined;

/** The bindings of a managed machine's spaces' storage. */
export interface CloudflareStorageBindings {
    /** The region's R2 bucket, by owner: `spaces/<space>/` and `directory/`. */
    readonly BUCKET: Cloudflare.R2Bucket;
    /** The name of the region's R2 bucket. */
    readonly DESTACK_BUCKET: string;
    /** The region's Artifacts namespace of the spaces' Git storages. */
    readonly ARTIFACTS: ArtifactsNamespace;
    /** The releases the Worker version ships, a build layer in its static assets. */
    readonly RELEASES: AssetBinding;
    /** Where the spaces' mail goes, as `MailSender` JSON. */
    readonly DESTACK_MAIL: string;
    /** The Worker's AWS access key: decrypting its sealed keys and sending the spaces' mail. */
    readonly AWS_ACCESS_KEY_ID: string;
    /** The secret of the Worker's AWS access key. */
    readonly AWS_SECRET_ACCESS_KEY: string;
}

/** The bindings of a managed machine's Worker. */
export interface MachineBindings extends PartitionBindings, CloudflareStorageBindings {
    /** The universe's Worker, through a service binding. */
    readonly UNIVERSE: { readonly fetch: (request: Request) => Promise<Response> };
    /** The managed machine the Worker runs as. */
    readonly DESTACK_MACHINE_ID: string;
    /** How the machine's root keys and key are sealed, as `EnvelopeConfiguration` JSON. */
    readonly DESTACK_ENVELOPE: string;
    /** The machine's root keys, sealed as its envelope says. */
    readonly DESTACK_ROOT_KEY: string;
    /** The machine's private key, as `KeyPair.generate` writes it, sealed as its envelope says. */
    readonly DESTACK_MACHINE_KEY: string;
    /** The universe's address, as `UniverseOrigin` JSON. */
    readonly DESTACK_UNIVERSE: string;
    /** The objects of the builds' graph views, one per manifest. */
    readonly GRAPH: DurableObjectNamespace;
    /** The jurisdiction of the machine's objects, empty for none. */
    readonly DESTACK_JURISDICTION: Jurisdiction;
    /** The domain of the installation origins the machine answers, such as destack.space. */
    readonly DESTACK_SPACE_DOMAIN: string;
    /** The handles of the accounts whose releases share isolates between spaces, as JSON. */
    readonly DESTACK_PUBLISHERS: string;
    /** The machine's own origin, whose paths address its spaces directly. */
    readonly DESTACK_ORIGIN: string;
    /** The binding of each managed machine, by the hosts of it and its relay, as JSON. */
    readonly DESTACK_PEERS: string;
}

/** The bindings of the managed machines and their relays, by host, refusing a missing binding. */
function peersOf(bindings: MachineBindings): ReadonlyMap<string, Fetcher> {
    const declared = schema
        .record(schema.string(), schema.string())
        .parse(JSON.parse(bindings.DESTACK_PEERS));

    return new Map(
        Object.entries(declared).map(([host, name]) => {
            const binding: unknown = Reflect.get(bindings, name);
            if (!isFetcher(binding)) {
                throw MachineError.of(
                    "CONFIGURATION_BROKEN",
                    `service binding '${name}' for '${host}' is missing`,
                );
            }

            return [host, binding];
        }),
    );
}

/** Copy a request a Worker sends a peer without the client address that marks a public one. */
function internal(request: Request): Request {
    const headers = new Headers(request.headers);
    headers.delete(CONNECTING_IP_HEADER);

    return copyRequest(request, { headers });
}

/** A service binding, which only the account's own Workers answer. */
interface Fetcher {
    /** Send a request to the bound Worker. */
    readonly fetch: (request: Request) => Promise<Response>;
}

/** Report whether a binding is a service binding. */
function isFetcher(value: unknown): value is Fetcher {
    return (
        typeof value === "object" &&
        value !== null &&
        "fetch" in value &&
        typeof value.fetch === "function"
    );
}

/** The secrets of a managed machine: its root keys and its identity. */
export interface CloudflareMachineKeys {
    /** The machine's root keys. */
    readonly keyring: LocalKeyring;
    /** The machine's identity, proven with its unsealed key. */
    readonly identity: MachineKey;
}

/**
 * The managed machine a Worker runs as: its bindings, directory replica and shipped releases.
 *
 * An isolate shares one among its requests, so it has values alone and no running reads.
 */
export class CloudflareMachine {
    /** The database of a managed machine's object: its directory replica. */
    static readonly database = defineDatabase({
        name: "directory",
        ...tablesOf({ packages: [], follows: [], tables: [] }),
        replicated: Machine.replicated,
    });

    /** The Worker's bindings. */
    readonly bindings: MachineBindings;
    /** The machine. */
    readonly id: Identifier<"machine">;
    /** The isolate's environment, sending account package requests through the universe. */
    readonly environment: Environment;
    /** The directory replica in the machine's object. */
    readonly replica: DatabaseConnection;
    /** The isolate-shared directory reader over the replica. */
    readonly directory: Directory;
    /** The isolate-shared token verifier over the directory. */
    readonly verifier: TokenVerifier;
    /** The universe's OAuth issuer. */
    readonly issuer: string;
    /** The distribution the Worker's bundle ships. */
    readonly manifest: DistributionManifest;
    /** The files of the platform's bundle the isolate answers. */
    readonly #files: BundleFiles;

    /** Create a managed machine from its parts. */
    constructor(
        fields: Pick<
            CloudflareMachine,
            "bindings" | "id" | "environment" | "replica" | "issuer" | "manifest"
        >,
    ) {
        // set the bindings, directory replica and shared verifier
        this.bindings = fields.bindings;
        this.id = fields.id;
        this.environment = fields.environment;
        this.replica = fields.replica;
        this.issuer = fields.issuer;
        this.manifest = fields.manifest;
        this.#files = new BundleFiles(fields.environment);
        this.directory = new Directory(fields.replica.snapshot());
        this.verifier = accountObject.Identity.verifier(
            fields.replica.snapshot(),
            () => fields.issuer,
            fields.environment,
        );
    }

    /** Read the universe's address from a Worker's bindings. */
    static universe(bindings: Pick<MachineBindings, "DESTACK_UNIVERSE">): UniverseOrigin {
        return UniverseOrigin.of(
            UniverseOrigin.schema.parse(JSON.parse(bindings.DESTACK_UNIVERSE)),
        );
    }

    /** Read the managed machine of a Worker's bindings in the isolate's system environment. */
    static async read(bindings: MachineBindings, system: Environment): Promise<CloudflareMachine> {
        // send the universe's and peers' requests through their bindings, others out
        const universe = CloudflareMachine.universe(bindings);
        const peers = peersOf(bindings);
        const source = HttpTransport.sourceOf(system.network);
        const send = (request: Request, options?: FetchOptions) => {
            // call the universe, and a peer machine or its relay, through their bindings
            const peer = peers.get(new URL(request.url).host);
            if (universe.serves(request.url) !== undefined) {
                return bindings.UNIVERSE.fetch(request);
            } else if (peer !== undefined) {
                return peer.fetch(internal(request));
            }

            return source.fetch(request, options);
        };

        // find the build the Worker's code runs from
        const manifest = await WorkerdDistribution.read();
        const distribution = DistributionManifest.distribution(manifest, "workerd");
        const { image } = present(
            distribution.release(machinePackage.id),
            "the release of the machine",
        );
        const environment: Environment = {
            ...system,
            build: image,
            network: new HttpTransport(
                { ...source, fetch: send, ...UpgradeSocket.network(send) },
                system.telemetry,
            ),
        };

        // read the directory from the replica in the machine's object, through a stub per request as the isolate outlives each
        const id = schema.identifier("machine").parse(bindings.DESTACK_MACHINE_ID);
        const objects = Jurisdiction.narrow(bindings.PARTITION, bindings.DESTACK_JURISDICTION);
        const replica = DurableObjectReader.connect(
            { fetch: (request) => objects.get(objects.idFromName(id)).fetch(request) },
            CloudflareMachine.database.tables,
            environment,
        );

        return new CloudflareMachine({
            bindings,
            id,
            environment,
            replica,
            issuer: universe.issuer,
            manifest,
        });
    }

    /** Unseal the machine's keys with AWS, which its objects alone use. */
    async unseal(): Promise<CloudflareMachineKeys> {
        // open the root keys and the machine's key
        const { bindings, environment, id } = this;
        const envelope = new Envelope(
            EnvelopeConfiguration.parse(JSON.parse(bindings.DESTACK_ENVELOPE)),
            Envelope.machine(id),
            {
                accessKeyId: bindings.AWS_ACCESS_KEY_ID,
                secretAccessKey: bindings.AWS_SECRET_ACCESS_KEY,
            },
            environment,
        );
        const [keyring, key] = await Promise.all([
            envelope.keyring(bindings.DESTACK_ROOT_KEY, environment),
            envelope.open(bindings.DESTACK_MACHINE_KEY),
        ]);

        // prove the machine's identity with its key
        const keychain = new MemoryKeychain();
        await keychain.save(id, key);

        return { keyring, identity: new MachineKey(id, keychain, environment) };
    }

    /** Open the releases the Worker version ships, with running reads of the caller's own. */
    async releases(): Promise<BuildLayer> {
        // take the layer opened first in the isolate, whose values every caller shares
        const opened =
            releases ?? (await BuildLayer.assets(this.bindings.RELEASES, this.environment));
        releases ??= opened;

        return releases.fork();
    }

    /** Answer a chunk of the platform's bundle in the isolate, absent for any other request. */
    chunk(request: Request): Promise<Response | undefined> {
        return this.#files.chunk(request, async () =>
            BuildBundle.platform("browser", await this.releases(), this.environment.crypto),
        );
    }

    /** Share the object types images declare between the isolate's space objects. */
    types(): ReturnType<typeof BuildCache.typeCache> {
        types ??= BuildCache.typeCache(this.environment.telemetry);

        return types;
    }

    /** Read the machine's row in the directory replica, absent before it is declared. */
    async #row(view: Pick<Snapshot, "read">) {
        return await view.read(accountObject.machine.table).findFirst({ where: { id: this.id } });
    }

    /** Read the machine's enrollment from its directory row, absent before it is declared. */
    async enrollment(view: Pick<Snapshot, "read">): Promise<MachineEnrollment | undefined> {
        const row = await this.#row(view);

        return row === undefined ? undefined : this.#enrolled(row.scope);
    }

    /** Write the enrollment of a managed machine its account declared. */
    #enrolled(accountId: MachineEnrollment["accountId"]): MachineEnrollment {
        const universe = CloudflareMachine.universe(this.bindings).toJSON();

        return { kind: "managed", accountId, universe, status: "enrolled" };
    }

    /** Read the machine's health from its directory row: up while declared and enabled. */
    async health(view: Pick<Snapshot, "read">): Promise<HealthState> {
        const row = await this.#row(view);
        const enrollment = row === undefined ? undefined : this.#enrolled(row.scope);

        return Machine.health(enrollment, row?.status);
    }

    /** Open the connector sending the spaces' mail where the deployment directs it. */
    mail() {
        // send through SES signed with the machine's access key, or print to the Worker's log
        const sender = MailSender.parse(JSON.parse(this.bindings.DESTACK_MAIL));
        const credentials = {
            accessKeyId: this.bindings.AWS_ACCESS_KEY_ID,
            secretAccessKey: this.bindings.AWS_SECRET_ACCESS_KEY,
        };
        const transport = MailSender.transport(sender, {
            credentials: async () => credentials,
            print: (text) => WorkerdEnvironment.print(text),
            environment: this.environment,
        });

        return mailConnector(sender.kind, transport);
    }

    /** Derive the key the machine's journals fingerprint sensitive inputs under. */
    callKey({ keyring }: Pick<CloudflareMachineKeys, "keyring">): Promise<CryptoKey> {
        return CallKey.of(keyring, this.environment.crypto);
    }

    /** Store the machine's replicas in its object's storage, starting each space placed here. */
    async startDirectory(
        storage: DurableObjectStorage,
        keys: CloudflareMachineKeys,
        start: (space: Identifier<"space">) => Promise<void>,
    ): Promise<DurableObjectWorkloadInstance> {
        // store the replicas in the object's own storage, in the isolate's environment
        const host = new DurableObjectDatabaseHost(storage, this.environment);
        const database = host.connect(CloudflareMachine.database);
        await database.migrate(CloudflareMachine.database.tables, { scope: this.id });

        // follow them as the machine through the universe's account package
        const publisher = this.publisher(keys);
        const instance = await WorkloadInstance.start(directoryWorkload, {
            environment: this.environment,
            resources: new ResourceContext().bind(directoryConfiguration, {
                database,
                blobs: new BucketBlobStorage(
                    new R2Bucket(this.bindings.BUCKET),
                    DIRECTORY_PREFIX,
                    this.environment,
                    { kind: "file" },
                ),
                machine: keys.identity,
                publisher,
                start,
            }),
            callKey: () => this.callKey(keys),
            serverOptions: () => ({
                environment: this.environment,
                authenticate: () => Promise.reject(CloudflareMachine.#refusal()),
                authorizeMachine: () => Promise.reject(CloudflareMachine.#refusal()),
                drainTimeout: DRAIN_TIMEOUT_MILLISECONDS,
            }),
        });

        return {
            // answer the reads of the replicas alone
            fetch: (request) => host.read(request),
            alarm: (deadline) => instance.alarm(deadline),
        };
    }

    /** Open the machine's connection to the universe's account package, followed as itself. */
    publisher({ identity }: Pick<CloudflareMachineKeys, "identity">): ObjectConnection {
        return ObjectConnection.open({
            url: ObjectConnection.url(
                PackageMount.url(
                    CloudflareMachine.universe(this.bindings).origin,
                    accountPackage.id,
                ),
            ),
            authorize: (request) =>
                identity
                    .at(this.issuer, (sent) => this.environment.network.fetch(sent))
                    .authorize(request, accountPackage.id, {}),
            environment: this.environment,
        });
    }

    /** Host the region's relay, at its region's relay origin, calling its instances' objects. */
    async relay(keys: CloudflareMachineKeys): Promise<RelayHost> {
        // read the machine's row in the directory replica
        const snapshot = this.replica.snapshot();
        const row = await snapshot
            .read(accountObject.machine.table)
            .findFirst({ where: { id: this.id } });

        // refuse a machine before the universe declares it
        if (row === undefined) {
            throw MachineError.of(
                "MACHINE_UNAVAILABLE",
                `machine '${this.id}' is unavailable: the universe has not declared it`,
            );
        }

        // read the machine's region
        const region = await accountObject.Region.require(
            snapshot,
            present(row.region, `the region of the managed machine ${this.id}`).id,
        );

        // follow the universe as the machine, and call each instance in its own object
        const publisher = this.publisher(keys);

        return new RelayHost({
            origin: region.relay,
            region: region.code,
            universe: CloudflareMachine.universe(this.bindings),
            principal: principal.machine.reference(Scope.universe.id, this.id),
            publisher: () => publisher,
            tunnels: (request) => this.relayObject(RelayHost.partition(request)).fetch(request),
            send: (request, options) => this.environment.network.fetch(request, options),
            refuse: (request, error) =>
                OriginView.refuse(request, error, this.environment.telemetry),
            environment: this.environment,
        });
    }

    /** Reach an object by its name, unavailable while Cloudflare restarts it. */
    static object(
        bindings: Pick<MachineBindings, "PARTITION" | "DESTACK_JURISDICTION">,
        name: string,
    ): { readonly fetch: Fetch } {
        const objects = Jurisdiction.narrow(bindings.PARTITION, bindings.DESTACK_JURISDICTION);

        return {
            fetch: async (request) => {
                // take a stub for each request, as a failed one stays broken
                try {
                    return await objects.get(objects.idFromName(name)).fetch(request);
                } catch (error) {
                    // pass on a request that its caller ended
                    if (Failure.isAbort(error)) {
                        throw error;
                    }

                    throw MachineError.of(
                        "MACHINE_UNAVAILABLE",
                        `object '${name}' is unavailable: Cloudflare restarts it`,
                        { cause: error, retryAfter: SPACE_RETRY_MILLISECONDS },
                    );
                }
            },
        };
    }

    /** Reach the object running the relay's root, or a tunnel's partition below it. */
    relayObject(partition: string | undefined): { readonly fetch: Fetch } {
        const name = partition === undefined ? RELAY_OBJECT : `${partition}--${RELAY_OBJECT}`;

        return CloudflareMachine.object(this.bindings, name);
    }

    /** Read the partition a relay object runs, the root's as absent, nothing for another object. */
    static relayPartition(name: string | undefined): { readonly partition?: string } | undefined {
        const suffix = `--${RELAY_OBJECT}`;

        // read the root's object
        if (name === RELAY_OBJECT) {
            return {};
        }
        // read a tunnel's, below the root's name
        else if (name?.endsWith(suffix) === true) {
            return { partition: name.slice(0, -suffix.length) };
        }
        // read any other object as none
        else {
            return undefined;
        }
    }

    /** Refuse a call to the replicas' packages, which serve nothing. */
    static #refusal() {
        return MachineError.of(
            "CALLS_NOT_FOUND",
            "call not found: a managed machine object does not accept calls",
        );
    }
}
