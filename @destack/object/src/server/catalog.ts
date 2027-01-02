import { Published } from "../trait/published.ts";
import { Shareable } from "../trait/shareable.ts";
import { invitation } from "../access/invitation.ts";
import { relationship } from "../access/relationship.ts";
import { Failure } from "@destack/error";
import { BuildManifest } from "@destack/package/manifest";
import type { ObjectRemote } from "../replica/remote.ts";
import { graph, type PackageId, PackageVersion } from "@destack/package";
import { RelationGraph } from "../query/query.ts";
import type { EventStore } from "@destack/event/store";
import { Caller, Policy, principal, decisionTables, type TableMapping } from "@destack/access";
import { Authorizer } from "@destack/access/authorizer";
import { ObjectTypeReference, Scope, type Subject } from "@destack/sync";
import { TABLE, type Table } from "@destack/db";
import type { BlobStore, DatabaseConnection } from "@destack/db/database";
import { found, type Identifier, Ordinal, zip } from "@destack/schema";
import { PackageContext, type ServerContext } from "../workload/workload.ts";
import { PackageDescription } from "../declare/description.ts";
import { Package } from "../declare/package.ts";
import type { RowShape, Shape } from "../replica/shape.ts";
import { branchType, type BranchType } from "../branch/index.ts";
import { device } from "../object/device.ts";
import { ObjectType } from "../object/object.ts";
import { SYSTEM_TABLES } from "../stack/db.ts";
import { ObjectTypePool, ObjectDescription, type KnownDeclaration } from "../object/description.ts";
import type { UniverseDirectory } from "./directory.ts";
import type { EphemeralStorage } from "./ephemeral.ts";
import type { ExternalStorage } from "./external.ts";
import { Provisioned } from "../trait/provisioned.ts";
import { ResourceController, type ResourceControllerOptions } from "./provisioned.ts";
import { TrackedHistory } from "./tracked.ts";
import type { ObjectHandlerClient, ObjectHandlerHost } from "../handler/client.ts";
import type { PackageSource, ObjectPackage, PackageImplementation } from "./implementation.ts";
import { mapInstalledPackages } from "../installation/package.ts";

/** A policy a store authorizes beside its objects: a policy, a type, or a table mapping. */
type CatalogPolicy = Policy | ObjectType | TableMapping;

/** A served package: its handle, its code, its types and the installation serving it. */
type Served = Catalog["served"][number];

/** How a store implements an object type: its package and installation. */
export interface ObjectTypeImplementation {
    /** The installation serving the type, absent for its scope's own package. */
    readonly server: ServerContext | undefined;
    /** The package implementing the type. */
    readonly package: PackageVersion;
}

/** An installation a catalog leaves out, and why. */
export interface CatalogExclusion {
    /** The installation left out. */
    readonly installation: Identifier<"installation">;
    /** Its package, whose types the catalog lacks without it. */
    readonly packageId: PackageId;
    /** Why the catalog leaves it out. */
    readonly error: Error;
}

/** The stores a catalog's types need beside its database, and the principal owning local ones. */
type CatalogStores = Pick<
    CatalogOptions,
    "database" | "directory" | "ephemeral" | "events" | "remote" | "principal" | "device"
> & {
    /** The files of the external types. */
    readonly external: readonly ExternalStorage[];
};

/** What a catalog compiles from: a store's servers and handler clients over its database. */
export interface CatalogOptions {
    /** The packages the store serves, as builtins, installations or local code. */
    readonly servers: readonly PackageSource[];
    /** The handler clients of the installations whose packages run here without a workload. */
    readonly handlerClients?: readonly ObjectHandlerClient[];
    /** The host of the handlers that the clients run. */
    readonly handlerHost: ObjectHandlerHost;
    /** The principal of the store's work. */
    readonly principal: Subject;
    /** The device the store runs on, whose partition stores device-scoped local objects. */
    readonly device?: Subject;
    /** The partition the store's database is home to, which its policies decide below. */
    readonly partition?: string;
    /** Further policies and table mappings to authorize. */
    readonly policies?: readonly CatalogPolicy[];
    /** The built-in types the host knows beside those it serves, which installations refer to. */
    readonly known?: readonly ObjectType[];
    /** The database with the objects. */
    readonly database: DatabaseConnection;
    /** The partition's blobs, which package code reads through its context. */
    readonly blobs: BlobStore;
    /** The machine running the servers' provisioned resources, which providers require. */
    readonly machine?: Identifier<"machine">;
    /** The claim type recording the names of unique indexes, and the store serving it. */
    readonly directory?: UniverseDirectory;
    /** The memory store with the served ephemeral objects. */
    readonly ephemeral?: EphemeralStorage;
    /** The event log of the store's database, with its calls and served events types. */
    readonly events?: EventStore;
    /** The home a replica follows, absent at the home. */
    readonly remote?: ObjectRemote;
}

/** The packages a store serves, with their types, routes, tables and access rules. */
export class Catalog {
    /** The package sources it compiled from. */
    readonly servers: readonly PackageSource[];
    /** The handler clients it compiled from. */
    readonly handlerClients: readonly ObjectHandlerClient[];
    /** The served packages, each with its code, its types and the installation serving it. */
    readonly served: readonly {
        /** The package. */
        readonly package: ObjectPackage;
        /** The package's code. */
        readonly definition: PackageImplementation;
        /** The package's types, its handled ones in place of their declared defaults. */
        readonly objects: readonly ObjectType[];
        /** The installation serving the package, absent for a builtin. */
        readonly server: ServerContext | undefined;
        /** The server or isolate the package was read from, which a later compile reuses it for. */
        readonly source: PackageSource | ObjectHandlerClient;
    }[];
    /** The types the packages declare, without the text types serving their text. */
    readonly declared: readonly ObjectType[];
    /** The served durable object types. */
    readonly durable: readonly ObjectType[];
    /** The types whose queries run over rows replicated here, never followed nor changed here. */
    readonly replicas: readonly ObjectType[];
    /** The policies authorized beside the objects: the given, the referenced and the followed. */
    readonly policies: readonly CatalogPolicy[];
    /** The installations serving objects and their implementing packages, by type key. */
    readonly installed: ReadonlyMap<string, ObjectTypeImplementation>;
    /** The types the served code follows, whose rows live at their homes. */
    readonly follows: readonly ObjectType[];
    /** The shapes the served code follows: fixed, or one per row of its own types. */
    readonly shapes: readonly (Shape | RowShape)[];
    /** The files with the served external objects. */
    readonly external: readonly ExternalStorage[];
    /** The replicated scope tables the served types live in or relate to, which relist chains. */
    readonly chained: readonly Table[];
    /** The evaluator of the served objects' policies. */
    readonly authorizer: Authorizer;
    /** The durable types the store serves or decides, whose rows stand for their principals. */
    readonly decided: readonly ObjectType[];
    /** The served or authorized durable types whose rows the database replicates from home. */
    readonly replicated: readonly ObjectType[];
    /** The types follower replicas compile against: followed, decided, local and events ones. */
    readonly followed: RelationGraph;
    /** The relations between the object types served, which the served queries compile against. */
    readonly relations: RelationGraph;
    /** The tables the store's feed follows: decided, served local and decision tables. */
    readonly tables: readonly Table[];
    /** The tables of the served and replicated types, which the store declares to its database. */
    readonly stored: readonly Table[];
    /** The served kinds' resources, each controlled by the loop its trait builds. */
    readonly provisioned: readonly ObjectType[];
    /** The resource controllers reconciling the served kinds' resources. */
    readonly resources: readonly ResourceController[];
    /** The providers reconciling the served kinds' resources. */
    readonly providers: ResourceControllerOptions["providers"];
    /** The machine running the provisioned resources, absent for a store reconciling none. */
    readonly machine: Identifier<"machine"> | undefined;
    /** The declarations installed object types resolve against: the types, policies and kinds. */
    readonly known: readonly KnownDeclaration[];
    /** The scope's branch types, absent for a store without branches. */
    readonly branch: BranchType | undefined;
    /** The installations it refuses, with why: their declarations conflict with the others'. */
    readonly refused: readonly CatalogExclusion[];
    /** The installations it leaves out until types they refer to are served, with why. */
    readonly waiting: readonly CatalogExclusion[];
    /** The known object types, by table. */
    readonly index: ObjectTypeIndex;
    /** The served object type keys, for O(1) membership checks. */
    readonly servedKeys: ReadonlySet<string>;
    /** The served and replicated object types, keyed by type reference. */
    readonly typesByKey: ReadonlyMap<string, ObjectType>;

    /** Hold a compiled catalog. */
    private constructor(
        fields: Omit<
            { readonly [Key in keyof Catalog]: Catalog[Key] },
            | "isServing"
            | "hasMethods"
            | "objects"
            | "references"
            | "index"
            | "servedKeys"
            | "typesByKey"
        >,
    ) {
        // keep each compiled field
        this.servers = fields.servers;
        this.handlerClients = fields.handlerClients;
        this.served = fields.served;
        this.declared = fields.declared;
        this.durable = fields.durable;
        this.replicas = fields.replicas;
        this.policies = fields.policies;
        this.installed = fields.installed;
        this.follows = fields.follows;
        this.shapes = fields.shapes;
        this.external = fields.external;
        this.chained = fields.chained;
        this.authorizer = fields.authorizer;
        this.decided = fields.decided;
        this.replicated = fields.replicated;
        this.followed = fields.followed;
        this.relations = fields.relations;
        this.tables = fields.tables;
        this.stored = fields.stored;
        this.provisioned = fields.provisioned;
        this.resources = fields.resources;
        this.providers = fields.providers;
        this.machine = fields.machine;
        this.known = fields.known;
        this.branch = fields.branch;
        this.refused = fields.refused;
        this.waiting = fields.waiting;

        // index the known object types by table and by reference key
        this.index = new ObjectTypeIndex(
            fields.known.filter((known) => known instanceof ObjectType),
        );
        const servedKeys = new Set<string>();
        const typesByKey = new Map<string, ObjectType>();
        for (const object of fields.replicated) {
            typesByKey.set(ObjectTypeReference.key(object.typeReference), object);
        }
        for (const object of fields.relations.objects) {
            const key = ObjectTypeReference.key(object.typeReference);
            servedKeys.add(key);
            typesByKey.set(key, object);
        }
        this.servedKeys = servedKeys;
        this.typesByKey = typesByKey;
    }

    /** The object types served, as its relations hold them. */
    get objects(): readonly ObjectType[] {
        return this.relations.objects;
    }

    /** The declared types' references, by key. */
    get references(): ReadonlySet<string> {
        return new Set(this.declared.map((type) => ObjectTypeReference.key(type.typeReference)));
    }

    /** Whether the store serves methods its journal records, beside its local objects. */
    get isServing(): boolean {
        return this.declared.some((type) => type.storage !== "local");
    }

    /** Whether the store runs methods at all, its own local objects' among them. */
    get hasMethods(): boolean {
        return this.declared.length > 0;
    }

    /** Compile a store's servers and handler clients into its types, routes, tables and access. */
    static compile(given: CatalogOptions, previous?: Catalog): Catalog {
        try {
            return Catalog.#compile(given, previous, []);
        } catch (error) {
            // compile the installations one by one, as the failure does not say which one it is from
            return Catalog.#compileEach(given, previous, error);
        }
    }

    /** Compile the store's own packages, then add each installation, refusing one that fails. */
    static #compileEach(
        given: CatalogOptions,
        previous: Catalog | undefined,
        failure: unknown,
    ): Catalog {
        // list the installations from the earliest, as their identifiers sort by time
        const { servers, handlerClients = [] } = given;
        const installed = [
            ...servers.flatMap((source) =>
                source.kind === "installation" ? [{ source, server: source.server }] : [],
            ),
            ...handlerClients.map((source) => ({ source, server: source.server })),
        ].toSorted((left, right) =>
            Ordinal.compare(left.server.installation, right.server.installation),
        );

        // fail where nothing is installed
        if (installed.length === 0) {
            throw failure;
        }

        // compile the store's own packages
        const left = new Set<PackageSource | ObjectHandlerClient>(
            installed.map(({ source }) => source),
        );
        const refused: CatalogExclusion[] = [];
        const compile = () =>
            Catalog.#compile(
                {
                    ...given,
                    servers: servers.filter((each) => !left.has(each)),
                    handlerClients: handlerClients.filter((each) => !left.has(each)),
                },
                previous,
                refused,
            );
        let catalog = compile();

        // add each installation beside the earlier ones
        for (const { source, server } of installed) {
            left.delete(source);
            try {
                catalog = compile();
            } catch (error) {
                if (!(error instanceof Error)) {
                    throw error;
                }

                left.add(source);
                const { id: packageId } = BuildManifest.package(server.build.manifest);
                refused.push({ installation: server.installation, packageId, error });
            }
        }

        return refused.length === 0 ? catalog : compile();
    }

    /** Compile a catalog, leaving out the installations refused so far. */
    static #compile(
        given: CatalogOptions,
        previous: Catalog | undefined,
        refused: readonly CatalogExclusion[],
    ): Catalog {
        // read each server's package, reusing a previous catalog's read of the same server
        const { servers, handlerClients = [], machine, database } = given;
        const reused = (source: PackageSource | ObjectHandlerClient) =>
            previous?.served.filter((entry) => entry.source === source) ?? [];
        const implementations = servers.map(
            (each) => reused(each)[0] ?? Catalog.#packageOf(each, given),
        );

        // require the machine running any provisioned resources
        const providers = implementations.flatMap((each) => each.definition.providers ?? []);
        if (providers.length > 0 && machine === undefined) {
            throw new TypeError("provisioned resources need a machine");
        }

        // serve the isolated installations' packages, declared against what the servers make known
        const givenPolicies = given.policies ?? [];
        const implemented = implementations.flatMap((each) => each.objects);
        // follow the relationships and invitations of shared types beside the declared follows
        const sharing = implementations.some((each) =>
            each.objects.some((object) => Shareable.is(object)),
        )
            ? [relationship, invitation]
            : [];
        const implementedFollows = [
            ...implementations.flatMap((each) => each.definition.follows ?? []),
            ...sharing,
        ];
        const known = RelationGraph.known(implemented, [
            ...givenPolicies,
            ...ObjectType.dependencies(implemented),
            ...implementedFollows,
        ]);
        const waiting: CatalogExclusion[] = [];
        const served: Served[] = [
            ...implementations,
            ...handlerClients.flatMap((client) => {
                // reuse a previous read, else leave an isolate referring to types this store does not serve yet waiting
                const earlier = reused(client);
                if (earlier.length > 0) {
                    return earlier;
                }
                try {
                    return Catalog.#clientPackages(client, known, given);
                } catch (error) {
                    const { message } = Failure.of(error);
                    waiting.push({
                        installation: client.server.installation,
                        packageId: BuildManifest.package(client.server.build.manifest).id,
                        error: new Error(
                            `its types refer to ones this start does not serve yet: ${message}`,
                            { cause: error },
                        ),
                    });

                    return [];
                }
            }),
        ];

        // refuse each installation whose package or types this store cannot serve, failing loudly on its own
        const external = served.flatMap((each) =>
            each.definition.external === undefined ? [] : [each.definition.external],
        );
        const left = Catalog.#refuse(Catalog.#refusals(served, { ...given, external }), {
            given,
            previous,
            refused,
        });
        if (left !== undefined) {
            return left;
        }

        // route every package's types
        const routes = Catalog.#routes(served);

        // list the replicated types the store does not serve
        const replicas = [
            ...new Map(
                known
                    .filter((type) => type instanceof ObjectType)
                    .filter(
                        (type) =>
                            !routes.has(ObjectTypeReference.key(type.typeReference)) &&
                            database.replicates(type.table),
                    )
                    .map((type) => [ObjectTypeReference.key(type.typeReference), type]),
            ).values(),
        ];
        const declared = [...routes.values()].map((route) => route.type);
        const follows = [...new Set(implementedFollows)];

        // serve each type at its package's installation, else as a builtin
        const installed = new Map(
            [...routes].map(
                ([key, { entry }]) =>
                    [
                        key,
                        { server: entry.server, package: PackageVersion.of(entry.package) },
                    ] as const,
            ),
        );

        // add the replicated dependencies, then the followed types, to the policies
        const dependencies = ObjectType.dependencies(declared).filter((type) =>
            database.replicates(type.table),
        );
        const referencing = Catalog.#policies(declared, givenPolicies, dependencies);
        const chained = Catalog.#chainedTables(
            database,
            declared,
            [...declared, ...referencing].filter((each) => each instanceof ObjectType),
        );
        const policies = Catalog.#policies(declared, referencing, follows);

        // store the ephemeral and events types
        const relations = new RelationGraph(declared);
        const objects = relations.objects;
        Catalog.#serveStores(objects, given);

        // list the tables the objects and replicas store in the database
        const stored = [...objects, ...replicas]
            .filter((object) => object.storage === "durable" || object.storage === "events")
            .flatMap((object) => object.tables);

        // authorize the objects and the replicas the policies do not already decide
        const policed = new Set(policies.map((each) => Catalog.#policyKey(each)));
        const unpoliced = replicas.filter((type) => !policed.has(Catalog.#policyKey(type)));
        const authorizer = Catalog.#authorizer([...objects, ...unpoliced], {
            database,
            tables: [...new Set([...database.tables, ...stored])],
            policies,
            installed,
            ...(given.partition === undefined ? {} : { partition: given.partition }),
            ...(given.machine === undefined ? {} : { machine: given.machine }),
        });

        // refuse each installation whose tracked types read through a type without history
        const tracked = Catalog.#refuse(
            new Map(
                TrackedHistory.refusals(objects, authorizer)
                    .toReversed()
                    .map(({ object, error }) => [
                        found(routes, ObjectTypeReference.key(object.typeReference)).entry,
                        error,
                    ]),
            ),
            { given, previous, refused },
        );
        if (tracked !== undefined) {
            return tracked;
        }

        // follow the durable, local, events and decision tables, the replicated ones no installation here serves
        const decided = Catalog.#durable(objects, policies);
        const replicated = decided.filter(
            (object) =>
                database.replicates(object.table) &&
                !installed.has(ObjectTypeReference.key(object.typeReference)),
        );
        const local = objects.filter((object) => object.storage === "local");
        const events = objects.filter((object) => object.storage === "events");
        const tables = [
            ...new Set([
                ...(decided.length === 0 ? [] : SYSTEM_TABLES),
                ...decided.flatMap((object) => object.tables),
                ...local.flatMap((object) => object.tables),
                ...events.flatMap((object) => object.tables),
                ...decisionTables,
            ]),
        ];

        // build the resource controllers for served internal provisioned kinds
        const controlled = Catalog.#control(
            objects,
            machine === undefined ? undefined : { providers, machine },
        );

        return new Catalog({
            servers,
            handlerClients,
            served,
            declared,
            relations,
            durable: objects.filter((object) => object.storage === "durable"),
            replicas,
            policies,
            installed,
            follows,
            shapes: [
                ...served.flatMap((each) => each.definition.shapes ?? []),
                ...objects
                    .filter((object) => Published.is(object))
                    .flatMap((object) => Published.shapes(object, [...objects, ...replicas])),
            ],
            external,
            chained,
            authorizer,
            decided,
            replicated,
            followed: new RelationGraph(
                ObjectType.distinct([...follows, ...decided, ...local, ...events]),
            ),
            tables,
            stored,
            provisioned: controlled.provisioned,
            resources: controlled.resources,
            providers,
            machine,
            known: RelationGraph.known(objects, policies),
            branch: objects.some((type) => type.same(branchType.object)) ? branchType : undefined,
            refused,
            waiting,
        });
    }

    /** List a store's policies with the types whose policy it maps no other way. */
    static #policies(
        objects: readonly ObjectType[],
        policies: readonly CatalogPolicy[],
        types: readonly ObjectType[],
    ): CatalogPolicy[] {
        // add each type once, unless an object or policy already maps its policy
        const mapped = new Set([...objects, ...policies].map((each) => Catalog.#policyKey(each)));
        const added = types.filter((type) => {
            // add a type whose policy nothing maps yet, once
            const key = Catalog.#policyKey(type);
            const isAdded = !mapped.has(key);
            mapped.add(key);

            return isAdded;
        });

        return [...policies, ...added];
    }

    /** List the durable object types a store serves or decides. */
    static #durable(
        objects: readonly ObjectType[],
        policies: readonly (Policy | ObjectType | TableMapping)[],
    ): ObjectType[] {
        const types = [...objects, ...policies.filter((other) => other instanceof ObjectType)];

        return ObjectType.distinct(types).filter((object) => object.storage === "durable");
    }

    /** Control each served internal kind's resources that a provider here provides. */
    static #control(
        objects: readonly ObjectType[],
        provisioned: ResourceControllerOptions | undefined,
    ): {
        readonly provisioned: readonly ObjectType[];
        readonly resources: readonly ResourceController[];
    } {
        if (provisioned === undefined) {
            return { provisioned: [], resources: [] };
        }
        const controlled = objects
            .filter((object) => Provisioned.is(object))
            .filter(
                (object) =>
                    object.provisioned?.kind.provisioned.management !== "external" &&
                    provisioned.providers.some((provider) => provider.object.same(object)),
            )
            .map((object) => {
                const controller = new ResourceController(object, provisioned);

                return {
                    object: object.implement({ controllers: controller.controllers() }),
                    controller,
                };
            });

        return {
            provisioned: controlled.map((each) => each.object),
            resources: controlled.map((each) => each.controller),
        };
    }

    /** Build the authorizer over the objects, their scope types and other policies. */
    static #authorizer(
        objects: readonly ObjectType[],
        options: {
            readonly database: DatabaseConnection;
            /** The tables the database declares, and those the store declares to it. */
            readonly tables: readonly Table[];
            readonly policies: readonly CatalogPolicy[];
            readonly installed: ReadonlyMap<string, ObjectTypeImplementation>;
            readonly partition?: string;
            readonly machine?: Identifier<"machine">;
        },
    ): Authorizer {
        // map the types attached to the objects whose tables the database has beside them
        const stored = new Set(options.tables.map((table) => table[TABLE].sqlName));
        const attached: ObjectType[] = [];
        const known = new Set(objects.map((object) => object.sqlName));
        const pending = objects.flatMap((object) => object.attachments.map((each) => each.object));
        for (let type = pending.shift(); type !== undefined; type = pending.shift()) {
            if (!known.has(type.sqlName) && stored.has(type.sqlName)) {
                known.add(type.sqlName);
                attached.push(type);
                pending.push(...type.attachments.map((each) => each.object));
            }
        }

        // map packages onto the installations the database stores, each serving its types there
        const installations = [...objects, ...attached].find(
            (type) =>
                type.represents === principal.installation && stored.has(type.table[TABLE].sqlName),
        );
        const sets = installations === undefined ? [] : [mapInstalledPackages(installations.table)];
        const servers = new Map(
            installations === undefined
                ? []
                : [...options.installed].map(([key, served]) => [key, served.package.id]),
        );

        // collect each object type once and the types they relate to
        const served = [...objects, ...attached];
        const typed = new Map<string, ObjectType>();
        for (const type of [
            ...served,
            ...options.policies.filter((other) => other instanceof ObjectType),
        ]) {
            if (!typed.has(type.sqlName)) {
                typed.set(type.sqlName, type);
            }
        }
        const types = [...typed.values()];
        const related = [
            ...new Set(
                types
                    .flatMap((object) => object.related)
                    .filter((target) => !typed.has(target.sqlName)),
            ),
        ];

        // compile only against the tables the database declares, as its SQL runs there alone
        const { database, tables, partition, machine } = options;
        const server =
            machine === undefined
                ? undefined
                : Caller.of(principal.machine.reference(Scope.universe.id, machine)).subject;

        return new Authorizer(
            [
                // list the served types first, as the authorizer takes a type's first policy
                ...served.map((object) => object.policy),
                ...served.flatMap((object) =>
                    object.scopes
                        .flatMap((scope) => [scope, ...scope.ancestors])
                        .map((scope) => scope.policy),
                ),
                ...options.policies.map((other) =>
                    other instanceof Policy ? other : other.policy,
                ),
                ...related.map((object) => object.policy),
            ],
            [
                ...[...types, ...related].map((object) => object.mapping),
                ...options.policies.flatMap((other) =>
                    other instanceof Policy || other instanceof ObjectType ? [] : [other],
                ),
            ],
            {
                replicated: new Set(tables.filter((table) => database.replicates(table))),
                tables: new Set(tables),
                ...(partition === undefined ? {} : { partition }),
                ...(server === undefined ? {} : { server }),
                sets,
                servers,
            },
        );
    }

    /** List the served entries a store cannot serve, with why: served twice, or lacking a store. */
    static #refusals(served: readonly Served[], options: CatalogStores): Map<Served, Error> {
        // check the store's own packages first, so an installation never takes their types
        const packages = new Set<string>();
        const types = new Map<string, Served>();
        const refusals = new Map<Served, Error>();
        const ordered = [
            ...served.filter((entry) => entry.server === undefined),
            ...served.filter((entry) => entry.server !== undefined),
        ];
        for (const entry of ordered) {
            // refuse the entry's first type the store cannot serve, else its package served twice
            const refused = entry.objects
                .map((type) => Catalog.#typeRefusal(type, entry, types, options))
                .find((each) => each !== undefined);
            const error =
                refused ??
                (packages.has(entry.package.id)
                    ? new TypeError(`package '${entry.package.name}' is served twice`)
                    : undefined);

            // record a refusal, else serve the entry's package and types
            if (error !== undefined) {
                refusals.set(entry, error);
            } else {
                packages.add(entry.package.id);
                for (const type of entry.objects) {
                    types.set(ObjectTypeReference.key(type.typeReference), entry);
                }
            }
        }

        return refusals;
    }

    /** Explain why a store cannot serve a type, absent when it can. */
    static #typeRefusal(
        type: ObjectType,
        entry: Served,
        routed: ReadonlyMap<string, Served>,
        options: CatalogStores,
    ): Error | undefined {
        // refuse an installed type that this release of the engine cannot read
        const invalid = entry.server === undefined ? undefined : type.findInvalid();
        if (invalid !== undefined) {
            return invalid;
        }

        // refuse a type served twice, and one under the shared replica procedures' name
        const earlier = routed.get(ObjectTypeReference.key(type.typeReference));
        if (earlier !== undefined) {
            const earlierDescription = Catalog.#servedBy(earlier);
            const laterDescription = Catalog.#servedBy(entry);

            return new TypeError(
                `${earlierDescription} and ${laterDescription} both implement ${type.name} objects of '${type.package.id}'`,
            );
        }
        // refuse a local type outside the scope of the store's principal and device
        else if (
            type.storage === "local" &&
            !type.scopes.some(
                (scope) =>
                    scope.policy.is(options.principal) ||
                    (options.device !== undefined && scope.policy.is(options.device)),
            )
        ) {
            return new TypeError(`local object ${type.name} only exists in its scope's store`);
        }
        // refuse indexes without the claims recording their names
        else if (Object.keys(type.indexes).length > 0 && options.directory === undefined) {
            return new TypeError(
                `object ${type.name} declares indexes but has no claim type for their names`,
            );
        }
        // refuse an ephemeral type in the store's scope without a memory store
        else if (
            type.storage === "ephemeral" &&
            options.ephemeral === undefined &&
            type.scopes.some((scope) => scope.policy.is(options.principal))
        ) {
            return new TypeError(`ephemeral object ${type.name} needs a store`);
        }
        // refuse an events type at a home without its event log
        else if (
            type.storage === "events" &&
            options.remote === undefined &&
            options.events?.database !== options.database
        ) {
            return new TypeError(`events object ${type.name} needs the store's event log`);
        }
        // refuse an external type without files
        else if (
            type.storage === "external" &&
            !options.external.some((storage) => storage.objects.some((each) => each.same(type)))
        ) {
            return new TypeError(`external object ${type.name} needs files`);
        }

        return undefined;
    }

    /** Compile again without the refused installations, failing on the store's own package. */
    static #refuse(
        refusals: ReadonlyMap<Served, Error>,
        compiling: {
            readonly given: CatalogOptions;
            readonly previous: Catalog | undefined;
            readonly refused: readonly CatalogExclusion[];
        },
    ): Catalog | undefined {
        // fail on the store's own package, which no installation stands for
        const entries = [...refusals];
        const own = entries.find(([entry]) => entry.server === undefined);
        if (own !== undefined) {
            throw own[1];
        }

        // compile again without the refused installations, recording why each is left out
        if (entries.length === 0) {
            return undefined;
        }
        const { given, previous, refused } = compiling;
        const sources = new Set(entries.map(([entry]) => entry.source));
        const left = entries.flatMap(([entry, error]) =>
            entry.server === undefined
                ? []
                : [
                      {
                          installation: entry.server.installation,
                          packageId: entry.package.id,
                          error,
                      },
                  ],
        );

        return Catalog.#compile(
            {
                ...given,
                servers: given.servers.filter((each) => !sources.has(each)),
                handlerClients: (given.handlerClients ?? []).filter((each) => !sources.has(each)),
            },
            previous,
            [...refused, ...left],
        );
    }

    /** Store the ephemeral and events types in their stores. */
    static #serveStores(
        objects: readonly ObjectType[],
        options: Pick<CatalogOptions, "ephemeral" | "events">,
    ): void {
        options.ephemeral?.serve(objects.filter((object) => object.storage === "ephemeral"));
        options.events?.register(
            objects
                .filter((object) => object.storage === "events")
                .map((object) => object.eventKind()),
        );
    }

    /** Read a server's package for an installation, its handled types over their defaults. */
    static #packageOf(source: PackageSource, options: CatalogOptions): Served {
        // read the package's code as its installation's, else as a builtin's
        const server = source.implementation;
        const context = source.kind === "installation" ? source.server : undefined;
        // refuse a handled type of the package that its handle neither declares nor its providers provision with their states
        const definition = server.definition(PackageContext.of(context, options.blobs));
        const handled = definition.objects ?? [];
        const served = Object.values(server.package.objects);
        const provisioned = (definition.providers ?? []).flatMap((provider) =>
            Provisioned.types(provider.object),
        );
        const others = handled.filter((type) => !served.some((each) => each.same(type)));
        const stray = others.find(
            (type) =>
                type.package.id === server.package.id &&
                !provisioned.some((each) => each.same(type)),
        );
        if (stray !== undefined) {
            throw new TypeError(`'${server.package.name}' does not declare object '${stray.name}'`);
        }

        // serve the declared types, external ones only with their files, provisioned ones only handled or provisioned
        const filed = definition.external?.objects ?? [];
        const declared = served
            .filter((type) => type.storage !== "external" || filed.some((each) => each.same(type)))
            .filter(
                (type) =>
                    type.provisioned === undefined ||
                    [...handled, ...provisioned].some((each) => each.same(type)),
            )
            .map((type) => handled.find((each) => each.same(type)) ?? type);

        return {
            package: server.package,
            definition,
            objects: Catalog.#typesAt([...declared, ...others], options),
            server: context,
            source,
        };
    }

    /** List the types a store serves, leaving the local ones of a device to the device's store. */
    static #typesAt(types: readonly ObjectType[], options: CatalogOptions): readonly ObjectType[] {
        // serve every type at a device's store
        const nodes = [options.principal, options.device].filter((each) => each !== undefined);
        if (nodes.some((node) => device.policy.is(node))) {
            return types;
        }

        return types.filter((type) => type.storage !== "local" || !type.livesInType(device));
    }

    /** Route each package's declared types to it, refusing two packages implementing one. */
    static #routes(
        served: readonly Served[],
    ): ReadonlyMap<string, { readonly type: ObjectType; readonly entry: Served }> {
        // implement each package's declared types, which the refusals left served once
        const types = served.flatMap((entry) => entry.objects.map((type) => ({ type, entry })));

        // attach each trait's attachment types to the served types
        const composed = ObjectType.compose(types.map((each) => each.type));

        return new Map(
            zip(types, composed).map(
                ([{ entry }, type]) =>
                    [ObjectTypeReference.key(type.typeReference), { type, entry }] as const,
            ),
        );
    }

    /** Describe who serves a package: its installation, else its scope as its own. */
    static #servedBy(entry: Served): string {
        return entry.server !== undefined
            ? `installation '${entry.server.installation}'`
            : `the scope's own '${entry.package.name}'`;
    }

    /** Serve an installation's package, running the code of its types in its isolate. */
    static #clientPackages(
        client: ObjectHandlerClient,
        known: Iterable<KnownDeclaration>,
        options: CatalogOptions,
    ): Served[] {
        // declare the installation's types and index them beside the known ones by reference
        const { declarations, server } = client;
        const platform = [...known];
        const types = ObjectTypePool.of(platform).declare(
            ObjectDescription.installed(declarations),
        );
        const byReference = new Map(
            [...platform, ...types]
                .filter((declared) => declared instanceof ObjectType)
                .map((type) => [ObjectTypeReference.key(type.typeReference), type]),
        );
        const owner = BuildManifest.package(server.build.manifest);
        const local = declarations.filter(
            (entry) => graph.Moniker.packageId(entry.symbol) === owner.id,
        );

        // route each described type, implementing the package's types in the isolate
        const route = (routes: PackageDescription["objects"]): Record<string, ObjectType> =>
            Object.fromEntries(
                Object.entries(routes).map(([name, reference]) => {
                    // refuse a route of a type nothing here declares
                    const type = byReference.get(ObjectTypeReference.key(reference));
                    if (type === undefined) {
                        throw new TypeError(
                            `installation '${server.installation}' routes undeclared type '${ObjectTypeReference.key(reference)}'`,
                        );
                    }

                    // implement the package's types in the isolate and route other types as declared
                    return [
                        name,
                        reference.packageId === owner.id
                            ? client.implement(type, options.handlerHost)
                            : type,
                    ];
                }),
            );

        // serve the package's objects, its mounts left to its workloads
        return [PackageDescription.find(local)]
            .filter((described) => described !== undefined)
            .flatMap((described): Served[] => {
                // leave a package of no objects unserved, its mounts to its workloads
                if (Object.keys(described.objects).length === 0) {
                    return [];
                }

                // implement the package's objects as the installation
                const objects = route(described.objects);
                const since = described.since === undefined ? {} : { since: described.since };
                const handle = Package.of(owner, { objects: Object.values(objects), ...since });

                return [
                    {
                        package: handle,
                        definition: {},
                        objects: Catalog.#typesAt(Object.values(objects), options),
                        server,
                        source: client,
                    },
                ];
            });
    }

    /** Key a type's policy by its package and name, the identity the authorizer maps once. */
    static #policyKey(declared: Policy | ObjectType | TableMapping): string {
        const { policy } = declared instanceof Policy ? { policy: declared } : declared;

        return `${policy.definition.packageId} ${policy.name}`;
    }

    /** List the replicated scope tables served types live in or relate to, which relist chains. */
    static #chainedTables(
        database: DatabaseConnection,
        objects: readonly ObjectType[],
        types: readonly ObjectType[],
    ): Table[] {
        return types
            .filter(
                (type) =>
                    database.replicates(type.table) &&
                    objects.some((object) =>
                        [...object.scopes, ...object.related].some((each) => each.same(type)),
                    ),
            )
            .map((type) => type.table);
    }
}

/** Object types by their tables. */
export class ObjectTypeIndex {
    /** The object types, by table. */
    readonly #objects: ReadonlyMap<Table, ObjectType>;

    /** Index object types by their tables. */
    constructor(objects: readonly ObjectType[]) {
        this.#objects = new Map(objects.map((object) => [object.table, object]));
    }

    /** Read the object type of a table, absent for another table. */
    get(table: Table): ObjectType | undefined {
        return this.#objects.get(table);
    }

    /** List an object type's guarded columns, but those a permission reads. */
    concealable(table: Table, permission?: string): readonly string[] {
        // leave out texts, whose chunks are rows of their own
        const { columns } = table[TABLE];
        const guarded = this.#objects.get(table)?.concealable(permission) ?? [];

        return guarded.filter((name) => Object.hasOwn(columns, name));
    }

    /** List the permissions guarding some columns of an object type. */
    guards(table: Table, columns: readonly string[]): readonly string[] {
        const object = this.#objects.get(table);

        return [...new Set(columns.flatMap((column) => object?.guards[column] ?? []))];
    }
}
