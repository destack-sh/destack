import { join } from "node:path";
import type { Environment, HostCapability } from "@destack/environment";
import { schema } from "@destack/schema";
import { CHECKOUT, developDistribution } from "@platform/distribution";
import { LocalUniverse, OPERATOR } from "./local.ts";
import { LocalTransport } from "@destack/mail/local";
import { Device } from "@destack/machine/device";

/** The invitations the cli's `invited --json` lists, as the operator's login reads them. */
const Invited = schema.array(
    schema.looseObject({
        /** The invitation's identifier. */
        id: schema.string(),
        /** The relationship it offers: the relation or role on an object. */
        relationship: schema.looseObject({
            /** The relation it grants, absent for a role. */
            relation: schema.string().exactOptional(),
            /** The object it shares. */
            object: schema.looseObject({ type: schema.string() }),
        }),
    }),
);

/** Serve a local universe until an interrupt: `local serve [<flags of LocalUniverse>]`. */
export async function serveLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // read the local universe, recording through the host's telemetry
    const local = await LocalUniverse.of(arguments_, environment);

    // serve until the first interrupt or termination, also while it starts
    using listening = new DisposableStack();
    await local.serve(interruption(environment, listening));
    local.scope.log.info("platform.universe.stopped");
}

/** Abort at the first interrupt or termination, listening until the stack is disposed. */
function interruption(
    environment: Environment<"process">,
    listening: DisposableStack,
): AbortSignal {
    // abort with the signal's name as the reason
    const stopping = new AbortController();
    for (const name of ["SIGINT", "SIGTERM"] as const) {
        listening.use(environment.process.on(name, () => stopping.abort(name)));
    }

    return stopping.signal;
}

/** Run the desktop app on a local universe's device: `local desktop [<flags of LocalUniverse>]`. */
export async function desktopLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    const local = await LocalUniverse.of(arguments_, environment);
    await developDistribution(environment, local.variables);
}

/** Run the cli on a local universe's device: `local cli [<flags of LocalUniverse>] <command>`. */
export async function cliLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // split the local universe's flags from the cli's own command
    const { local, rest: command } = await LocalUniverse.read(arguments_, environment);

    // run the cli from its sources with the terminal attached, and exit with its status
    const { process } = environment;
    const child = process.spawn([process.executable, "run", "src/main.ts", ...command], {
        workingDirectory: join(CHECKOUT, "@destack/cli"),
        variables: { ...process.variables, ...local.variables },
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
    });

    // pass an interrupt, a termination or a hangup to the cli while it runs, so it never outlives this process
    using forwarded = new DisposableStack();
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
        forwarded.use(process.on(signal, () => child.kill(signal)));
    }
    process.exitCode = await child.exited;
}

/** Sign the operator in on a local universe's device: `local login [<flags of LocalUniverse>]`. */
export async function loginLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // run the cli's login as the operator, signing them up the first time
    const local = await LocalUniverse.of(arguments_, environment);
    const { process, clock } = environment;
    const { email, handle, name, region } = OPERATOR;
    const mail = LocalTransport.file(local.mail, environment.files);
    const before = (await mail.codes()).filter((code) => code.email === email).length;
    const login = [
        "login",
        "--email",
        email,
        "--handle",
        handle,
        "--name",
        name,
        "--region",
        region,
    ];
    const child = process.spawn([process.executable, "run", "src/main.ts", ...login], {
        workingDirectory: join(CHECKOUT, "@destack/cli"),
        variables: { ...process.variables, ...local.variables },
        stdin: "pipe",
        stdout: "inherit",
        stderr: "inherit",
    });

    // answer the code the universe mails, then wait for the login to end
    const code = await mail.code(email, before, clock);
    const writer = child.stdin.getWriter();
    await writer.write(new TextEncoder().encode(`${code}\n`));
    await writer.close();
    process.exitCode = await child.exited;
    if (process.exitCode !== 0) {
        return;
    }

    // accept the universe's invitation to own the platform's organization, as the operator's email offers it
    const invited = await local.cli(["invited", "--json"]);
    const owning = Invited.parse(JSON.parse(invited)).filter(
        (each) =>
            each.relationship.object.type === "organization" &&
            each.relationship.relation === "owner",
    );
    for (const invitation of owning) {
        await local.cli(["accept", invitation.id]);
    }
}

/** Publish the checkout's releases locally: `local publish [<flags of LocalUniverse>]`. */
export async function publishLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    const local = await LocalUniverse.of(arguments_, environment);
    const isReleased = await local.publish("stage");
    local.scope.log.info(isReleased ? "platform.release.published" : "platform.release.unchanged", {
        "platform.release.universe": local.deployment.name,
    });
}

/** Install the forges, publish and seed: `local seed [<flags of LocalUniverse>]`. */
export async function seedLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // seed as the operator the universe's device signed in
    const local = await LocalUniverse.of(arguments_, environment);
    const { home } = local;
    await using device = await Device.open({
        home: home.directory,
        environment,
        universe: home.universe,
    });

    // install the forges, publish to them, then seed what the releases grant
    await local.deployment.forge(device);
    await local.publish("forge");
    await local.deployment.seed(device);
}

/** Drop a local universe's state: `local reset [<flags of LocalUniverse>]`. */
export async function resetLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    const local = await LocalUniverse.of(arguments_, environment);
    await local.reset();
    local.scope.log.info("platform.universe.reset", {
        "db.namespace": local.database,
        "file.path": local.directory,
    });
}
