import type { Resolver } from "@destack/package/resolver";
import { SpaceAddress, UniverseOrigin } from "@destack/account/address";
import type { WorkspaceRegistry } from "@destack/build";
import { Address, CallError, Claim, Location } from "@destack/object";
import { resolve } from "node:path";
import type { Project } from "@destack/check/project";
import type { Login } from "@destack/account/native";
import type { Environment } from "@destack/environment";
import { type ObjectType, type Package } from "@destack/object";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { DeviceReplica } from "@destack/object/device";
import type registryPackage from "@destack/registry/package";
import { packageObject } from "@destack/registry/object";
import { PackageName } from "@destack/package";
import type { Setting } from "@destack/setting";
import { Account, PlacementEndpoint, AccountReference } from "@destack/account/object";
import type { ComputerDevice } from "@destack/machine/device";
import type { Session, SessionConsent, UserIdentity } from "@destack/account/client";
import { Contact, principal, type StepUp } from "@destack/access";
import { type Identifier, schema, Version } from "@destack/schema";

import type { Discovery } from "../catalog/discovery.ts";
import { Terminal } from "../terminal/index.ts";
import type { ConsentDecision, GrantDetail } from "@destack/account/authentication";
import { type ObjectReference, Scope } from "@destack/sync";
import { CliError } from "../error/index.ts";
import accountPackage from "@destack/account/package";

/** The origin of a client before the machine it calls, never resolving (RFC 2606). */
const UNRESOLVED_ORIGIN = "https://unresolved.invalid";
/** The prefix of a person's handle, as people write it. */
const HANDLE_PREFIX = "@";
/** How long Bun may take: 5 minutes, a cold cache of a few hundred packages. */
export const INSTALL_MILLISECONDS = 5 * 60_000;

/** The environment capabilities a command line runs with. */
export type CommandEnvironment = Environment<"files" | "process" | "host" | "opener" | "server">;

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
    /** Open this computer's device, which its machine created at its first start. */
    readonly #open: () => Promise<ComputerDevice>;
    /** This computer's device, opened on first use. */
    #device: Promise<ComputerDevice> | undefined;
    /** The login the terminal acts as, read once. */
    #login: Promise<Login["row"] | undefined> | undefined;
    /** The session of the person signed in, opened once. */
    #session: Promise<Session<UserIdentity>> | undefined;
    /** The space the command line acts in, read once. */
    #space: Promise<Identifier<"space"> | undefined> | undefined;
    /** Where each space lives and its address, found once per command. */
    readonly #places = new Map<
        Identifier<"space">,
        Promise<PlacementEndpoint & { readonly address: SpaceAddress }>
    >();
    /** The discovery, listed or described. */
    #discovery: Promise<Discovery> | undefined;
    /** The discovery described in this command. */
    #described: Promise<Discovery> | undefined;
    /** What closes once the command line ran, such as its connections. */
    readonly #closing = new AsyncDisposableStack();

    /** Act in an environment through the device an opener opens, in the space of --space. */
    constructor(
        open: () => Promise<ComputerDevice>,
        home: () => Promise<string>,
        space: string | undefined,
        environment: CommandEnvironment,
    ) {
        // set the opener, the device's home, the space, the environment and its terminal
        this.#open = open;
        this.home = home;
        this.spaceOption = space;
        this.environment = environment;
        this.terminal = new Terminal(environment.process, environment);
    }

    /** Close something once the command line ran, as its connections close. */
    defer(close: () => void | Promise<void>): void {
        this.#closing.defer(close);
    }

    /** Close what the command line opened. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#closing.disposeAsync();
    }

    /** Import a module as one operation of real work, which the environment's scheduler orders. */
    module<Module>(load: () => Promise<Module>): Promise<Module> {
        return this.environment.scheduler.run(load);
    }

    /** Open this computer's device once. */
    device(): Promise<ComputerDevice> {
        this.#device ??= this.#open();

        return this.#device;
    }

    /** Read the person signed in on this machine, as `@me` reads, absent before anyone signs in. */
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

    /** Find where a space lives and its address, once per command. */
    place(
        space: Identifier<"space">,
    ): Promise<PlacementEndpoint & { readonly address: SpaceAddress }> {
        const found =
            this.#places.get(space) ?? this.device().then((device) => device.locate(space));
        this.#places.set(space, found);

        return found;
    }

    /** Find a space the person types: an address such as `@florian/work`, else their name. */
    async find(name: string): Promise<Identifier<"space">> {
        // resolve an address to its space, an account to its home
        if (name.startsWith(HANDLE_PREFIX)) {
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
            );
        }

        return space;
    }

    /** Find where the space the command line acts in lives. */
    async locate(): Promise<PlacementEndpoint> {
        return await this.place(await this.requireSpace());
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

    /** Read the principal a person writes: a handle's user, an email's contact, or a user. */
    async subject(named: string): Promise<ObjectReference> {
        // take a handle's person, an email's contact, else a user's identifier
        const email = schema.email().safeParse(named);
        const user = schema.identifier("user").safeParse(named);
        if (named.startsWith(HANDLE_PREFIX)) {
            const { object } = await this.resolve(Address.parse(named));
            const person = schema.identifier("user").safeParse(object.scope);
            if (object.type !== "account" || !person.success) {
                throw CliError.of("USAGE_INVALID", `person '${named}' is invalid: not a person`);
            }

            return principal.user.reference(Scope.universe.id, person.data);
        } else if (email.success) {
            return Contact.subject(Contact.email(email.data));
        } else if (user.success) {
            return principal.user.reference(Scope.universe.id, user.data);
        }

        // refuse other text
        throw CliError.of(
            "USAGE_INVALID",
            `person '${named}' is invalid: give a @handle, an email or a user identifier`,
        );
    }

    /** Open the registry of a package name's account, in its region's home, as the person. */
    async registry(name: string): Promise<{
        /** The registry's client. */
        readonly client: ObjectClient<ObjectsOf<typeof registryPackage>>;
        /** The region's home serving the registry. */
        readonly home: Identifier<"space">;
        /** The account of the name's handle. */
        readonly account: AccountReference;
    }> {
        // find the account of the name's handle and its home, whose forge serves its packages
        const device = await this.device();
        const account = await this.claimant(PackageName.split(name).handle);
        const home = Account.home(account.id);

        // call the registry the home serves
        const { ObjectCollection } = await this.module(() => import("@destack/object/client"));
        const { default: registryPackage } = await this.module(
            () => import("@destack/registry/package"),
        );
        const session = await this.session();
        const endpoint = session.endpoint(registryPackage.id, await device.host({ space: home }));

        return {
            client: ObjectCollection.http(registryPackage, endpoint, device.environment),
            home,
            account,
        };
    }

    /** Open the forge of a package name's account as the person, installing it on first use. */
    async forge(name: string): Promise<Awaited<ReturnType<CommandContext["registry"]>>> {
        // find the forge in the account's home
        const opened = await this.registry(name);
        const { home } = opened;
        const { default: installationPackage } = await this.module(
            () => import("@destack/installation/package"),
        );
        const { default: forgePackage, FORGE_INSTALLATION } = await this.module(
            () => import("@destack/forge/package"),
        );
        const device = await this.device();
        const stacks = await this.package(installationPackage, await device.locate(home));
        const [found] = await stacks.installation.findMany({
            scope: home,
            where: { packageId: forgePackage.id },
            limit: 1,
        });

        // install the machine's release on the account's first push, and follow it until served
        if (found === undefined) {
            const { InstallationWatch } = await this.module(() => import("../catalog/status.ts"));
            const created = await stacks.installation.create({
                scope: home,
                packageId: forgePackage.id,
                name: FORGE_INSTALLATION,
                source: { kind: "distribution" },
            });
            await new InstallationWatch(created.id, home, this).current(false, true);
        }

        return opened;
    }

    /** Read the package published under a name as the person, none before its first release. */
    async published(name: string) {
        // find the package claiming the name within its account
        const forge = await this.registry(name);
        const { local } = PackageName.split(name);
        const key = Claim.key(packageObject, "name", [forge.account.id, local]);
        const claimed = await (await this.session()).client(accountPackage).claim.owner(key);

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
    ): Promise<DeviceReplica<Objects>> {
        // open the objects, closed with the stack
        const client = await this.device();
        const opened = await client.objects(objects);
        stack.defer(() => opened.$close());

        return opened;
    }

    /** Open a client of a package of the machine serving a space, as the person. */
    async package<Handle extends Package>(
        handle: Handle,
        location: PlacementEndpoint,
        consent: "ask" | "approve" = "ask",
    ) {
        // send as the person, answering at the terminal what a call asks of them
        const { ObjectCollection } = await this.module(() => import("@destack/object/client"));
        const client = await this.device();
        const session = await this.session();
        const answered = this.consent(consent);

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

    /** Connect a client to a package's store in a space as the person. */
    async connection<Handle extends Package>(handle: Handle, location: PlacementEndpoint) {
        // connect, and close at the end of the command
        const { ObjectCollection } = await this.module(() => import("@destack/object/client"));
        const session = await this.session();
        const connection = session.connection(
            handle,
            location.placement.space,
            async () => PlacementEndpoint.host(location),
            this.consent(),
        );
        this.defer(() => connection.close("the command finished"));

        return ObjectCollection.connection(handle, connection);
    }

    /** Answer what a call asks of the person: a grant at the terminal, a step-up in the browser. */
    consent(grant: "ask" | "approve" = "ask"): Required<SessionConsent> {
        return {
            decide: async (request) => (grant === "approve" ? "approve" : this.#decide(request)),
            elevate: (stepUp) => this.#elevate(stepUp),
        };
    }

    /** Sign the person in again in the browser as a step-up asks, and read their new session. */
    async #elevate(stepUp: StepUp): Promise<Session<UserIdentity>> {
        // tell the person why the browser opens, then sign them in again there
        const { terminal, environment } = this;
        await terminal.printDiagnostic(
            terminal.event("Waiting", "running", "for you to confirm it is you"),
        );
        const device = await this.device();
        const elevated = await device.signIn({ kind: "browser", stepUp }, async (state) => {
            if (state.kind === "open") {
                await terminal.printDiagnostic(terminal.event("Opening", "running", state.url));
                await environment.opener.openUrl(state.url);
            }
        });

        // act through the stepped-up sign-in from here on
        this.#session = device.session(elevated.id);

        return this.#session;
    }

    /** Ask the person at the terminal whether to grant what a delegate asks. */
    async #decide(detail: GrantDetail): Promise<ConsentDecision> {
        // name the package, its address if any, its space and each permission as its package describes it
        const { SOURCE_LOCALIZATION } = await this.module(() => import("@destack/locale"));
        const named = detail.installation === undefined ? "" : ` (${detail.installation})`;
        const permissions = detail.permissions.map(
            (permission) => `  - ${SOURCE_LOCALIZATION.render(permission.description)}`,
        );
        const question = [
            `${detail.package}${named} in ${detail.space} asks to:`,
            ...permissions,
            "Allow it?",
        ].join("\n");

        // approve a yes, and refuse with --yes once nothing answers
        const answer = await this.terminal.prompt.confirm(question);
        if (answer === "unanswered") {
            throw CliError.of(
                "COMMAND_BLOCKED",
                `cannot grant what '${detail.package}' asks: unconfirmed, so confirm it with --yes`,
            );
        }

        return answer === "yes" ? "approve" : "deny";
    }

    /** Open a package with the CLI's own toolchain, installing its dependencies by its lock. */
    async project(directory: string): Promise<Project> {
        // install what the lock and package.json ask for, a no-op once node_modules matches
        const { Workspace } = await this.module(() => import("@destack/build"));
        const { Project } = await this.module(() => import("@destack/check/project"));
        const resolved = resolve(directory);
        await Workspace.install(resolved, this.environment, {
            isFrozen: false,
            signal: this.environment.clock.timeout(INSTALL_MILLISECONDS),
            registry: await this.npm(),
        });

        return Project.open(resolved, this.environment);
    }

    /** Open the npm registry of the universe the person signed in at. */
    async npm(): Promise<WorkspaceRegistry> {
        const { WorkspaceRegistry } = await this.module(() => import("@destack/build"));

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

    /** Open the engine of the CLI's own toolchain, which every package it reads runs on. */
    async engine(): Promise<Resolver> {
        const { Toolchain } = await this.module(() => import("@destack/check/toolchain"));

        return await Toolchain.workspace().engine(this.environment.files);
    }

    /** Report whether the person confirms a question on a terminal or a pipe, unless approved. */
    async isConfirmed(isApproved: boolean, question: string): Promise<boolean> {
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
