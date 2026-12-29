import { TaskGroup, type Clock, type Environment } from "@destack/environment";
import { TABLE } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import {
    EVERY_SCOPE,
    Claim,
    ClaimLookup,
    claimTable,
    type ObjectType,
    PackageMount,
    SpaceMount,
} from "@destack/object";
import { nth, present, schema, type Identifier } from "@destack/schema";
import { ObjectConnection, Observable } from "@destack/object/client";
import { ObjectConnectionState, type ObjectRemote, type Shape } from "@destack/object";
import type { PackageId } from "@destack/package";
import objectPackage from "@destack/object/package";
import { type ObjectReference, Scope, type Subject } from "@destack/sync";
import { Account, account } from "../object/account.ts";
import { user } from "../object/user.ts";
import { space } from "../object/space.ts";
import { Endpoint, endpoint } from "../object/endpoint.ts";
import { machine } from "../object/machine.ts";
import { claim } from "../object/claim.ts";
import { key } from "../object/key.ts";
import { region } from "../object/region.ts";
import { placement, type PlacementEndpoint } from "../object/placement.ts";
import { SpaceAddress, type SpaceOrigin } from "../address/address.ts";
import { AccountError } from "../error/error.ts";

/** An object a name resolves to, and whether the name is its current or a former one. */
export interface DirectoryHolder<Identity extends string> {
    /** The object. */
    readonly id: Identifier<Identity>;
    /** Whether the object holds the name now, or held it before a rename. */
    readonly state: "active" | "former";
}

/** The directory: handles, space addresses `<name>--<handle>`, placements and machines. */
export class Directory<View extends Pick<Snapshot, "read"> = Snapshot> {
    /** The view of the replicated placements, names and endpoints. */
    readonly snapshot: View;

    /** Resolve over a view of the directory's rows, a snapshot or a call's reads. */
    constructor(snapshot: View) {
        this.snapshot = snapshot;
    }

    /** The object types the directory replicates. */
    static readonly objects = [region, placement, claim, machine, key, endpoint];

    /** The directory's rows at the universe. */
    static shape(): Shape {
        return {
            scope: Scope.universe.id,
            queries: [
                region.query({ scope: EVERY_SCOPE }),
                placement.query({ scope: EVERY_SCOPE }),
                claim.query({ scope: EVERY_SCOPE }),
                machine.query({ scope: EVERY_SCOPE }),
                // replicate the keys of machines alone, leaving out people's clients
                key.query({
                    scope: EVERY_SCOPE,
                    where: {
                        parent: { packageId: machine.typeReference.packageId, type: machine.name },
                    },
                }),
                endpoint.query({ scope: EVERY_SCOPE }),
            ],
        };
    }

    /** Find the account claiming a handle, none for a handle the platform organization reserves. */
    async account(handle: string): Promise<Identifier<"account"> | undefined> {
        return (await this.holder(handle))?.id;
    }

    /** Find the account claiming a handle now or before a rename, with which it is. */
    async holder(handle: string): Promise<DirectoryHolder<"account"> | undefined> {
        const owner = await Claim.owner(
            this.snapshot.read(claimTable),
            Claim.key(account, "handle", [handle]),
        );

        return owner !== undefined && account.identifies(owner.objectId)
            ? { id: account.identifier(owner.objectId), state: owner.state }
            : undefined;
    }

    /** Find the handle an account claims now, none for an account claiming none. */
    async handle(accountId: string): Promise<string | undefined> {
        const [claimed] = await this.snapshot.read(claimTable).findMany({
            where: {
                index: Claim.index(account, "handle"),
                objectId: accountId,
                state: { ne: "former" },
            },
        });

        return claimed === undefined
            ? undefined
            : schema.string().parse(nth(Claim.values(claimed), 0));
    }

    /** Find the person whose account claims a handle, absent for an organization's or none. */
    async person(handle: string): Promise<Subject | undefined> {
        // read who owns the account with the handle: a person or an organization
        const owner = await Claim.owner(
            this.snapshot.read(claimTable),
            Claim.key(account, "handle", [handle]),
        );
        const person = schema.identifier("user").safeParse(owner?.owner);

        return person.success ? user.reference(Scope.universe.id, person.data) : undefined;
    }

    /** Read the address of a person, an account or a space, absent for others and without one. */
    async address(subject: Subject): Promise<string | undefined> {
        // address a person by their account's handle, and a space by its name after it
        if (user.is(subject) || account.is(subject)) {
            const id = user.is(subject) ? Account.personal(subject.id) : subject.id;
            const handle = await this.handle(id);

            return handle === undefined ? undefined : `@${handle}`;
        } else if (space.is(subject)) {
            const origin = await this.origin(space.identifier(subject.id));

            return origin === undefined ? undefined : SpaceAddress.of(origin);
        }

        return undefined;
    }

    /** Find the account claiming an object's identifier, absent for an unclaimed object. */
    async owner(type: ObjectType, id: string): Promise<Identifier<"account"> | undefined> {
        const claims = ClaimLookup.of(this.snapshot.read(claimTable));
        const found = await Claim.lookup(type, claims, "id", [id]);

        return found === undefined ? undefined : schema.identifier("account").parse(found.scope);
    }

    /** Find an account's object of a type at an address, and whether the address is former. */
    async find<Object extends ObjectType>(
        type: Object,
        address: string,
    ): Promise<
        | (ObjectReference & {
              readonly id: Identifier<Object["identity"]>;
              readonly state: "active" | "former";
          })
        | undefined
    > {
        // find the account with the handle, now or before a rename
        const parsed = SpaceAddress.safeParse(address);
        const origin = parsed.success ? SpaceAddress.origin(parsed.data) : undefined;
        const holder = origin === undefined ? undefined : await this.holder(origin.handle);
        if (origin === undefined || holder === undefined) {
            return undefined;
        }

        // find the object claiming the name within the account, former when either name is
        const claims = ClaimLookup.of(this.snapshot.read(claimTable));
        const found = await Claim.lookup(type, claims, "name", [origin.space], holder.id);
        const isFormer = holder.state === "former" || found?.state === "former";

        return found === undefined
            ? undefined
            : {
                  ...type.reference(found.scope, found.id),
                  id: schema.identifier<Object["identity"]>(type.identity).parse(found.id),
                  state: isFormer ? "former" : "active",
              };
    }

    /** Read the current address of a space: its name and its account's handle now. */
    async origin(spaceId: Identifier<"space">): Promise<SpaceOrigin | undefined> {
        // read the space's current name and the account it belongs to
        const [named] = await this.snapshot.read(claimTable).findMany({
            where: {
                index: Claim.index(space, "name"),
                objectId: spaceId,
                state: { ne: "former" },
            },
        });
        if (named === undefined) {
            return undefined;
        }

        // read the account's current handle
        const handle = await this.handle(named.owner);

        return handle === undefined
            ? undefined
            : { space: schema.string().parse(nth(Claim.values(named), 0)), handle };
    }

    /** Resolve an address of an object type to its placement and the URL its machine answers at. */
    async resolve<Object extends ObjectType>(
        type: Object,
        address: string,
        now: number,
    ): Promise<PlacementEndpoint & { readonly id: Identifier<Object["identity"]> }> {
        // find the object, then where its space answers
        const named = await this.find(type, address);
        if (named === undefined) {
            throw AccountError.of("ADDRESS_NOT_FOUND", `address '${address}' not found`);
        }
        const located = await this.locate(schema.identifier("space").parse(named.id), now);

        return { id: named.id, ...located };
    }

    /** Locate a space's placement and the URL its machine answers at now. */
    async locate(spaceId: Identifier<"space">, now: number): Promise<PlacementEndpoint> {
        // read the placement, refusing a pending space, then where its machine answers
        const placed = await this.placement(spaceId);
        if (placed === undefined) {
            throw AccountError.of(
                "SPACE_UNAVAILABLE",
                "space is unavailable: no machine runs it yet",
            );
        }
        const url = await this.answering(placed.placement.machine, now);

        return { ...placed, url };
    }

    /** Locate a package of a space, served by its one installation of it, on its machine now. */
    async package(spaceId: Identifier<"space">, packageId: string, now: number): Promise<string> {
        const { url } = await this.locate(spaceId, now);

        return `${SpaceMount.url(url, spaceId)}${PackageMount.path(packageId)}`;
    }

    /** Read a space's placement and its machine's URL now, absent until both are known. */
    async serving(
        spaceId: Identifier<"space">,
        now: number,
    ): Promise<PlacementEndpoint | undefined> {
        // read the placement, then the endpoint its machine publishes
        const placed = await this.placement(spaceId);
        const published =
            placed === undefined
                ? undefined
                : await this.snapshot
                      .read(endpoint.table)
                      .findFirst({ where: { parent: { id: placed.placement.machine } } });

        return placed === undefined ||
            published === undefined ||
            !Endpoint.isAnswering(published, now)
            ? undefined
            : { ...placed, url: published.url };
    }

    /** Follow and call a space's rows at a package's mount, its object package's by default. */
    publisher(
        this: Directory,
        scope: string,
        authorize: (request: Request) => Promise<Request>,
        environment: Environment,
        packageId: PackageId = objectPackage.id,
    ): ObjectRemote & Disposable {
        // connect to the space's object package where the directory places it, closing the connection to where it was
        const spaceId = schema.identifier("space").parse(scope);
        const watched = [placement.table[TABLE].sqlName, endpoint.table[TABLE].sqlName];
        const { commits } = this.snapshot.database.state;
        let current: ObjectConnection | undefined;
        let currentVersions: readonly number[] | undefined;
        let currentLapsesAt: number | null = null;
        const tasks = new TaskGroup();
        let following = new AbortController();
        const disposal = new AbortController();
        const connection = new Observable<ObjectConnectionState>(ObjectConnectionState.connecting);
        const readVersions = (): readonly number[] | undefined => {
            commits.listen();

            return commits.isComplete && watched.every((table) => commits.isVersioned(table))
                ? commits.versions(watched)
                : undefined;
        };
        const connect = (located: PlacementEndpoint) => {
            // refuse once closed
            disposal.signal.throwIfAborted();

            // reuse the connection to the space's machine, else open one
            const mounted = `${SpaceMount.url(located.url, spaceId)}${PackageMount.path(packageId)}`;
            const url = ObjectConnection.url(mounted);
            if (current?.url !== url) {
                current?.close("the space moved");
                following.abort();
                const opened = ObjectConnection.open({ scope, url, authorize, environment });
                following = tasks.run((signal) => connection.follow(opened.connection, signal));
                current = opened;
            }

            return current;
        };
        const whenPlaced = (signal: AbortSignal) =>
            this.waitPlaced(spaceId, environment.clock, AbortSignal.any([signal, disposal.signal]));
        const ensure = async (): Promise<ObjectConnection> => {
            // reuse the open connection while neither placements nor endpoints committed and the endpoint still answers
            const now = environment.clock.now();
            const before = readVersions();
            if (
                current !== undefined &&
                before !== undefined &&
                currentVersions !== undefined &&
                before[0] === currentVersions[0] &&
                before[1] === currentVersions[1] &&
                (currentLapsesAt === null || now < currentLapsesAt)
            ) {
                return current;
            }
            const placed = await this.placement(spaceId);
            if (placed === undefined) {
                throw AccountError.of(
                    "SPACE_UNAVAILABLE",
                    "space is unavailable: no machine runs it yet",
                );
            }
            const answered = await this.#answering(placed.placement.machine, now);
            const opened = connect({ ...placed, url: answered.url });
            const after = readVersions();
            currentLapsesAt = answered.lapsesAt;
            currentVersions =
                before !== undefined &&
                after !== undefined &&
                before[0] === after[0] &&
                before[1] === after[1]
                    ? after
                    : undefined;

            return opened;
        };

        return {
            connection,
            stream: async function* (followed, signal) {
                // wait until the replicated directory places the space at a machine that answers
                const objects = connect(await whenPlaced(signal));
                currentVersions = undefined;
                yield* objects.stream(followed, signal);
            },
            // request only after the space is placed
            request: async (subscription) => {
                const objects = await ensure();
                await objects.request(subscription);
            },
            // push, apply, call and send at the space's machine
            push: async (home, push, signal) => (await ensure()).push(home, push, signal),
            apply: async (subscription, pages, signer) =>
                (await ensure()).apply(subscription, pages, signer),
            call: async (at, call, signer) => (await ensure()).call(at, call, signer),
            search: async (request, signal) => (await ensure()).search(request, signal),
            broadcast: async (at, object, event, signer) =>
                (await ensure()).broadcast(at, object, event, signer),
            // open the sockets to where the space is placed now anew
            reconnect: async () => {
                currentVersions = undefined;
                await (await ensure()).reconnect();
            },
            // describe the store where the space is placed now
            describe: async (target, signal) => (await ensure()).describe(target, signal),
            caller: async (target, signal) => (await ensure()).caller(target, signal),
            declarations: async (target, build, kind, signal) =>
                (await ensure()).declarations(target, build, kind, signal),
            types: async (target, request, signal) =>
                (await ensure()).types(target, request, signal),
            // close the publisher and its connection
            [Symbol.dispose]: () => {
                disposal.abort(new Error("the publisher closed"));
                tasks.close().catch(reportError);
                current?.close("the publisher closed");
            },
        };
    }

    /** Wait until the directory places a space at a machine that answers, and locate it. */
    async waitPlaced(
        this: Directory,
        spaceId: Identifier<"space">,
        clock: Pick<Clock, "now">,
        signal: AbortSignal,
    ): Promise<PlacementEndpoint> {
        // find the space at each commit of placements or endpoints until it is placed and its machine answers
        const watched = [placement.table[TABLE].sqlName, endpoint.table[TABLE].sqlName];
        let located: PlacementEndpoint | undefined;
        await this.snapshot.database.log.waitUntil(
            async (committed) => {
                if (watched.some((table) => committed.has(table))) {
                    located = await this.serving(spaceId, clock.now());
                }

                return located !== undefined;
            },
            signal,
            { tables: [placement.table, endpoint.table] },
        );

        return present(located, `the placement of ${spaceId}`);
    }

    /** Read the URL a machine answers at now. */
    async answering(machineId: Identifier<"machine">, now: number): Promise<string> {
        return (await this.#answering(machineId, now)).url;
    }

    /** Read the URL and lapse time of a machine's answering endpoint now. */
    async #answering(
        machineId: Identifier<"machine">,
        now: number,
    ): Promise<{ readonly url: string; readonly lapsesAt: number | null }> {
        const published = await this.snapshot
            .read(endpoint.table)
            .findFirst({ where: { parent: { id: machineId } } });
        if (published === undefined || !Endpoint.isAnswering(published, now)) {
            // write the identifier of a machine whose row did not arrive yet
            const named = await this.snapshot
                .read(machine.table)
                .findFirst({ where: { id: machineId } });
            throw AccountError.of(
                "MACHINE_UNAVAILABLE",
                `machine '${named?.name ?? machineId}' is unavailable: it is off or offline`,
            );
        }

        return { url: published.url, lapsesAt: published.lapsesAt };
    }

    /** Read a space's placement and whether its machine serves it yet, absent while unplaced. */
    async placement(
        spaceId: Identifier<"space">,
    ): Promise<Omit<PlacementEndpoint, "url"> | undefined> {
        const placed = await this.snapshot
            .read(placement.table)
            .findFirst({ where: { space: { id: spaceId } } });

        return placed === undefined
            ? undefined
            : {
                  placement: {
                      space: placed.space.id,
                      scope: placed.scope,
                      machine: placed.machine.id,
                      epoch: placed.epoch,
                  },
                  status: placed.status,
              };
    }
}
