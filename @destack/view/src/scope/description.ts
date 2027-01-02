import { Backoff, type Environment, OUTAGE_RETRY, RetryPolicy } from "@destack/environment";
import { Failure } from "@destack/error";
import { ICON_KIND, IconDescription } from "@destack/icon/declare";
import type { graph, Kind, PackageVersion } from "@destack/package";
import { isSameList, nth, present, type schema } from "@destack/schema";
import {
    type ObjectType,
    PACKAGE_KIND,
    type PackageDescription,
    type PackageImplementationDescription,
} from "@destack/object";
import type { ObjectStoreDescription, TypeLayout } from "@destack/object/client";
import { ObjectTypeReference } from "@destack/sync";
import { useEnvironment, useMount, type ViewMount } from "../page/context.ts";
import {
    type Accessor,
    createMemo,
    createStream,
    createRoot,
    getOwner,
    onCleanup,
    type Owner,
    runWithOwner,
} from "../solid/reactive.ts";
import { openTypes } from "./replica.ts";

/** A package of the space's apps, whose reads are null while it is unavailable. */
export class PackageState {
    /** The package's build and listed types. */
    readonly implementation: PackageImplementationDescription;

    /** What the machine serves. */
    readonly #store: ObjectStoreDescription;
    /** The clock and network that a read waits with after an outage. */
    readonly #environment: Pick<Environment, "clock" | "network">;
    /** The packages of the machine, with this one. */
    readonly #packages: readonly PackageState[];
    /** The owner that the reads live under. */
    readonly #owner: Owner | null;
    /** The reads started, by their kind or their name. */
    readonly #reads = new Map<Kind | "layouts" | "types", Accessor<unknown>>();

    /** Read one of the packages of a machine, in a root under the current owner. */
    constructor(
        store: ObjectStoreDescription,
        implementation: PackageImplementationDescription,
        environment: Pick<Environment, "clock" | "network">,
        packages: readonly PackageState[],
    ) {
        // set the package, where it is read and its owner
        this.implementation = implementation;
        this.#store = store;
        this.#environment = environment;
        this.#packages = packages;
        this.#owner = createRoot(() => getOwner());
    }

    /** List the packages of a machine. */
    static list(
        store: ObjectStoreDescription,
        environment: Pick<Environment, "clock" | "network">,
    ): readonly PackageState[] {
        const packages: PackageState[] = [];
        for (const each of store.packages) {
            packages.push(new PackageState(store, each, environment, packages));
        }

        return packages;
    }

    /** Read the package's declaration, undefined for a library. */
    description(): PackageDescription | undefined | null {
        const declared = this.declarations(PACKAGE_KIND);

        return declared === null ? null : declared[0]?.description;
    }

    /** Read its declarations of a kind. */
    declarations<Description extends schema.Schema>(
        kind: Kind<Description>,
    ): readonly graph.Declaration<schema.Output<Description>>[] | null {
        return this.#read(kind, async (each) => await this.#store.declarations(each, kind));
    }

    /** Read the layouts of its types, each with its type. */
    layouts(): readonly TypeLayout[] | null {
        return this.#read("layouts", async (each) => await this.#store.layouts(each));
    }

    /** Read the object types it lists. */
    types(): readonly ObjectType[] | null {
        return this.#read(
            "types",
            async ({ types }) =>
                await Promise.all(types.map(async (type) => await this.#store.type(type))),
        );
    }

    /** Read a value of this package, which the first read starts for every package at once. */
    #read<Value>(
        key: Kind | "layouts" | "types",
        read: (implementation: PackageImplementationDescription) => Promise<Value>,
    ): Value | null {
        // start every package, as a pending read stops its caller before the next package
        if (!this.#reads.has(key)) {
            for (const each of this.#packages) {
                each.#reads.set(
                    key,
                    each.#follow(async () => await read(each.implementation)),
                );
            }
        }
        const value = present(this.#reads.get(key), "the read of the package");

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- each key has the reads of one value
        return value() as Value | null;
    }

    /** Follow a read, null while the package is unavailable. */
    #follow<Value>(read: () => Promise<Value>): Accessor<Value | null> {
        const seed = this.implementation.build;

        return runWithOwner(this.#owner, () =>
            createStream(() => {
                const stopping = new AbortController();
                onCleanup(() => stopping.abort());

                return attempts(read, seed, this.#environment, stopping.signal);
            }),
        );
    }
}

/** Follow what the machine serves: every app's packages, builds and object types. */
export function useObjectStoreDescription(): Accessor<ObjectStoreDescription> {
    // describe the machine on the first read
    const mount = useMount();

    return createStream(() => describeStore(mount()), { lazy: true });
}

/** Describe what the machine serves: as last read, then the current packages where they differ. */
async function* describeStore(
    mount: Pick<ViewMount, "describe">,
): AsyncGenerator<ObjectStoreDescription> {
    // yield the stored description first before checking current against the server
    const last = await mount.describe();
    yield last;

    // follow a changed app, and stay with the last packages in an outage
    const [current] = await Promise.allSettled([mount.describe(undefined, { isCurrent: true })]);
    if (current.status === "fulfilled") {
        if (current.value.digest !== last.digest) {
            yield current.value;
        }
    } else if (!Failure.isOutage(Failure.of(current.reason))) {
        throw current.reason;
    }
}

/** Follow the packages of the space's apps, each unavailable apart from the others. */
export function usePackages(): Accessor<readonly PackageState[]> {
    const environment = useEnvironment();
    const description = useObjectStoreDescription();

    return createMemo(() => PackageState.list(description(), environment));
}

/** Follow the layouts of the space's apps, with their types. */
export function useLayouts(): Accessor<readonly TypeLayout[]> {
    const packages = usePackages();

    // list each once, as a package may run several times
    return createMemo(() => {
        const layouts = packages().flatMap((each) => each.layouts() ?? []);

        return [...new Map(layouts.map((each) => [each.key, each])).values()];
    });
}

/** Read an object type by reference, as the replica of a scope declares it. */
export function useObjectType(
    reference: Accessor<ObjectTypeReference>,
    scope: Accessor<string>,
): Accessor<ObjectType> {
    const types = useObjectTypes(() => [reference()], scope);

    return () => nth(types(), 0);
}

/** Read object types by reference, in order, as the replica of a scope declares them. */
export function useObjectTypes(
    references: Accessor<readonly ObjectTypeReference[]>,
    scope: Accessor<string>,
): Accessor<readonly ObjectType[]> {
    // read the types and the scope apart, so other objects of the same types read nothing again
    const mounted = useMount();
    const wanted = createMemo(references, {
        equals: (one, other) =>
            isSameList(
                one.map((each) => ObjectTypeReference.key(each)),
                other.map((each) => ObjectTypeReference.key(each)),
            ),
    });
    const scoped = createMemo(scope);

    return createMemo(async () => {
        // declare them at the scope's replica
        const types = wanted();
        const mount = mounted();
        const replica = await openTypes(mount, scoped(), types, mount.signal);

        return types.map((type) => replica.$type(type));
    });
}

/** Load the icons that a package declares from the machine that serves it, once available. */
export async function loadIcons(
    owner: PackageVersion,
    mount: Pick<ViewMount, "describe" | "signal">,
    environment: Pick<Environment, "clock" | "network">,
): Promise<readonly IconDescription[]> {
    const read = async () => {
        // find the builds of the package
        const store = await mount.describe();
        const builds = store.packages.filter((each) => each.packageId === owner.id);

        // read the icons of each
        const declared = await Promise.all(
            builds.map(async (each) => await store.declarations(each, ICON_KIND)),
        );

        return declared.flat().map((each) => IconDescription.parse(each.description));
    };

    // wait until the package is available
    for await (const icons of attempts(read, owner.id, environment, mount.signal)) {
        if (icons !== null) {
            return icons;
        }
    }

    // leave the icons of a closed page open
    return await new Promise<never>(() => {});
}

/** Read a value until it is there, null during an outage, and end with the signal. */
async function* attempts<Value>(
    read: () => Promise<Value>,
    seed: string,
    { clock, network }: Pick<Environment, "clock" | "network">,
    signal: AbortSignal,
): AsyncGenerator<Value | null> {
    // wait longer after each outage
    const backoff = new Backoff(OUTAGE_RETRY, clock, network, (failures) =>
        RetryPolicy.draw(`${seed} ${String(failures)}`),
    );
    while (!signal.aborted) {
        // read it, and fail with anything else than an outage
        const [answer] = await Promise.allSettled([read()]);
        if (answer.status === "fulfilled") {
            yield answer.value;

            return;
        } else if (!Failure.isOutage(Failure.of(answer.reason))) {
            throw answer.reason;
        }

        // report the outage, and wait for the next attempt
        yield null;
        backoff.fail();
        try {
            await backoff.wait(signal);
        } catch (error) {
            // end with the signal
            if (!signal.aborted) {
                throw error;
            }
        }
    }
}
