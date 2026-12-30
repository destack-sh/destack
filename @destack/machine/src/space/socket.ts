import { and, eq, Table } from "@destack/db";
import type { DatabaseConnection, Tracker } from "@destack/db/database";
import { principal } from "@destack/access";
import type { ObjectType } from "@destack/object";
import { EphemeralStorage } from "@destack/object/server";
import { type Identifier, present } from "@destack/schema";
import { type ObjectReference, Subject } from "@destack/sync";
import { installation, socket, type SocketKind } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import type { Environment } from "@destack/environment";

/** What a socket's opener knows of the socket. */
export interface SocketOptions {
    /** What the link connects. */
    readonly kind: SocketKind;
    /** The principal connected. */
    readonly principal: Subject;
    /** The account client the socket's credential is bound to, absent for an unbound credential. */
    readonly client?: ObjectReference;
    /** The session the socket authenticated with, as access decisions key it. */
    readonly session?: string;
    /** The installation connected. */
    readonly installation?: Identifier<"installation">;
}

/** An open socket its opener renews with beats and releases on close. */
export interface SocketLease {
    /** The socket. */
    readonly id: Identifier<"socket">;
    /** Renew the lease with a heartbeat now. */
    readonly beat: () => Promise<void>;
    /** Release the lease, removing the socket. */
    readonly close: () => Promise<void>;
}

/** The live sockets of a machine's spaces in a replicated memory database. */
export class SocketRegistry implements AsyncDisposable {
    /** The memory store the stack package serves the sockets from. */
    readonly storage: EphemeralStorage;
    /** The environment the sockets run in. */
    readonly #environment: Environment;
    /** The host machine scope of this registry. */
    readonly #scope: string;
    /** The open sockets of others by space. */
    readonly #open = new Map<Identifier<"space">, number>();

    /** Write sockets into a memory store. */
    private constructor(scope: string, storage: EphemeralStorage, environment: Environment) {
        this.#scope = scope;
        this.storage = storage;
        this.#environment = environment;
    }

    /** Store the sockets and the spaces' other ephemeral objects in a migrated memory database. */
    static async open(options: {
        /** The scope of the memory's rows: its host's identity. */
        readonly scope: string;
        /** The ephemeral object types the spaces serve with the sockets, such as presence. */
        readonly objects: readonly ObjectType[];
        /** The tracker of the machine's live instances. */
        readonly tracker: Tracker;
        /** Open a memory database with tables. */
        readonly memory: (
            tables: readonly Table[],
        ) => Promise<DatabaseConnection & { readonly close: () => Promise<void> }>;
        /** The environment the sockets run in. */
        readonly environment: Environment;
    }): Promise<SocketRegistry> {
        const storage = await EphemeralStorage.open(
            options.scope,
            [...Object.values(installationPackage.objects), ...options.objects],
            options.tracker,
            (tables) => options.memory(tables),
        );

        return new SocketRegistry(
            options.scope,
            present(storage, "the stack package's ephemeral storage"),
            options.environment,
        );
    }

    /** Open a socket to a space, live while its opener tracks it and gone once closed. */
    async connect(spaceId: Identifier<"space">, options: SocketOptions): Promise<SocketLease> {
        // write the socket's row as its writer while the opener tracks it
        const id = socket.generateId(this.#environment);
        const release = this.storage.track(id);
        const now = this.#environment.clock.now();
        try {
            await this.storage.write(id, async (transaction) => {
                const record = {
                    id,
                    scope: spaceId,
                    writerId: id,
                    kind: options.kind,
                    principal: options.principal,
                    client: options.client ?? null,
                    session: options.session ?? null,
                    installation:
                        options.installation === undefined
                            ? null
                            : installation.reference(spaceId, options.installation),
                    lastActiveAt: now,
                    createdAt: now,
                    createdBy: null,
                    updatedAt: now,
                    updatedBy: null,
                };
                const after = Table.complete(socket.table, record);
                await transaction.write({ table: socket.table, before: null, after });
            });
        } catch (error) {
            release();
            throw error;
        }

        // track open sockets of others, ignoring this host machine and this space's own workloads
        const isOwn =
            (options.kind === "machine" && options.principal.id === this.#scope) ||
            (options.kind === "workload" && options.principal.scope === spaceId);
        if (!isOwn) {
            this.#open.set(spaceId, (this.#open.get(spaceId) ?? 0) + 1);
        }
        let isClosed = false;

        return {
            id,
            beat: async () => {
                const beaten = this.#environment.clock.now();
                await this.storage.write(id, async (transaction) => {
                    const before = await transaction
                        .view()
                        .read(socket.table)
                        .findFirst({ where: { id } });
                    if (before !== undefined) {
                        const after = { ...before, lastActiveAt: beaten, updatedAt: beaten };
                        await transaction.write({ table: socket.table, before, after });
                    }
                });
            },
            close: async () => {
                // remove the row once and stop tracking its owner
                if (isClosed) {
                    return;
                }
                isClosed = true;
                try {
                    await this.storage.write(id, async (transaction) => {
                        const before = await transaction
                            .view()
                            .read(socket.table)
                            .findFirst({ where: { id } });
                        if (before !== undefined) {
                            await transaction.write({ table: socket.table, before, after: null });
                        }
                    });
                } finally {
                    if (!isOwn) {
                        const remaining = (this.#open.get(spaceId) ?? 1) - 1;
                        if (remaining <= 0) {
                            this.#open.delete(spaceId);
                        } else {
                            this.#open.set(spaceId, remaining);
                        }
                    }
                    release();
                }
            },
        };
    }

    /** Open a principal's socket to a space for one of its streams. */
    async link(spaceId: Identifier<"space">, subject: Subject): Promise<SocketLease> {
        return await this.connect(spaceId, {
            kind: SocketRegistry.#kindOf(subject),
            principal: subject,
        });
    }

    /** Read the kind of link a principal opens. */
    static #kindOf(subject: Subject): SocketKind {
        // link a machine as itself
        if (principal.machine.is(subject)) {
            return "machine";
        }
        // link an installation as a workload
        else if (principal.installation.is(subject)) {
            return "workload";
        }
        // link anyone else as a browser tab
        else {
            return "tab";
        }
    }

    /** Report whether a principal has a socket open on any instance. */
    async isConnected(subject: Subject): Promise<boolean> {
        const [open] = await this.storage.database
            .select({ id: socket.table.id })
            .from(socket.table)
            .where(
                and(
                    eq(socket.table.principalType, subject.type),
                    eq(socket.table.principalId, subject.id),
                ),
            )
            .limit(1);

        return open !== undefined;
    }

    /** Report whether a space has any open socket leases on this host. */
    hasOpen(spaceId: Identifier<"space">): boolean {
        return (this.#open.get(spaceId) ?? 0) > 0;
    }

    /** Stop replicating and close the memory database. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.storage[Symbol.asyncDispose]();
    }
}
