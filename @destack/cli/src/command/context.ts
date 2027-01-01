import type { Confirmation } from "../terminal/prompt.ts";
import type { Resolver } from "@destack/package/resolver";
import type { Toolchain } from "@destack/package/toolchain";
import type { SpaceAddress } from "@destack/account/address";
import type { WorkspaceRegistry } from "@destack/build";
import type { Address, ClaimLookup, Location, ObjectType, Package } from "@destack/object";
import { join, resolve } from "node:path";
import type { Project } from "@destack/check/project";
import type { Login } from "@destack/account/native";
import type { Environment } from "@destack/environment";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { DeviceClient } from "@destack/object/device";
import type registryPackage from "@destack/registry/package";
import type { Setting } from "@destack/setting";
import type { AccountReference, PlacementEndpoint } from "@destack/account/object";
import type { ComputerDevice, DeviceLocation } from "@destack/machine/device";
import type { Session, SessionConsent, UserIdentity } from "@destack/account/client";
import type { AssuranceDenial, PermissionReference } from "@destack/access";
import { canonicalize, type Identifier, schema, Version } from "@destack/schema";

import type { Discovery } from "../catalog/discovery.ts";
import { CommandCache, type CommandPlace } from "./cache.ts";
import { Terminal, TERMINAL_SOURCE } from "../terminal/index.ts";
import type { ConsentDecision, ConsentRequest } from "@destack/account/authentication";
import type { ObjectReference, Subject } from "@destack/sync";
import { CliError } from "../error/index.ts";

/** The origin of a client before the machine it calls, never resolving (RFC 2606). */
export const UNRESOLVED_ORIGIN = "https://unresolved.invalid";
/** The prefix of a person's handle. */
const HANDLE_PREFIX = "@";
/** How long Bun may take: 5 minutes, a cold cache of a few hundred packages. */
export const INSTALL_MILLISECONDS = 5 * 60_000;

/** The environment capabilities a command line runs with. */
export type CommandEnvironment = Environment<"files" | "process" | "host" | "opener" | "server">;

/** A change of an object, which undo takes back by its request. */
interface Change {
    /** The object. */
    readonly object: ObjectReference;
    /** The request that changed it. */
    readonly request: string;
}

/** What a command line acts in: its environment, this computer's device, the person and a space. */
export class CommandContext implements AsyncDisposable {
    /** The space --space names: an address, identifier, alias, home, region or bare name. */
    readonly spaceOption: string | undefined;
    /** Read the device's home directory. */
    readonly home: () => Promise<string>;
    /** The command line's clock, network, files, processes and platform. */
    readonly environment: CommandEnvironment;
    /** The terminal the command line writes its output and diagnostics to. */
    readonly terminal: Terminal;
    /** Open this computer's device, created by its machine at its first start. */
    readonly #open: () => Promise<ComputerDevice>;
    /** This computer's device, opened on first use. */
    #device: Promise<ComputerDevice> | undefined;
    /** The login the terminal acts as, read once. */
    #login: Promise<Login["row"] | undefined> | undefined;
    /** The session of the person signed in, opened once. */
    #session: Promise<Session<UserIdentity>> | undefined;
    /** The space the command line acts in, read once. */
    #space: Promise<Identifier<"space"> | undefined> | undefined;
    /** The toolchain the command line builds with, found once. */
    #toolchain: Promise<Toolchain> | undefined;
    /** The discovery, listed or described. */
    #discovery: Promise<Discovery> | undefined;
    /** The discovery described in this command. */
    #described: Promise<Discovery> | undefined;
    /** The connections, descriptions and places, the command's own or those its machine keeps. */
    readonly cache: CommandCache;
    /** What closes once the command line ran, such as its connections. */
    readonly #closing = new AsyncDisposableStack();

    /** Act in an environment through the device an opener opens, in the space of --space. */
    constructor(
        open: () => Promise<ComputerDevice>,
        home: () => Promise<string>,
        space: string | undefined,
        environment: CommandEnvironment,
        cache?: CommandCache,
    ) {
        // set the opener, the device's home, the space, the environment and its terminal
        this.#open = open;
        this.home = home;
        this.spaceOption = space;
        this.environment = environment;
        this.terminal = new Terminal(environment.process, environment);
        this.cache = cache ?? new CommandCache();

        // close a cache of the command's own with it
        if (cache === undefined) {
            this.defer(() => this.cache.close("the command finished"));
        }
    }

    /** Close something after the command line ran. */
    defer(close: () => void | Promise<void>): void {
        this.#closing.defer(close);
    }

    /** Close what the command line opened. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#closing.disposeAsync();
    }

    /** Import a module as one operation of real work, ordered by the environment's scheduler. */
    module<Module>(load: () => Promise<Module>): Promise<Module> {
        return this.environment.scheduler.run(load);
    }

    /** Open this computer's device once. */
    device(): Promise<ComputerDevice> {
        this.#device ??= this.#open();

        return this.#device;
    }

    /** Read the person signed in on this machine (`@me`), absent before anyone signs in. */
    async me(): Promise<string | undefined> {
        return (await this.login())?.subject.id;
    }

    /** Read the login the terminal acts as, once, absent before anyone signs in. */
    login(): Promise<Login["row"] | undefined> {
        this.#login ??= this.device().then((device) => device.login());

        return this.#login;
    }

    /** List the settings Destack's packages and the space's installations declare. */
    async settings(): Promise<Setting[]> {
        // take the native and desktop settings Destack declares, then the space's installations'
        const { NATIVE_SETTINGS } = await this.module(() => import("@destack/account/native"));
        const { DESKTOP_SETTINGS } = await this.module(() => import("@destack/desktop/setting"));
        const declared = await (await this.discover()).settings();

        return [...NATIVE_SETTINGS, ...DESKTOP_SETTINGS, ...declared];
    }

    /** Call as the person the terminal acts as, refusing a computer nobody signed in on. */
    session(): Promise<Session<UserIdentity>> {
        this.#session ??= (async () => (await this.device()).session(await this.#loginId()))();

        return this.#session;
    }

    /** Read the login the terminal acts through, refusing a computer nobody signed in on. */
    async signedIn(): Promise<Login> {
        return (await this.device()).signedIn(await this.#loginId());
    }

    /** Read the login the terminal acts as by its identifier, refusing none signed in. */
    async #loginId(): Promise<Identifier<"login">> {
        // require a person signed in on this computer
        const signedIn = await this.login();
        if (signedIn === undefined) {
            throw CliError.of(
                "SIGN_IN_UNAUTHENTICATED",
                "authentication required: sign in with destack login",
                {
                    data: { next: "destack login" },
                },
            );
        }

        return signedIn.id;
    }

    /** Read the space the command line acts in: --space, else this computer's space setting. */
    space(): Promise<Identifier<"space"> | undefined> {
        this.#space ??= (async () => {
            // resolve the space --space names
            if (this.spaceOption !== undefined) {
                return this.find(this.spaceOption);
            }

            // take this computer's space setting, absent without one
            const { currentSpace } = await this.module(() => import("@destack/account/native"));
            const set = await (await this.device()).setting(currentSpace);

            return set ?? undefined;
        })();

        return this.#space;
    }

    /** Read the person's last change in the space at this computer's terminal, absent for none. */
    async lastChange(): Promise<Change | undefined> {
        // read who acts where
        const { lastChanges } = await this.module(() => import("@destack/account/native"));
        const login = await this.login();
        const space = await this.space();

        return (await (await this.device()).setting(lastChanges)).find(
            (each) => each.login === login?.id && each.space === space,
        );
    }

    /** Remember the person's last change in the space, none after one no undo takes back. */
    async setLastChange(change: Change | undefined): Promise<void> {
        // leave out the changes of programs, which name their requests
        const login = await this.login();
        const space = await this.space();
        if (!this.terminal.isInteractive || login === undefined || space === undefined) {
            return;
        }

        // replace the person's change in the space
        const { lastChanges } = await this.module(() => import("@destack/account/native"));
        const device = await this.device();
        const others = (await device.setting(lastChanges)).filter(
            (each) => each.login !== login.id || each.space !== space,
        );
        const last = change === undefined ? [] : [{ login: login.id, space, ...change }];
        await device.set(lastChanges, [...others, ...last]);
    }

    /** Resolve an address as the signed-in person, a relative one within the space given. */
    async resolve(address: Address, within?: Identifier<"space">): Promise<Location> {
        const session = await this.session();

        return await session.resolve(address, within, (space) => this.place(space));
    }

    /** Write a location's address as the signed-in person. */
    async address(location: Location): Promise<Address> {
        const session = await this.session();

        return await session.address(location, undefined, (space) => this.place(space));
    }

    /** Find where a space lives and its address, once. */
    place(space: Identifier<"space">): Promise<CommandPlace> {
        return this.cache.place(space, async () => (await this.device()).locate(space));
    }

    /** Find a space the person types: an address such as `@florian/work`, else their name. */
    async find(name: string): Promise<Identifier<"space">> {
        // resolve an address to its space, an account to its home
        if (name.startsWith(HANDLE_PREFIX)) {
            const [{ Address }, { Account }] = await Promise.all([
                this.module(() => import("@destack/object")),
                this.module(() => import("@destack/account/object")),
            ]);
            const { object } = await this.resolve(Address.parse(name));
            if (object.type === "space") {
                return schema.identifier("space").parse(object.id);
            } else if (object.type === "account") {
                return Account.home(object.id);
            }
            throw CliError.of(
                "USAGE_INVALID",
                `space '${name}' is invalid: addresses a ${object.type}`,
            );
        }

        // find a name of the person's own spaces, or one of their aliases
        const { spaceAliases } = await this.module(() => import("@destack/account/declare"));
        const aliases = await (await this.device()).setting(spaceAliases);

        return (await this.device()).find(await this.session(), name, aliases);
    }

    /** Resolve the account claiming a handle, in the scope holding it. */
    async claimant(handle: string): Promise<AccountReference> {
        // parse the handle and resolve its claiming account
        const [{ Address }, { AccountReference }] = await Promise.all([
            this.module(() => import("@destack/object")),
            this.module(() => import("@destack/account/object")),
        ]);
        const address = Address.parse(`${HANDLE_PREFIX}${handle}`);
        const { object } = await this.resolve(address);

        return AccountReference.parse(object);
    }

    /** Read the space the command line acts in, refusing a command line acting in none. */
    async requireSpace(): Promise<Identifier<"space">> {
        const space = await this.space();
        if (space === undefined) {
            throw CliError.of(
                "SPACE_REQUIRED",
                "space is required: set it with --space <space>, or switch to one with destack switch <space>",
                {
                    data: { next: "destack switch" },
                },
            );
        }

        return space;
    }

    /** Find where the space the command line acts in lives. */
    async locate(): Promise<PlacementEndpoint> {
        return await this.place(await this.requireSpace());
    }

    /** Read the title of a space, as its person sees it. */
    async spaceTitle(spaceId: Identifier<"space">): Promise<string> {
        // read the space of the account
        const { default: accountPackage } = await this.module(
            () => import("@destack/account/package"),
        );
        const { EVERY_SCOPE } = await this.module(() => import("@destack/object"));
        const [found] = await (
            await this.session()
        )
            .client(accountPackage)
            .space.findMany({ scope: EVERY_SCOPE, where: { id: spaceId } });

        return found?.title ?? (await this.spaceAddress(spaceId));
    }

    /** Read a space's address. */
    async spaceAddress(spaceId: Identifier<"space">): Promise<SpaceAddress> {
        return (await this.place(spaceId)).address;
    }

    /** Read the account the person acts in: the space's, else their own. */
    async account(): Promise<Identifier<"account">> {
        // read the person's own account outside a space
        const space = await this.space();
        if (space === undefined) {
            const session = await this.session();

            return (await session.personal(session.credential.userId)).id;
        }

        // read the account of the space
        const location = await this.locate();

        return schema.identifier("account").parse(location.placement.scope);
    }

    /** Read a subject from a handle, an email or an identifier. */
    async subject(named: string): Promise<Subject> {
        // load access, sync and object helpers on demand
        const [{ Contact, principal }, { Scope }, { Address, EVERY_SCOPE }] = await Promise.all([
            this.module(() => import("@destack/access")),
            this.module(() => import("@destack/sync")),
            this.module(() => import("@destack/object")),
        ]);

        // parse each kind of identifier
        const email = schema.email().safeParse(named);
        const user = schema.identifier("user").safeParse(named);
        const agent = schema.identifier("agent").safeParse(named);
        const installation = schema.identifier("installation").safeParse(named);
        const group = schema.identifier("group").safeParse(named);
        // take a handle's person
        if (named.startsWith(HANDLE_PREFIX)) {
            const { object } = await this.resolve(Address.parse(named));
            const person = schema.identifier("user").safeParse(object.scope);
            if (object.type !== "account" || !person.success) {
                throw CliError.of("USAGE_INVALID", `person '${named}' is invalid: not a person`);
            }

            return principal.user.reference(Scope.universe.id, person.data);
        }
        // take an email's contact
        else if (email.success) {
            return Contact.subject(Contact.email(email.data));
        }
        // take a person by identifier, in the universe
        else if (user.success) {
            return principal.user.reference(Scope.universe.id, user.data);
        }
        // take an agent of an account or an organization
        else if (agent.success) {
            const [row] = await (
                await this.#objects()
            ).agent.findMany({
                scope: EVERY_SCOPE,
                where: { id: agent.data },
            });

            return principal.agent.reference(this.#found(row, named).scope, agent.data);
        }
        // take an installation of the space
        else if (installation.success) {
            return principal.installation.reference(await this.requireSpace(), installation.data);
        }
        // take a group's members, in an account or an organization
        else if (group.success) {
            const [row] = await (
                await this.#objects()
            ).group.findMany({
                scope: EVERY_SCOPE,
                where: { id: group.data },
            });
            const reference = principal.group.reference(this.#found(row, named).scope, group.data);

            return { ...reference, relation: "member" };
        }
        // refuse other text
        else {
            throw CliError.of(
                "USAGE_INVALID",
                `subject '${named}' is invalid: give a @handle, an email, or a user, agent, installation or group identifier`,
            );
        }
    }

    /** Read the person's account objects at the universe. */
    async #objects() {
        const { default: accountPackage } = await this.module(
            () => import("@destack/account/package"),
        );

        return (await this.session()).client(accountPackage);
    }

    /** Require a subject's row, failing for one the person cannot read. */
    #found<Row>(row: Row | undefined, named: string): Row {
        if (row === undefined) {
            throw CliError.of("USAGE_INVALID", `subject '${named}' is invalid: not found`);
        }

        return row;
    }

    /** Reference an installation of the command line's space by its name. */
    async installation(name: string): Promise<ObjectReference> {
        const [{ InstallationId, principal }, { DeclarationName }, space] = await Promise.all([
            this.module(() => import("@destack/access")),
            this.module(() => import("@destack/package")),
            this.requireSpace(),
        ]);
        const id = await InstallationId.of(
            { id: space },
            DeclarationName.parse(name),
            this.environment.crypto,
        );

        return principal.installation.reference(space, id);
    }

    /** Open the registry of a package name's account in its region's home as the person. */
    async registry(name: string): Promise<{
        /** The registry's client. */
        readonly client: ObjectClient<ObjectsOf<typeof registryPackage>>;
        /** The region's home serving the registry. */
        readonly home: Identifier<"space">;
        /** The account of the name's handle. */
        readonly account: AccountReference;
    }> {
        // find the account of the name's handle and its home with the forge of its packages
        const [{ PackageName }, { Account }] = await Promise.all([
            this.module(() => import("@destack/package")),
            this.module(() => import("@destack/account/object")),
        ]);
        const account = await this.claimant(PackageName.split(name).handle);
        const home = Account.home(account.id);

        return { client: await this.registryAt(home), home, account };
    }

    /** Open the registry a home serves as the person. */
    async registryAt(
        home: Identifier<"space">,
    ): Promise<ObjectClient<ObjectsOf<typeof registryPackage>>> {
        // call the registry through the person's session
        const [{ ObjectCollection }, { default: registryPackage }] = await Promise.all([
            this.module(() => import("@destack/object/client")),
            this.module(() => import("@destack/registry/package")),
        ]);
        const device = await this.device();
        const session = await this.session();
        const endpoint = session.endpoint(registryPackage.id, await device.host({ space: home }));

        return ObjectCollection.http(registryPackage, endpoint, device.environment);
    }

    /** Look names up in the universe's claims as the person. */
    async claims(): Promise<ClaimLookup> {
        const claims = (await this.#objects()).claim;

        return {
            resolve: async ({ index, keys }) => {
                const owners = await Promise.all(
                    keys.map(async (key) => [key, await claims.owner({ index, key })] as const),
                );

                return new Map(
                    owners.flatMap(([key, owner]) => (owner === null ? [] : [[key, owner]])),
                );
            },
        };
    }

    /** Read the package published under a name as the person, none before its first release. */
    async published(name: string) {
        // find the package claiming the name within its account
        const [{ PackageName }, { CallError, Claim }, { packageObject }, forge] = await Promise.all(
            [
                this.module(() => import("@destack/package")),
                this.module(() => import("@destack/object")),
                this.module(() => import("@destack/registry/object")),
                this.registry(name),
            ],
        );
        const { local } = PackageName.split(name);
        const key = Claim.key(packageObject, "name", [forge.account.id, local]);
        const claimed = await (await this.#objects()).claim.owner(key);

        // read it as the person, a hidden one as none
        const found =
            claimed === null
                ? undefined
                : await CallError.found(
                      forge.client.package.get({ scope: forge.home, id: claimed.objectId }),
                  );

        return { ...forge, package: found };
    }

    /** Open some local object types of a package as this computer's client, closed with a stack. */
    async objects<const Objects extends Readonly<Record<string, ObjectType>>>(
        objects: Objects,
        stack: AsyncDisposableStack,
    ): Promise<DeviceClient<Objects>> {
        // open the objects, closed with the stack
        const client = await this.device();
        const opened = await client.objects(objects);
        stack.defer(() => opened.$close());

        return opened;
    }

    /** Open a client of a package of the machine serving a space as the person. */
    async package<Handle extends Package>(
        handle: Handle,
        location: PlacementEndpoint,
        approved: readonly PermissionReference[] = [],
    ) {
        // send as the person, answering at the terminal what a call asks of them
        const [{ ObjectCollection }, { PlacementEndpoint }] = await Promise.all([
            this.module(() => import("@destack/object/client")),
            this.module(() => import("@destack/account/object")),
        ]);
        const client = await this.device();
        const session = await this.session();
        const answered = this.consent(approved);

        return ObjectCollection.http(
            handle,
            {
                url: UNRESOLVED_ORIGIN,
                fetch: (request: Request) =>
                    session.send(request, handle.id, PlacementEndpoint.host(location), answered),
            },
            client.environment,
        );
    }

    /** Replicate the objects of a space or scope as the person until the command ends. */
    async replica<const Objects extends Readonly<Record<string, ObjectType>>>(
        location: DeviceLocation,
        objects: Objects,
    ): Promise<DeviceClient<Objects>> {
        // follow them until the command ends
        const stack = new AsyncDisposableStack();
        this.defer(() => stack.disposeAsync());
        const device = await this.device();

        return await device.open(await this.session(), location, objects, stack, this.consent());
    }

    /** Answer what a call asks beyond what the person approved, a step-up in the browser. */
    consent(approved: readonly PermissionReference[] = []): Required<SessionConsent> {
        const known = new Set(approved.map((each) => canonicalize(each)));

        return {
            decide: async (request) =>
                request.permissions.every(({ entry }) => known.has(canonicalize(entry.permission)))
                    ? "approve"
                    : this.#decide(request),
            elevate: (denial) => this.#elevate(denial),
        };
    }

    /** Sign the person in again in the browser as a refused call asks, reading the new session. */
    async #elevate(denial: AssuranceDenial): Promise<Session<UserIdentity>> {
        // tell the person why the browser opens, then sign them in again there
        const { terminal, environment } = this;
        const device = await this.device();
        const asked = terminal.line("running", "Confirm in your browser that it is you");
        const elevated = await terminal.during(asked, async (show) =>
            device.signIn({ kind: "browser", stepUp: denial }, async (state) => {
                if (state.kind === "open") {
                    await show(terminal.line("running", "Opening your browser", state.url));
                    await environment.opener.openUrl(state.url);
                }
            }),
        );

        // act through the stepped-up sign-in from here on
        this.#session = device.session(elevated.id);

        return this.#session;
    }

    /** Ask the person at the terminal whether to grant what a delegate asks. */
    async #decide(detail: ConsentRequest): Promise<ConsentDecision> {
        // name the package, its address if any, its space and each permission as its package describes it
        const named = detail.installation === undefined ? "" : ` (${detail.installation})`;
        const { AccessPresentation } = await this.module(() => import("@destack/object"));
        const access = AccessPresentation.merge(detail.permissions.map((each) => each.access));
        const lines = access.map((each) => AccessPresentation.write(each, TERMINAL_SOURCE));

        // approve a yes, and refuse with --yes once nothing answers
        const answer = await this.terminal.prompt.confirm({
            title: `Allow ${detail.package}${named} in ${detail.space}?`,
            lines,
            action: "Allow",
            isFinal: false,
        });
        if (answer === "no" && this.terminal.isInteractive) {
            await this.terminal.print(this.terminal.line("waiting", "Nothing changed"));
            throw CliError.of("COMMAND_CANCELLED", "command was cancelled");
        } else if (answer === "unanswered") {
            throw CliError.of(
                "COMMAND_BLOCKED",
                `cannot grant what '${detail.package}' asks: unconfirmed, so confirm it with --yes`,
            );
        }

        return answer === "yes" ? "approve" : "deny";
    }

    /** Refuse a directory without a package. */
    async requirePackage(directory: string): Promise<void> {
        const path = join(directory, "package.json");
        if (!(await this.environment.files.exists(path))) {
            throw CliError.of("APP_NOT_FOUND", `package.json in '${directory}' not found`, {
                data: { next: "destack new" },
            });
        }
    }

    /** Open a package with the CLI's own toolchain, installing its dependencies by its lock. */
    async project(directory: string): Promise<Project> {
        // install what the lock and package.json ask for, a no-op once node_modules matches
        const { Workspace } = await this.module(() => import("@destack/build"));
        const { Project } = await this.module(() => import("@destack/check/project"));
        const resolved = resolve(directory);
        await this.requirePackage(resolved);
        await Workspace.install(resolved, this.environment, {
            isFrozen: false,
            signal: this.environment.clock.timeout(INSTALL_MILLISECONDS),
            registry: await this.npm(),
        });

        return Project.open(resolved, this.environment, await this.toolchain());
    }

    /** Open the npm registry of the universe the person signed in at. */
    async npm(): Promise<WorkspaceRegistry> {
        const [{ WorkspaceRegistry }, { UniverseOrigin }] = await Promise.all([
            this.module(() => import("@destack/build")),
            this.module(() => import("@destack/account/address")),
        ]);

        return new WorkspaceRegistry(
            async () => {
                // read the universe's origin and identifier from its issuer
                const { issuer } = (await this.session()).credential;
                const universe = await issuer.universe();

                return `${UniverseOrigin.npm(universe.origin, await issuer.universeId())}/`;
            },
            (request) => this.environment.network.fetch(request),
        );
    }

    /** Find the toolchain of the installed distribution, once. */
    toolchain(): Promise<Toolchain> {
        this.#toolchain ??= this.module(() => import("@destack/machine/process")).then(
            ({ MachineHome }) =>
                MachineHome.current(this.environment)
                    .distribution(this.environment)
                    .distribution.toolchain(),
        );

        return this.#toolchain;
    }

    /** Open the engine of the toolchain for every package the command line reads. */
    async engine(): Promise<Resolver> {
        return await (await this.toolchain()).engine(this.environment.files);
    }

    /** Report whether the person confirms a question on a terminal or a pipe, if not approved. */
    async isConfirmed(isApproved: boolean, question: Confirmation): Promise<boolean> {
        return isApproved || (await this.terminal.prompt.confirm(question)) === "yes";
    }

    /** Find the setting of a name or a package-qualified name, at its latest release. */
    async setting(name: string): Promise<Setting> {
        // read the settings Destack's packages and the space's installations declare
        const settings = await this.settings();

        // match the name, qualified by the package's name when it has a slash
        const slash = name.lastIndexOf("/");
        const owner = slash < 0 ? undefined : name.slice(0, slash);
        const matching = settings
            .filter((entry) => entry.name === name.slice(slash + 1))
            .filter((entry) => owner === undefined || entry.package.name === owner)
            .toSorted((left, right) =>
                Version.compare(right.package.version, left.package.version),
            );
        const packages = [...new Set(matching.map((entry) => entry.package.name))];
        const [latest] = matching;

        // refuse a name nothing declares
        if (latest === undefined) {
            throw CliError.of(
                "SETTING_NOT_FOUND",
                `setting '${name}' not found: it is not declared here`,
            );
        }
        // refuse a name several packages declare
        else if (packages.length > 1) {
            const qualified = packages.map((entry) => `${entry}/${latest.name}`);
            throw CliError.of(
                "SETTING_INVALID",
                `setting '${name}' is invalid: ambiguous, so use one of '${qualified.join(", ")}'`,
            );
        }

        return latest;
    }

    /** Read the discovery once, from the last listing. */
    discovery(): Promise<Discovery> {
        this.#discovery ??= this.module(() => import("../catalog/discovery.ts")).then(
            ({ Discovery }) => Discovery.read(this),
        );

        return this.#discovery;
    }

    /** Describe the stores once in this command. */
    discover(): Promise<Discovery> {
        // replace the listed discovery with a described one
        this.#described ??= this.discovery().then(async (discovery) => {
            const { Discovery } = await this.module(() => import("../catalog/discovery.ts"));

            return discovery.source === "store" ? discovery : await Discovery.describe(this);
        });
        this.#discovery = this.#described;

        return this.#described;
    }
}
