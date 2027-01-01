import { join } from "node:path";
import { principal } from "@destack/access";
import { Issuer, IssuerCredential, Session } from "@destack/account/client";
import { ClientKey, login, Login, NativeClient } from "@destack/account/native";
import { account, DisplayName, NAME_LENGTH } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import type { SignUp } from "@destack/account/authentication";
import { Terminal } from "@destack/cli/terminal";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import type { Environment, HostCapability } from "@destack/environment";
import { Failure } from "@destack/error";
import { BunKeychain } from "@destack/identity/bun";
import { Claim } from "@destack/object";
import { Bookmark, ObjectRemote } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import objectPackage from "@destack/object/package";
import { Identifier, present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { CHECKOUT, PlatformBuild, readReleaseCommit, releaseVersion } from "@platform/distribution";
import { ActionsToken } from "../github/oidc.ts";
import { PLATFORM } from "../platform/index.ts";
import { Deployment } from "./deployment.ts";
import { Root } from "./root.ts";

/** Validate every deployment's root. */
export async function validatePlatform(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    none("platform validate", arguments_);
    await Root.validate(environment);
}

/** Format every deployment's root. */
export async function formatPlatform(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    none("platform format", arguments_);
    await Root.format(false, environment);
}

/** Refuse unformatted deployment roots. */
export async function checkPlatformFormat(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    none("platform format-check", arguments_);
    await Root.format(true, environment);
}

/** Initialize a deployment's root against its remote state. */
export async function initializePlatform(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    await new Root(arguments_, environment).operate("init");
}

/** Plan a deployment's root. */
export async function diffPlatform(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    await new Root(arguments_, environment).operate("diff");
}

/** Apply one deployment root. */
export async function deployPlatform(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    await new Root(arguments_, environment).operate("deploy");
}

/** Publish a deployed universe's releases into the platform accounts' forge, as its workflow. */
export async function publishPlatform(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // refuse arguments beyond the universe
    const [name, ...rest] = arguments_;
    if (rest.length > 0) {
        throw new Error(
            `platform publish takes a universe, then nothing more: '${rest.join(" ")}'`,
        );
    }

    // sign in as the workflow's trusted publisher, by the job's OIDC token for the token endpoint
    const deployment = Deployment.cloudflare(name, environment);
    const send = (request: Request) => environment.network.fetch(request);
    const signer = { assert: (endpoint: string) => ActionsToken.request(endpoint, environment) };
    const session = new Session(
        new IssuerCredential(signer, deployment.universe.issuer, send, environment),
        { universe: deployment.universe.origin, send, bookmark: new Bookmark(), environment },
    );

    // publish the checkout's releases of its commit, each its package's latest, which installs follow
    const commit = await readReleaseCommit(CHECKOUT, environment);
    await using build = await PlatformBuild.build(CHECKOUT, environment, {
        version: releaseVersion(environment),
        mode: "release",
    });
    await build.publish(session, { commit });
}

/** Set up the platform's home as this computer's operator: `platform seed <universe>`. */
export async function seedPlatform(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // refuse arguments beyond the universe
    const [name, ...rest] = arguments_;
    if (rest.length > 0) {
        throw new Error(`platform seed takes a universe, then nothing more: '${rest.join(" ")}'`);
    }

    // run the full operator seed in an isolated temporary home with a file keychain
    const deployment = Deployment.cloudflare(name, environment);
    await seedUniverse(deployment, environment);
}

/** Seed a universe as its operator in an isolated temporary home with a file keychain. */
export async function seedUniverse(
    deployment: Deployment,
    environment: Environment<HostCapability>,
    signal?: AbortSignal,
): Promise<void> {
    // abort cleanly on SIGINT or SIGTERM so the session is revoked and temp files removed
    const interrupting = new AbortController();
    const stop = (name: string) => () => interrupting.abort(new Error(`interrupted by '${name}'`));
    await using stack = new AsyncDisposableStack();
    stack.use(environment.process.on("SIGINT", stop("SIGINT")));
    stack.use(environment.process.on("SIGTERM", stop("SIGTERM")));
    const active =
        signal === undefined ? interrupting.signal : AbortSignal.any([interrupting.signal, signal]);

    // keep all state and keys inside a temporary directory that is always removed
    const temporary = await environment.files.makeTemporaryDirectory("destack-seed-");
    stack.defer(() => environment.files.remove(temporary, { recursive: true, force: true }));
    const store = { kind: "file" as const, directory: join(temporary, "keychain") };
    const keychain = (service: string) => new BunKeychain(service, environment.files, store);

    // open a temporary native client backed only by the temporary file keychain and SQLite file
    const deviceId = Identifier.create("device", environment);
    const machineId = Identifier.create("machine", environment);
    const subject = principal.device.reference(Scope.universe.id, deviceId);
    const database = await connectBunSqlite(join(temporary, "device.db"), [], { environment });
    stack.defer(() => database.close());
    await DeviceReplica.migrate(database, deviceId, { login });
    const replica = await DeviceReplica.open({
        database,
        objects: { login },
        environment,
        scope: deviceId,
        caller: subject,
        device: subject,
        remote: ObjectRemote.local(
            () => new TypeError("calling a server from local objects is not supported"),
        ),
    });
    stack.defer(() => replica.$close());
    const bookmark = new Bookmark();
    const send = (request: Request) => environment.network.fetch(request);
    const issuer = new Issuer(deployment.universe.issuer, send, environment, bookmark);
    const native = new NativeClient({
        issuer,
        sessions: keychain("app.destack.session"),
        keys: new ClientKey(keychain("app.destack.client"), environment),
        logins: replica,
        environment,
        machine: async () => machineId,
        identity: async () => undefined,
        client: {
            name: environment.host.hostname,
            architecture: environment.host.architecture,
            version: import.meta.destack.package.version,
        },
    });

    // sign the operator in through the CLI prompt, and always revoke the client before cleanup
    const terminal = stack.use(new Terminal(environment.process, environment));
    const signedIn = await signInOperator(issuer, native, terminal, environment, active);
    const { session } = new Login(signedIn, native, send, environment, bookmark);
    const accounts = session.client(accountPackage);
    stack.defer(async () => {
        try {
            await accounts.client.revoke({
                scope: schema.identifier("user").parse(signedIn.subject.id),
                id: schema.identifier("client").parse(signedIn.client.id),
            });
        } catch (error) {
            const { reason } = Failure.of(error);
            if (reason !== "CREDENTIAL_BLOCKED" && reason !== "SESSION_UNAUTHENTICATED") {
                throw error;
            }
        }
    });
    active.throwIfAborted();

    // resolve the platform organization and accept only its pending owner invitation
    const claimed = present(
        await accounts.claim.owner(Claim.key(account, "handle", [PLATFORM.handle])),
        `the account of '@${PLATFORM.handle}'`,
    );
    const organizationId = claimed.owner;
    const { items } = await accounts.user.invitations({ id: session.credential.userId });
    const pending = items.filter(
        ({ relationship }) =>
            relationship.object.type === "organization" &&
            relationship.object.id === organizationId &&
            "relation" in relationship &&
            relationship.relation === "owner",
    );
    for (const invitation of pending) {
        await accounts.user.accept({ id: session.credential.userId, invitation: invitation.id });
        environment.process.stdout.writeSync(
            `accepted '@${PLATFORM.handle}' owner invitation ${invitation.id}\n`,
        );
    }
    active.throwIfAborted();

    // verify the signed-in person actually owns the platform organization
    const relations = await session.client(objectPackage).relationship.findMany({
        scope: Scope.universe.id,
        where: { object: { type: "organization", id: organizationId } },
    });
    const isOwner = relations.some(
        (row) =>
            row.subject.id === session.credential.userId &&
            "relation" in row &&
            row.relation === "owner",
    );
    if (!isOwner) {
        throw new Error(
            `cannot seed '@${PLATFORM.handle}': signed-in person does not own '@${PLATFORM.handle}' and has no pending owner invitation`,
        );
    }
    if (pending.length === 0) {
        environment.process.stdout.writeSync(`already owns '@${PLATFORM.handle}'\n`);
    }

    // create the routes and set the deployment's payment provider
    await deployment.seed(session, environment.process.variables);
    environment.process.stdout.writeSync(
        `seeded ${deployment.universe.domains.home} (payments: ${deployment.payments})\n`,
    );
}

/** Prompt the operator in the terminal and sign them in on the temporary native client. */
async function signInOperator(
    issuer: Issuer,
    native: NativeClient,
    terminal: Terminal,
    environment: Environment<HostCapability>,
    signal: AbortSignal,
) {
    // ask for the email, and optional sign-up details when creating the account
    const email = (await terminal.prompt.ask("Email")).trim();
    if (email.length === 0) {
        throw new Error("email is required");
    }
    const handle = (await terminal.prompt.ask("Handle (blank if account exists)")).trim();
    let signUp: schema.Input<typeof SignUp> | undefined;
    if (handle.length > 0) {
        const name = (await terminal.prompt.ask("Name")).trim();
        if (!DisplayName.safeParse(name).success) {
            throw new Error(`name is invalid: must be 1 to ${NAME_LENGTH} characters`);
        }
        const regions = await issuer.regions();
        const offered = regions.map((region) => region.code).join(", ");
        const regionId = (await terminal.prompt.ask(`Region (${offered})`)).trim();
        if (!regions.some((region) => region.code === regionId)) {
            throw new Error(`region '${regionId}' is invalid: choose one of '${offered}'`);
        }
        signUp = {
            handle,
            name,
            regionId,
            timeZone: environment.timeZone,
            locale: environment.locale,
        };
    }

    // mail the sign-in code and allow retries on a wrong code without restarting
    const started = await native.startEmail(email, signUp);
    for (let attempt = 1; ; attempt++) {
        signal.throwIfAborted();
        const code = (await terminal.prompt.ask("Code")).trim();
        try {
            return await started.verify(code);
        } catch (error) {
            const { reason } = Failure.of(error);
            if (reason !== "GRANT_INVALID" || attempt >= 3) {
                throw error;
            }
            environment.process.stderr.writeSync("wrong code, try again\n");
        }
    }
}

/** Build the checkout's first-party releases into its store. */
export async function buildPlatform(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    none("platform build", arguments_);
    await using _build = await PlatformBuild.build(CHECKOUT, environment, {
        version: releaseVersion(environment),
        mode: "release",
    });
}

/** Refuse any argument to a command that takes none. */
function none(name: string, arguments_: readonly string[]): void {
    if (arguments_.length > 0) {
        throw new Error(`'${name}' takes no arguments`);
    }
}
