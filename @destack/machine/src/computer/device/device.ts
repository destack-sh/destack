import { join } from "node:path";
import { and, eq, inArray, Table, type SelectRecord } from "@destack/db";
import { pathToFileURL } from "node:url";
import { principal, type PermissionReference } from "@destack/access";
import { SpaceAddress, UniverseOrigin } from "@destack/account/address";
import {
    Account,
    HOME_SPACE,
    PlacementEndpoint,
    Platform,
    type Region,
    type SpaceRole,
    HOME_INSTALLATION,
} from "@destack/account/object";
import {
    Issuer,
    MachineKey,
    Session,
    type SessionConsent,
    type SessionHost,
    type UserIdentity,
} from "@destack/account/client";
import { Failure } from "@destack/error";
import {
    CLIENT_KEYS,
    type LoginCredential,
    type NativeClient,
    type NativeClientOptions,
    Login,
    SESSIONS,
    currentLogin,
} from "@destack/account/native";
import * as native from "@destack/account/native";
import { connectBunSqlite, openBunSqlite } from "@destack/db/sqlite/host";
import type { SqliteDatabase } from "@destack/db/sqlite";
import type { EventStore } from "@destack/event/store";
import type { Keychain } from "@destack/identity";
import {
    type Address,
    type Location,
    call,
    device,
    type ObjectType,
    tablesOf,
    type Fetch,
    Package,
    PackageMount,
    type CallKey,
} from "@destack/object";
import objectPackage from "@destack/object/package";
import { distribution } from "@destack/update/object";
import type { ObjectStore, PackageServer, PackageSource } from "@destack/object/server";
import {
    ObjectRemote,
    Bookmark,
    ObjectCollection,
    type ObjectConnection,
    ObjectStoreDescription,
    discovery,
} from "@destack/object/client";
import { InstallationError } from "@destack/installation/error";
import { InstallationView } from "@destack/installation/object";
import { type ViewCategory, ViewDescription, ViewPath } from "@destack/package/manifest";
import { TOKEN_PARAMETER, VIEW_KIND, ViewAddress } from "@destack/view/declare";
import type { DeviceClient } from "@destack/object/device";
import { PackageVersion, PackageId } from "@destack/package";
import { Format, Identifier, nth, Ordinal, present, schema } from "@destack/schema";
import { Scope, Subject } from "@destack/sync";
import type { Setting, SettingResolution } from "@destack/setting";
import { deviceSetting, setting, SettingValue } from "@destack/setting/object";
import machinePackage from "../../package.ts";
import { MachineError } from "../../error/index.ts";
import { LoopbackCredential } from "./credential.ts";
import { computer, type SignInMethod, type SignInState } from "./object/index.ts";
import signInHandler from "./object/sign-in.handler.ts";
import { Loopback, MachineHome } from "../process/index.ts";
import { type Clock, type Environment, FileSystemError } from "@destack/environment";

/** The milliseconds in a second. */
const SECOND_MILLISECONDS = 1000;

/**
 * How long the machine may take in each state of a sign-in that waits for it, in milliseconds.
 *
 * Starting sends up to two requests that take seconds, and fails after 35 on a silent universe.
 * Answering sends the code in the same time, with four requests that take seconds together.
 * Enrolling waits a minute for the machine to serve and one for the home's place.
 * The other two minutes are for its requests, about ten that take seconds together.
 */
const SIGN_IN_MILLISECONDS: Partial<Record<SignInState["kind"], number>> = {
    starting: 60_000,
    answered: 60_000,
    enrolling: 240_000,
};

/** The origin of a request before the package it goes to, never resolving (RFC 2606). */
const UNRESOLVED_ORIGIN = "https://unresolved.invalid";
/** The object types a device stores locally. */
type DeviceObjects = {
    readonly login: typeof native.login;
    readonly deviceSetting: typeof deviceSetting;
    readonly discovery: typeof discovery;
};

/** The keychain service of machine keys, by machine. */
export const MACHINE_KEYS = "app.destack.machine";

/** The file of the device's local objects, in the machine's directory. */
const DATABASE_FILE = "device.db";

/** The file naming the device, beside its database. */
const IDENTITY_FILE = "device.json";

/** The permissions of the device's identity file: the person's alone. */
const IDENTITY_MODE = 0o600;

/** Whether this computer has a machine, and its record while it runs. */
export type MachineStatus =
    | { readonly kind: "absent" }
    | { readonly kind: "stopped" }
    | { readonly kind: "running"; readonly computer: SelectRecord<typeof computer.table> };

/** The format of a device's identity file. */
export const DEVICE_FORMAT = new Format("@destack/machine", "device", { current: 1, oldest: 1 });

/** A device's identity, as its identity file states it. */
export const DeviceIdentity = schema.object({
    /** The file's format. */
    format: DEVICE_FORMAT.field(),
    /** The device's identifier, the principal its local objects partition by. */
    id: schema.identifier("device"),
});
/** A device's identity. */
export type DeviceIdentity = schema.Infer<typeof DeviceIdentity>;

/** What a device runs with. */
export interface DeviceOptions {
    /** The directory with the machine's state and the device's database. */
    readonly home: string;
    /** The clock, network, files, platform and server the device runs on. */
    readonly environment: Environment<"files" | "host" | "server">;
    /** The origin of the universe people sign in at. */
    readonly universe: string;
    /** The migrated SQLite templates by migration stamp, reused across open memory replicas. */
    readonly templates?: Map<string, Promise<Uint8Array>>;
    /** This computer's record when already fetched or being fetched by the caller. */
    readonly computer?: Promise<Awaited<ReturnType<Loopback["computer"]>> | undefined>;
}

/** This computer's device: its identity, local objects, people's credentials and client verbs. */
export class ComputerDevice<
    Credential extends LoginCredential = LoginCredential,
> implements AsyncDisposable {
    /** The package the device's store serves its local objects as: the machine's. */
    static readonly AUDIENCE: PackageId = machinePackage.id;
    /** The directory with the machine's state and the device's database. */
    readonly home: string;
    /** The owner's loopback connection to this computer's running machine. */
    readonly loopback: Loopback;
    /** The positions this device's calls saw, which its later calls wait for: read your writes. */
    readonly bookmark = new Bookmark();
    /** The device, the partition of its local objects. */
    readonly subject: Subject;
    /** The device's database of local objects, shared by its processes. */
    readonly database: SqliteDatabase;
    /** The device's local objects, opened on first mutation or explicit access. */
    #local: Promise<DeviceClient<DeviceObjects>> | undefined;
    /** The issuer people sign in with. */
    readonly issuer: Issuer;
    /** The people's credentials: the keychain in the machine, the machine in its clients. */
    readonly credential: Credential;
    /** The fetch calling the issuer and the machines. */
    readonly #fetch: Fetch;
    /** The clock, network, files, platform and server the device runs on. */
    readonly environment: Environment<"files" | "host" | "server">;
    /** This computer's record on loopback, cached once per device opening. */
    #computer: Promise<Awaited<ReturnType<Loopback["computer"]>>> | undefined;
    /** The migrated SQLite templates by migration stamp, reused across open memory replicas. */
    readonly #templates: Map<string, Promise<Uint8Array>> | undefined;

    /** Take a device's database, and build the credential of its people. */
    private constructor(
        options: DeviceOptions,
        fields: Pick<ComputerDevice, "subject" | "database"> & {
            readonly local?: DeviceClient<DeviceObjects>;
        },
        credential: (device: ComputerDevice) => Credential,
    ) {
        // set the device's state and its issuer
        this.home = options.home;
        this.loopback = new Loopback(options.home, options.environment, this.bookmark);
        this.subject = fields.subject;
        this.database = fields.database;
        this.#local = fields.local === undefined ? undefined : Promise.resolve(fields.local);
        this.#fetch = (request) => options.environment.network.fetch(request);
        this.environment = options.environment;
        this.#templates = options.templates;
        if (options.computer !== undefined) {
            const seeded = options.computer.then(
                (recorded) => recorded ?? this.loopback.computer(),
            );
            seeded.catch(() => {
                if (this.#computer === seeded) {
                    this.#computer = undefined;
                }
            });
            this.#computer = seeded;
        }
        this.issuer = new Issuer(
            UniverseOrigin.issuer(options.universe),
            this.#fetch,
            options.environment,
            this.bookmark,
        );

        // build the people's credential
        this.credential = credential(this);
    }

    /** Open this release channel's device in an environment, as a client of its machine. */
    static current(
        environment: Environment<"files" | "process" | "host" | "server">,
        recorded?: Promise<Awaited<ReturnType<Loopback["computer"]>> | undefined>,
    ): Promise<ComputerDevice<LoopbackCredential>> {
        const home = MachineHome.current(environment);

        return ComputerDevice.open({
            home: home.directory,
            environment,
            universe: home.universe,
            ...(recorded === undefined ? {} : { computer: recorded }),
        });
    }

    /** Create the device and its local objects at the machine's first start, with the keychain. */
    static async create(
        options: DeviceOptions,
        objects: Readonly<Record<string, ObjectType>>,
        keychain: (service: string) => Keychain,
    ): Promise<ComputerDevice<NativeClient>> {
        // name the device once
        const identity = join(options.home, IDENTITY_FILE);
        const created: DeviceIdentity = {
            format: DEVICE_FORMAT.tag,
            id: Identifier.create("device", options.environment),
        };
        await options.environment.files
            .writeTextFile(identity, JSON.stringify(created), {
                createNew: true,
                mode: IDENTITY_MODE,
            })
            .catch((error: unknown) => {
                if (!FileSystemError.is(error, "FILE_EXISTS")) {
                    throw error;
                }
            });

        // open the local objects beside the device store's tables, then keep the open database
        const { environment } = options;
        const [{ ClientKey, NativeClient }, file] = await Promise.all([
            import("@destack/account/native"),
            ComputerDevice.#file(options.home, environment),
        ]);
        try {
            const tables = [
                ...ComputerDevice.#stored(),
                ...Object.values(objects).map((object) => object.table),
            ];
            const local = await ComputerDevice.#objects(
                file.subject,
                file.database,
                { login: native.login, deviceSetting, discovery },
                environment,
                tables,
            );

            // sign people in with the keychain's sessions and client keys
            return await ComputerDevice.#open(
                options,
                (opened) =>
                    new NativeClient({
                        issuer: opened.issuer,
                        sessions: keychain(SESSIONS),
                        keys: new ClientKey(keychain(CLIENT_KEYS), environment),
                        logins: local,
                        environment,
                        machine: () => opened.#machine(),
                        identity: () => opened.#identity(keychain(MACHINE_KEYS)),
                        client: ComputerDevice.#registration(environment),
                    }),
                { ...file, local },
            );
        } catch (error) {
            await file.database.close();
            throw error;
        }
    }

    /** Forget a device's sessions, client keys and machine keys, as uninstalls do. */
    static async forget(
        home: string,
        keychain: (service: string) => Keychain,
        machines: readonly string[],
        environment: Environment<"files" | "server">,
    ): Promise<void> {
        // forget nothing on a computer whose machine never created its device
        if (!(await environment.files.exists(join(home, DATABASE_FILE)))) {
            return;
        }

        // forget each login's session and its client's key
        const database = await ComputerDevice.#database(home, environment);
        try {
            const logins = await database
                .select({ registration: native.login.table.clientId })
                .from(native.login.table);
            for (const { registration } of logins) {
                await keychain(SESSIONS).remove(registration);
                await keychain(CLIENT_KEYS).remove(registration);
            }

            // forget the keys of each machine the computer's records name, in each machine keychain
            const recorded = await database
                .select({ id: computer.table.machineId })
                .from(computer.table);
            for (const { id } of recorded) {
                for (const service of machines) {
                    await keychain(service).remove(id);
                }
            }
        } finally {
            await database.close();
        }
    }

    /** Open the device its machine created, asking the machine for its people's credentials. */
    static open(options: DeviceOptions): Promise<ComputerDevice<LoopbackCredential>> {
        return ComputerDevice.#open(options, (opened) => new LoopbackCredential(opened.loopback));
    }

    /** Open the device its machine created: its shared database and credential. */
    static async #open<Credential extends LoginCredential>(
        options: DeviceOptions,
        credential: (device: ComputerDevice) => Credential,
        file?: {
            readonly subject: Subject;
            readonly database: SqliteDatabase;
            readonly local?: DeviceClient<DeviceObjects>;
        },
    ): Promise<ComputerDevice<Credential>> {
        // open the shared database unless already opened
        const { environment } = options;
        const opened = file ?? (await ComputerDevice.#file(options.home, environment));

        return new ComputerDevice(options, opened, credential);
    }

    /** Read the machine that recorded its process in the device's database. */
    async #machine(): Promise<Identifier<"machine">> {
        const [recorded] = await this.database
            .select({ id: computer.table.machineId })
            .from(computer.table)
            .where(eq(computer.table.scope, this.id));

        return schema.identifier("machine").parse(present(recorded, "the machine's record").id);
    }

    /** Read the key of this computer's enrolled machine, absent before the machine enrolled. */
    async #identity(keys: Keychain): Promise<MachineKey | undefined> {
        // read the machine's record
        const [recorded] = await this.database
            .select({ id: computer.table.machineId, enrollment: computer.table.enrollment })
            .from(computer.table)
            .where(eq(computer.table.scope, this.id));
        const { id, enrollment } = present(recorded, "the machine's record");
        if (enrollment?.status !== "enrolled") {
            return undefined;
        }

        return new MachineKey(schema.identifier("machine").parse(id), keys, this.environment);
    }

    /** Describe the client a sign-in here registers, with its system when Client Hints list it. */
    static #registration(environment: Environment<"host">): NativeClientOptions["client"] {
        const { host } = environment;
        const system = Platform.ofNode(host.os);

        return {
            name: host.hostname,
            ...(system === undefined ? {} : { platform: system }),
            architecture: host.architecture,
            version: import.meta.destack.package.version,
        };
    }

    /** Open the device's identity and shared database, refusing before its machine created them. */
    static async #file(
        home: string,
        environment: Environment<"files" | "server">,
    ): Promise<{ readonly subject: Subject; readonly database: SqliteDatabase }> {
        // read the device's identity
        const text = await environment.files
            .readTextFile(join(home, IDENTITY_FILE))
            .catch((error: unknown) => {
                if (!FileSystemError.is(error, "FILE_NOT_FOUND")) {
                    throw error;
                }
                throw MachineError.of(
                    "MACHINE_UNAVAILABLE",
                    "the Destack machine is unavailable: has not started on this computer",
                    { cause: error },
                );
            });

        // refuse an identity in another shape or format
        const identity = DeviceIdentity.safeParse(JSON.parse(text));
        if (!identity.success) {
            const detail = identity.error.issues.map((issue) => issue.message).join(", ");
            throw MachineError.of("DEVICE_INVALID", `device identity is invalid: ${detail}`);
        }
        const { id } = identity.data;

        return {
            subject: principal.device.reference(Scope.universe.id, id),
            database: await ComputerDevice.#database(home, environment),
        };
    }

    /** Open the device's shared database, talking to its other processes on its channel. */
    static async #database(
        home: string,
        environment: Environment<"files" | "server">,
    ): Promise<SqliteDatabase> {
        const file = new URL(DATABASE_FILE, pathToFileURL(`${home}/`)).href;

        return await openBunSqlite({ reference: file }, ComputerDevice.#stored(), environment);
    }

    /** List the tables of the device's store: the system's, the computer and its distribution. */
    static #stored(): readonly Table[] {
        return tablesOf({
            packages: [objectPackage, { objects: { computer, distribution }, tables: [] }],
            follows: [],
            tables: [
                ...call.tables,
                native.login.table,
                deviceSetting.table,
                discovery.table,
                signInHandler.object.table,
            ],
        }).tables;
    }

    /** Open a client of some local object types as a device over its database. */
    static async #objects<const Objects extends Readonly<Record<string, ObjectType>>>(
        subject: Subject,
        database: SqliteDatabase,
        objects: Objects,
        environment: Environment,
        tables: readonly Table[] = ComputerDevice.#stored(),
    ): Promise<DeviceClient<Objects>> {
        const { DeviceReplica } = await import("@destack/object/device");

        return await DeviceReplica.open({
            environment,
            database,
            objects,
            tables,
            scope: subject.id,
            caller: subject,
            device: subject,
            remote: ObjectRemote.local(() =>
                MachineError.of(
                    "METHOD_UNSUPPORTED",
                    "calling a server from local objects is not supported",
                ),
            ),
        });
    }

    /** Open the device's local objects replica on first mutation or explicit access. */
    local(): Promise<DeviceClient<DeviceObjects>> {
        this.#local ??= ComputerDevice.#objects(
            this.subject,
            this.database,
            { login: native.login, deviceSetting, discovery },
            this.environment,
        );

        return this.#local;
    }

    /** Read cached store descriptions by discovery key directly from the device database. */
    async discoveries(keys: readonly string[]): Promise<SelectRecord<typeof discovery.table>[]> {
        if (keys.length === 0) {
            return [];
        }
        const rows = await this.database
            .select()
            .from(discovery.table)
            .where(
                and(eq(discovery.table.scope, this.id), inArray(discovery.table.key, [...keys])),
            );

        return rows.map((row) => Table.record(discovery.table, row));
    }

    /** The device's identifier. */
    get id(): Identifier<"device"> {
        return schema.identifier("device").parse(this.subject.id);
    }

    /** The clock the device runs at. */
    get clock(): Clock {
        return this.environment.clock;
    }

    /** Open a client of some local object types as the device. */
    objects<const Objects extends Readonly<Record<string, ObjectType>>>(
        objects: Objects,
    ): Promise<DeviceClient<Objects>> {
        return ComputerDevice.#objects(this.subject, this.database, objects, this.environment);
    }

    /** Serve local types of other packages at the device's store, one per package. */
    async implementations(objects: readonly ObjectType[]): Promise<PackageServer[]> {
        const { defineServer } = await import("@destack/object/server");

        return [...Map.groupBy(objects, (type) => type.package.id).values()].map((types) => {
            const owner = nth(types, 0).package;
            const handle = Package.of(owner, { objects: types });

            return defineServer(handle, {});
        });
    }

    /** Open the device's own store over its servers, home of its partition. */
    async store(
        servers: readonly PackageSource[],
        callKey: CallKey,
        events: EventStore,
    ): Promise<ObjectStore> {
        // serve each package as the device's own, acting as the device
        const [{ ObjectStore }, { AccessContext, Authorization, Caller }] = await Promise.all([
            import("@destack/object/server"),
            import("@destack/access"),
        ]);
        const { clock } = this;
        const store = new ObjectStore({
            servers,
            chain: async () => undefined,
            principal: this.subject,
            partitions: [this.subject.id],
            callKey,
            events,
            environment: this.environment,
            origin: { package: PackageVersion.of(machinePackage) },
        });

        // receive the device's scope once, a root no other home knows
        const now = clock.now();
        await Authorization.run(
            store.authorizer,
            this.database,
            () => AccessContext.of(Caller.of(this.subject), now),
            this.environment,
            async (authorization) => {
                const [received] = await Scope.read(authorization.transaction.view(), [
                    this.subject.id,
                ]);
                if (received === undefined) {
                    await authorization.receive(this.subject, []);
                }
            },
        );

        return store;
    }

    /** Inspect existing local state without creating files or starting the machine. */
    static async inspect(
        home: string,
        environment: Environment<"files">,
        signal?: AbortSignal,
    ): Promise<MachineStatus> {
        // tell a computer without a machine from one whose machine is stopped
        if (!(await environment.files.exists(join(home, DATABASE_FILE)))) {
            return { kind: "absent" };
        }

        // read the running machine's record, refusing any failure but a stopped machine
        try {
            return {
                kind: "running",
                computer: await new Loopback(home, environment, new Bookmark()).computer(signal),
            };
        } catch (error) {
            if (MachineError.is(error, "MACHINE_UNAVAILABLE")) {
                return { kind: "stopped" };
            }
            throw error;
        }
    }

    /** Create a client of the machine's own package, as its owner. */
    machine() {
        return this.loopback.connect(machinePackage);
    }

    /** Sign a person in through the machine, showing each step it writes until it signs them in. */
    async signIn(
        method: SignInMethod,
        show: (state: SignInState, answer: (code: string) => Promise<void>) => Promise<void>,
        signal?: AbortSignal,
    ): Promise<Login["row"]> {
        // start the sign-in the machine carries out, removed once read
        await using stack = new AsyncDisposableStack();
        const local = await this.objects({ signIn: signInHandler.object });
        stack.defer(() => local.$close());
        const { id } = await local.signIn.start({ method }).predicted;
        stack.defer(async () => {
            await local.signIn.remove({ id }).predicted;
        });

        // show each step once as the machine writes it, until it signs the person in or fails
        const watching = new AbortController();
        stack.defer(() => watching.abort());
        const answer = async (code: string) => {
            await local.signIn.answer({ id, code }).predicted;
        };
        let shown: number | undefined;
        const { clock } = this.environment;
        let limited: SignInState["kind"] | undefined;
        let timer: number | undefined;
        stack.defer(() => clock.clearTimeout(timer));
        const until =
            signal === undefined ? watching.signal : AbortSignal.any([watching.signal, signal]);
        for await (const row of local.signIn.findFirst({ where: { id } }).watch(until)) {
            const { state, revision } = present(row, `sign-in ${id}`);

            // limit how long the machine works on each state
            if (state.kind !== limited) {
                clock.clearTimeout(timer);
                limited = state.kind;
                const milliseconds = SIGN_IN_MILLISECONDS[state.kind];
                timer =
                    milliseconds === undefined
                        ? undefined
                        : clock.setTimeout(
                              () => watching.abort(ComputerDevice.#unanswered(milliseconds)),
                              milliseconds,
                          );
            }

            // read the login the machine signed in
            if (state.kind === "signedIn") {
                const [found] = await this.database
                    .select()
                    .from(native.login.table)
                    .where(
                        and(
                            eq(native.login.table.scope, this.id),
                            eq(native.login.table.id, state.login),
                        ),
                    );

                return Table.record(native.login.table, present(found, `login ${state.login}`));
            }
            // refuse a failed sign-in
            else if (state.kind === "failed") {
                throw MachineError.of("SIGN_IN_DENIED", state.reason);
            }
            // show each step the machine writes once
            else if (revision !== shown) {
                shown = revision;
                await show(state, answer);
            }
        }

        // refuse a sign-in removed or stopped before it ended
        throw MachineError.of(
            "SIGN_IN_DENIED",
            `sign-in '${id}' is forbidden: ended before it signed anyone in`,
        );
    }

    /** Describe a sign-in the machine did not work on in time. */
    static #unanswered(milliseconds: number): Error {
        const seconds = milliseconds / SECOND_MILLISECONDS;

        return MachineError.of(
            "SIGN_IN_UNREACHABLE",
            `could not sign in: this computer's machine did not answer within ${seconds} seconds`,
        );
    }

    /** Sign a person out on this computer, whether or not their login ended elsewhere before. */
    async signOut(row: Login["row"]): Promise<void> {
        // revoke the client of a login that has not ended
        if (row.status === "authenticated") {
            await this.#revoke(await this.signedIn(row.id));
        }

        // forget the person here
        await this.forget(row);
    }

    /** Revoke the client of a login, which ends its sessions, unless it was revoked elsewhere. */
    async #revoke(login: Login): Promise<void> {
        const { default: accountPackage } = await import("@destack/account/package");
        const accounts = login.session.client(accountPackage);
        try {
            await accounts.client.revoke({
                scope: schema.identifier("user").parse(login.row.subject.id),
                id: schema.identifier("client").parse(login.row.client.id),
            });
        } catch (error) {
            // take a revoked client and its refused token as the end asked for
            const { reason } = Failure.of(error);
            if (reason !== "CREDENTIAL_BLOCKED" && reason !== "SESSION_UNAUTHENTICATED") {
                throw error;
            }
        }
    }

    /** Forget a person here: their login setting, discoveries, session and login. */
    async forget(row: Login["row"]): Promise<void> {
        // leave a login another sign-in took, forgetting only the client signed out
        const [current] = await this.database
            .select({ registration: native.login.table.clientId })
            .from(native.login.table)
            .where(eq(native.login.table.id, row.id));
        if (current !== undefined && current.registration !== row.client.id) {
            await this.credential.forget(row);

            return;
        }

        // reset the login setting where it picked the person
        const local = await this.local();
        const values = await local.deviceSetting.findMany({
            where: currentLogin.reference,
        });
        for (const picked of values.filter((each) => each.value === row.id)) {
            await local.deviceSetting.delete({ id: picked.id });
        }

        // forget the descriptions of the person's stores
        const discovered = await local.discovery.findMany({
            where: { key: row.subject.id },
        });
        for (const each of discovered) {
            await local.discovery.delete({ id: each.id });
        }

        // forget the telemetry of the person
        await local.$forget();

        // forget the session and the login
        await this.credential.forget(row);
    }

    /** List the regions a new person's account may store data in. */
    regions(): Promise<Pick<Region, "code" | "name">[]> {
        return this.issuer.regions();
    }

    /** Read the login of the person this computer acts as, absent once it ended. */
    async login(): Promise<Login["row"] | undefined> {
        const row = await this.person();

        return row?.status === "authenticated" ? row : undefined;
    }

    /** Read the login of the person this computer acts as, one that ended included. */
    async person(): Promise<Login["row"] | undefined> {
        // read signed-in logins and the login setting directly from the device database
        const [signedIn, values] = await Promise.all([
            this.database
                .select()
                .from(native.login.table)
                .where(eq(native.login.table.scope, this.id)),
            this.database
                .select()
                .from(deviceSetting.table)
                .where(
                    and(
                        eq(deviceSetting.table.scope, this.id),
                        eq(deviceSetting.table.packageId, currentLogin.reference.packageId),
                        eq(deviceSetting.table.name, currentLogin.reference.name),
                    ),
                ),
        ]);

        return this.choose(
            signedIn.map((row) => Table.record(native.login.table, row)),
            values.map((row) => Table.record(deviceSetting.table, row)),
        );
    }

    /** Pick the login this computer acts as by its setting, else one that has not ended. */
    choose(
        logins: readonly Login["row"][],
        values: readonly SelectRecord<typeof deviceSetting.table>[],
    ): Login["row"] | undefined {
        // resolve the login setting from this device's values
        const chosen = currentLogin.resolve({ scope: this.id }, [], [this.id], values).value;
        const active = logins.filter((item) => item.status === "authenticated");
        const [first, other] = active;

        // take the person the setting names
        if (chosen !== null) {
            const found = logins.find((item) => item.id === chosen);
            if (found === undefined) {
                throw MachineError.of(
                    "LOGIN_BLOCKED",
                    `cannot sign in as '${chosen}': the login setting picks them, but they are not signed in`,
                );
            }

            return found;
        }
        // refuse several people the setting chooses none of
        else if (other !== undefined) {
            throw MachineError.of(
                "PERSON_BLOCKED",
                "cannot pick a person: several people are signed in, so choose one with the login setting",
            );
        }
        // take the one person signed in, else a login that ended
        else {
            return first ?? logins[0];
        }
    }

    /** Resolve a setting on this computer, refusing a person's setting while nobody signs in. */
    async setting<Value extends schema.Schema>(
        declared: Setting<Value>,
    ): Promise<schema.Infer<Value>> {
        // refuse a person's setting without a person
        if (declared.definition.scope === "user" && (await this.login()) === undefined) {
            throw MachineError.of("SIGN_IN_UNAUTHENTICATED", "authentication required: signed out");
        }

        return (await this.resolve(declared)).value;
    }

    /** Resolve a setting with its sources, this device's values among them. */
    async resolve<Value extends schema.Schema>(
        declared: Setting<Value>,
        space?: Identifier<"space">,
    ): Promise<SettingResolution<schema.Infer<Value>>> {
        // read this device's values of the setting, which only the device stores
        const rows = await this.database
            .select()
            .from(deviceSetting.table)
            .where(
                and(
                    eq(deviceSetting.table.scope, this.id),
                    eq(deviceSetting.table.packageId, declared.reference.packageId),
                    eq(deviceSetting.table.name, declared.reference.name),
                ),
            );
        const own = rows.map((row) => Table.record(deviceSetting.table, row));
        const { scope } = declared.definition;
        const signedIn = await this.login();

        // resolve a device's setting here
        if (scope === "device") {
            return declared.resolve({ scope: this.id }, [], [this.id], own);
        }
        // resolve a person's setting here while nobody signs in
        else if (scope === "user" && signedIn === undefined) {
            return declared.resolve({ scope: null }, [], [], own);
        }
        // refuse a space setting without a person
        else if (signedIn === undefined) {
            throw MachineError.of("SIGN_IN_UNAUTHENTICATED", "authentication required: signed out");
        }

        // follow the chain's values as the person
        const session = await this.session(signedIn.id);
        const owner =
            scope === "user"
                ? session.credential.subject.id
                : present(space, "the space of a space setting");
        const location = scope === "user" ? { scope: owner } : { space: owner };
        await using stack = new AsyncDisposableStack();
        const settings = await this.open(session, location, { setting }, stack);

        // resolve once the follow has the values
        await settings.setting.findMany({});
        const selection = { scope: owner };

        return await SettingValue.resolve(settings.$database.snapshot(), declared, selection, own);
    }

    /** Set a setting on this computer, replacing the value set before. */
    async set<Value extends schema.Schema>(
        declared: Setting<Value>,
        value: schema.Infer<Value>,
    ): Promise<void> {
        // store a device setting's value in this device, over the one it stored
        const { scope } = declared.definition;
        if (scope === "device") {
            const local = await this.local();
            await local.deviceSetting.set(declared.deviceWrite(value));

            return;
        }
        // refuse any other scope but a person's
        else if (scope !== "user") {
            throw MachineError.of(
                "SETTING_SCOPE_INVALID",
                `setting '${declared.name}' is invalid: a '${scope}' setting, and a device can only set device and person settings`,
            );
        }

        // set the person's value in their scope at their account, over the one there
        const signedIn = await this.login();
        if (signedIn === undefined) {
            throw MachineError.of("SIGN_IN_UNAUTHENTICATED", "authentication required: signed out");
        }
        const [{ default: settingPackage }, session] = await Promise.all([
            import("@destack/setting/package"),
            this.session(signedIn.id),
        ]);
        const values = ObjectCollection.http(
            settingPackage,
            session.endpoint(settingPackage.id),
            this.environment,
        );
        await values.setting.set({
            ...declared.write(value, {}),
            scope: signedIn.subject.id,
        });
    }

    /** Follow some of the computer's own objects, such as its checkouts, as their owner. */
    async follow<const Objects extends Readonly<Record<string, ObjectType>>>(
        objects: Objects,
        stack: AsyncDisposableStack,
    ): Promise<DeviceClient<Objects>> {
        // require one package's objects in their scope's partition
        const { machine: machineId } = await this.loopback.read();
        const [first] = Object.values(objects);
        if (first === undefined) {
            throw MachineError.of("OBJECTS_REQUIRED", "object to follow is required");
        }
        const isLocal = first.scopes.some((type) => type.name === device.name);

        // store the objects in memory, closed after the client
        const { DeviceReplica } = await import("@destack/object/device");
        const database = await connectBunSqlite(":memory:", DeviceReplica.tables(objects), {
            environment: this.environment,
            ...(this.#templates === undefined ? {} : { images: this.#templates }),
        });
        stack.defer(() => database.close());

        // follow them as their owner until the stack closes: the device's own as the device, else as the machine in its partition
        const scope = isLocal ? this.id : machineId;

        // connect to their store, closed after the client
        const path = PackageMount.path(first.package.id);
        const remote = isLocal
            ? this.loopback.connection(path, this.id)
            : this.loopback.connection(path, machineId, machineId);
        stack.defer(() => remote.close("the device stopped following"));

        return DeviceReplica.start(
            {
                environment: this.environment,
                database,
                objects,
                scope,
                caller: isLocal
                    ? principal.device.reference(Scope.universe.id, this.id)
                    : principal.machine.reference(Scope.universe.id, machineId),
                remote,
            },
            stack,
        );
    }

    /** Read a signed-in person's login, acting through the session in the keychain. */
    async signedIn(loginId: Identifier<"login">): Promise<Login> {
        return new Login(
            await this.row(loginId),
            this.credential,
            this.#fetch,
            this.environment,
            this.bookmark,
        );
    }

    /** Open a scope's objects as a person into memory here, until the stack closes. */
    async open<const Objects extends Readonly<Record<string, ObjectType>>>(
        session: Session<UserIdentity>,
        location: DeviceLocation,
        objects: Objects,
        stack: AsyncDisposableStack,
        consent: SessionConsent = {},
    ): Promise<DeviceClient<Objects>> {
        // connect to the package serving the objects
        const [first] = Object.values(objects);
        if (first === undefined) {
            throw MachineError.of("OBJECTS_REQUIRED", "object to open is required");
        }
        const isSpace = "space" in location && location.installation === undefined;
        const serving = isSpace
            ? (await import("@destack/installation/package")).default
            : first.package;
        const scope =
            "space" in location
                ? (await this.locate(location.space)).placement.space
                : location.scope;
        const remote = session.connection(serving, scope, async () => this.host(location), consent);
        stack.defer(() => remote.close("the objects closed"));

        // follow them as the person
        return this.replica(objects, remote, session.credential.subject, stack);
    }

    /** Replicate the objects of a caller's connection until the stack closes, leaving it open. */
    async replica<const Objects extends Readonly<Record<string, ObjectType>>>(
        objects: Objects,
        remote: ObjectConnection,
        caller: Subject,
        stack: AsyncDisposableStack,
    ): Promise<DeviceClient<Objects>> {
        // store the objects in memory
        const { DeviceReplica } = await import("@destack/object/device");
        const database = await connectBunSqlite(":memory:", DeviceReplica.tables(objects), {
            environment: this.environment,
            ...(this.#templates === undefined ? {} : { images: this.#templates }),
        });
        stack.defer(() => database.close());

        // follow the connection's scope
        const scope = present(remote.scope, "the scope of the replicated connection");

        return DeviceReplica.start(
            { environment: this.environment, database, objects, scope, caller, remote },
            stack,
        );
    }

    /** Address a view's or an object's page at its space's origin, for who is signed in there. */
    async page(session: Session<UserIdentity>, address: Address): Promise<string> {
        const { url } = await this.#page(session, address);

        return url.href;
    }

    /** Resolve an address to its page's URL, its view and where its space lives. */
    async #page(session: Session<UserIdentity>, address: Address) {
        // resolve the address to its location and page
        const location = await session.resolve(address, undefined, (space) => this.locate(space));
        const place = await this.locate(ComputerDevice.#scope(location));
        const view = await this.#view(session, location, place);
        const universe = await session.credential.issuer.universe();
        const origin = universe.space(SpaceAddress.origin(view.space), place.url);

        // write the page's path at its space's origin
        const url = new URL(`${origin}${ViewAddress.path(view)}`);

        return { url, view, place };
    }

    /** Resolve an address to its page's URL at its space's origin, signed in once granted. */
    async url(
        session: Session<UserIdentity>,
        address: Address,
        consent: SessionConsent = {},
    ): Promise<{ readonly url: string; readonly space: Identifier<"space"> }> {
        // address the page
        const { url, view, place } = await this.#page(session, address);

        // sign the shell in to Home with a launch token
        const home = { space: view.space, installation: HOME_INSTALLATION, path: "/" };
        const signed = await this.#token(session, home, place, [], consent);
        url.searchParams.set(TOKEN_PARAMETER, signed.token);

        return { url: url.href, space: place.placement.space };
    }

    /** Launch a location's view as a person, asking them for a missing grant. */
    async launch(
        session: Session<UserIdentity>,
        location: Location,
        further: readonly PermissionReference[] = [],
        consent: SessionConsent = {},
    ): Promise<{
        readonly url: string;
        readonly target: Identifier<"installation">;
        readonly space: Identifier<"space">;
    }> {
        // find the location's view
        const place = await this.locate(ComputerDevice.#scope(location));
        const view = await this.#view(session, location, place);

        // exchange the person's token for its installation
        const { token, target } = await this.#token(session, view, place, further, consent);
        const origin = await ComputerDevice.#origin(session, view, place);
        const url = new URL(view.path, origin);
        url.searchParams.set(TOKEN_PARAMETER, token);

        return { url: url.href, target, space: place.placement.space };
    }

    /** Exchange the person's token for a view's installation, asking them for its grant. */
    async #token(
        session: Session<UserIdentity>,
        view: ViewAddress,
        place: PlacementEndpoint,
        further: readonly PermissionReference[],
        consent: SessionConsent,
    ): Promise<{ readonly token: string; readonly target: Identifier<"installation"> }> {
        // open the view's installation in its space
        const spaceId = place.placement.space;
        const { default: installationPackage } = await import("@destack/installation/package");
        const stack = session.client(installationPackage, PlacementEndpoint.host(place));
        const found = await InstallationView.find(stack, spaceId, view);
        const requested = await InstallationView.open(stack, spaceId, found, view, further);

        // exchange the person's token for the installation's package, asking the person for a missing grant once
        const audience = PackageId.parse(found.packageId);
        const binding = { partition: spaceId, requested };
        const token = await session.credential
            .token(audience, binding)
            .catch(async (error: unknown) => {
                // rethrow a refusal the person declines, else exchange again
                const resolved = await session.answer(Failure.of(error), consent, "universe");
                if (resolved === undefined) {
                    throw error;
                }

                return await resolved.session.credential.token(audience, binding);
            });

        return { token, target: found.id };
    }

    /** Find a space's first view of a category. */
    async view(
        session: Session<UserIdentity>,
        address: SpaceAddress,
        category: ViewCategory,
        path = "/",
    ): Promise<Address> {
        // list the space's views
        const place = await this.locate(address);
        const connection = session.connection(objectPackage, place.placement.space, async () =>
            PlacementEndpoint.host(place),
        );
        const views = await ComputerDevice.#views(connection, place.placement.space).finally(() =>
            connection.close("the views arrived"),
        );

        // take the first of the category
        const [found] = views
            .filter(({ description }) => description.categories.includes(category))
            .toSorted(
                (left, right) =>
                    Ordinal.compare(left.installation, right.installation) ||
                    Ordinal.compare(left.name, right.name),
            );
        if (found === undefined) {
            throw InstallationError.of(
                "VIEW_NOT_FOUND",
                `'${category}' view of '${address}' not found`,
            );
        }

        // write its page
        const root = ViewDescription.root(found.name, found.description);

        return ViewAddress.of({
            space: address,
            installation: found.installation,
            path: ViewPath.parse(ViewPath.join(root, path)),
        });
    }

    /** Find the page a location opens. */
    async #view(
        session: Session<UserIdentity>,
        location: Location,
        place: PlacementEndpoint,
    ): Promise<ViewAddress> {
        // ask the space for the page
        const spaceId = place.placement.space;
        const connection = session.connection(objectPackage, spaceId, async () =>
            PlacementEndpoint.host(place),
        );
        const page = await connection.store
            .page({ scope: spaceId, location })
            .finally(() => connection.close("the page arrived"));

        // address the page
        const query = new URLSearchParams(location.state).toString();
        const address = await session.spaceAddress(spaceId, (space) => this.locate(space));

        return {
            space: address,
            installation: page.installation,
            path: ViewPath.parse(query === "" ? page.path : `${page.path}?${query}`),
        };
    }

    /** Write a view's origin. */
    static async #origin(
        session: Session<UserIdentity>,
        view: ViewAddress,
        place: PlacementEndpoint,
    ): Promise<string> {
        const universe = await session.credential.issuer.universe();

        return universe.installation(
            { ...SpaceAddress.origin(view.space), name: view.installation },
            place.url,
        );
    }

    /** List the installations' views. */
    static async #views(connection: ObjectConnection, scope: string) {
        // read each installation's views
        const description = await ObjectStoreDescription.read(connection, scope);
        const installed = description.packages.flatMap((served) =>
            served.installation === null ? [] : [{ served, name: served.installation.name }],
        );
        const listed = await Promise.all(
            installed.map(async ({ served, name }) =>
                (await description.declarations(served, VIEW_KIND)).map((declared) => ({
                    installation: name,
                    ...declared,
                })),
            ),
        );

        return listed.flat();
    }

    /** Read the space a location opens in. */
    static #scope(location: Location): Identifier<"space"> {
        const { object } = location;

        return schema
            .identifier("space")
            .parse(principal.space.is(object) ? object.id : object.scope);
    }

    /** Read the host of a location: the universe for a scope, else its space or installation. */
    async host(location: DeviceLocation): Promise<SessionHost> {
        return "space" in location
            ? PlacementEndpoint.host(await this.locate(location.space), location.installation)
            : "universe";
    }

    /** Forward a request as a person to a universe, space or installation package. */
    async forward(
        session: Session<UserIdentity>,
        request: Request,
        target: readonly string[],
    ): Promise<Response> {
        // read the target's kind and the request below it
        const [kind, ...rest] = target;
        const search = new URL(request.url).search;
        const below = (path: readonly string[]) =>
            new Request(
                `${UNRESOLVED_ORIGIN}${path.map((each) => `/${each}`).join("")}${search}`,
                request,
            );

        // send to a package at the person's universe
        if (kind === "universe") {
            return session.send(below(rest.slice(1)), PackageId.parse(rest[0]), "universe");
        }
        // send to a package in a space, at the machine serving it
        else if (kind === "space") {
            const place = await this.host({ space: ComputerDevice.#space(rest[0]) });

            return session.send(below(rest.slice(2)), PackageId.parse(rest[1]), place);
        }
        // send to an installation's package, with the token bound to its space
        else if (kind === "installation") {
            const place = await this.host({
                space: ComputerDevice.#space(rest[0]),
                installation: schema.string().parse(rest[1]),
            });

            return session.send(below(rest.slice(3)), PackageId.parse(rest[2]), place);
        }
        // refuse any other target
        else {
            throw MachineError.of(
                "TARGET_INVALID",
                `target '${String(kind)}' is invalid: use universe/<package>, space/<space>/<package> or installation/<space>/<installation>/<package>`,
            );
        }
    }

    /** Find the space a person types: an identifier, address, alias, home or a name of theirs. */
    async find(
        session: Session<UserIdentity>,
        name: string,
        aliases: Readonly<Record<string, SpaceAddress>>,
    ): Promise<Identifier<"space">> {
        // take an identifier as given, and place an address, an alias or a space of the person's
        const id = schema.identifier("space").safeParse(name);
        const address = SpaceAddress.safeParse(name);
        const alias = aliases[name];
        if (id.success) {
            return id.data;
        } else if (address.success) {
            return (await this.locate(address.data)).placement.space;
        } else if (alias !== undefined) {
            return (await this.locate(alias)).placement.space;
        } else if (name === HOME_SPACE) {
            return Account.home((await session.personal(session.credential.userId)).id);
        }

        // find the person's one space of that name among every account's
        const matching = (await session.spaces()).filter(
            (each) => SpaceAddress.origin(each).space === name,
        );
        if (matching.length === 1) {
            return (await this.locate(nth(matching, 0))).placement.space;
        } else if (matching.length === 0) {
            throw MachineError.of("SPACE_NOT_FOUND", `space '${name}' of yours not found`);
        } else {
            throw MachineError.of(
                "SPACE_INVALID",
                `space '${name}' is invalid: matches several of your spaces, so use one of '${matching.join(", ")}'`,
            );
        }
    }

    /** Read a target's space: its identifier, else its address. */
    static #space(segment: string | undefined): Identifier<"space"> | SpaceAddress {
        const id = schema.identifier("space").safeParse(segment);

        return id.success ? id.data : SpaceAddress.parse(segment);
    }

    /** Call as a signed-in person from this device, proving its client to its own machine. */
    async session(
        loginId: Identifier<"login">,
        send: Fetch = (request) => this.environment.network.fetch(request),
    ): Promise<Session<UserIdentity>> {
        // prove the client to this computer's machine, which verifies it without the universe
        const login = await this.signedIn(loginId);
        const { origin } = new URL(await this.origin());
        const { session } = login;
        const credential = session.credential.on(origin, () => login.prove());

        // call as the login's principal through the device
        return new Session(credential, {
            universe: session.universe,
            send,
            bookmark: session.bookmark,
            environment: session.environment,
        });
    }

    /** Read this computer's record from loopback once per device opening, evicting on failure. */
    computer(): Promise<Awaited<ReturnType<Loopback["computer"]>>> {
        // cache the loopback read once per opening and evict on failure
        if (this.#computer === undefined) {
            const reading = this.loopback.computer().catch((error: unknown) => {
                if (this.#computer === reading) {
                    this.#computer = undefined;
                }
                throw error;
            });
            this.#computer = reading;
        }

        return this.#computer;
    }

    /** Read the account this computer's machine is enrolled in, refusing an unenrolled one. */
    async account(): Promise<Identifier<"account">> {
        const { enrollment } = await this.computer();
        if (enrollment?.status !== "enrolled" || enrollment.kind !== "self") {
            throw MachineError.of(
                "ENROLLMENT_BLOCKED",
                "cannot use this machine: not enrolled as a self-hosted machine, so sign in to enroll it",
            );
        }

        return enrollment.accountId;
    }

    /** Find where a space lives by its identifier or address, as this computer's machine has it. */
    async locate(
        space: Identifier<"space"> | SpaceAddress,
    ): Promise<PlacementEndpoint & { readonly address: SpaceAddress }> {
        // place the space through the machine's replica of the directory
        const recorded = await this.computer();
        const located = await this.machine().computer.locate({
            deviceId: recorded.scope,
            id: recorded.id,
            space,
        });

        // call a space of this computer's own machine on loopback
        return located.placement.machine === recorded.machine.id
            ? { ...located, url: await this.origin() }
            : located;
    }

    /** Read a signed-in person's space of a role on this computer's machine. */
    async space(login: Identifier<"login">, role: SpaceRole): Promise<Identifier<"space">> {
        const recorded = await this.computer();

        return await this.machine().computer.space({
            deviceId: recorded.scope,
            id: recorded.id,
            login,
            role,
        });
    }

    /** The origin this computer's machine answers at on loopback. */
    async origin(): Promise<string> {
        const { port } = await this.loopback.read();

        return `http://127.0.0.1:${port}`;
    }

    /** Close the device's clients and its database. */
    async [Symbol.asyncDispose](): Promise<void> {
        // close any opened local replica, then its database
        if (this.#local !== undefined) {
            await (await this.#local).$close();
        }
        await this.database[Symbol.asyncDispose]();
    }

    /** Read a login's row, one that ended included, refusing one signed out. */
    async row(loginId: Identifier<"login">): Promise<Login["row"]> {
        const [signedIn] = await this.database
            .select()
            .from(native.login.table)
            .where(and(eq(native.login.table.scope, this.id), eq(native.login.table.id, loginId)));
        if (signedIn === undefined) {
            throw MachineError.of(
                "SIGN_IN_UNAUTHENTICATED",
                "authentication required: the person is not signed in",
            );
        }

        return Table.record(native.login.table, signedIn);
    }

    /** Enroll the machine in the person's account unless enrolled, then provision their spaces. */
    async enroll(signedIn: Login["row"]): Promise<void> {
        // enroll a machine that is not enrolled, as the person
        const recorded = await this.loopback.computer();
        const session = await this.session(signedIn.id);
        const personal = await session.personal(session.credential.userId);
        if (recorded.enrollment?.status !== "enrolled") {
            await this.machine().computer.enroll({
                deviceId: recorded.scope,
                id: recorded.id,
                login: signedIn.id,
                accountId: personal.id,
            });
            this.#computer = undefined;
        }

        // leave a managed machine, which hosts no person's own spaces
        if (recorded.enrollment?.kind === "managed") {
            return;
        }

        // provision the person's spaces on it, keeping those they have
        await this.machine().computer.provision({
            deviceId: recorded.scope,
            id: recorded.id,
            login: signedIn.id,
        });
    }
}

/** What a device's calls reach: a scope of the universe, or a space, or an installation of one. */
export type DeviceLocation =
    | { readonly scope: string }
    | { readonly space: Identifier<"space"> | SpaceAddress; readonly installation?: string };
