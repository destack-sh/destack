import { CommandOption, type CommandBody } from "../command/command.ts";

import { Setup } from "./setup.ts";

/** How long a started machine may take to serve every space. */
const READY_MILLISECONDS = 60_000;

/** Install, start, stop, update and uninstall this Destack distribution itself. */
export const selfCommand: CommandBody = {
    commands: {
        start: {
            description: "Start Destack",
            isJson: true,
            async run({ isJson: json }, context) {
                // start the machine of this executable, reusing one that runs
                const { environment } = context;
                const setup = await Setup.current(environment);
                await setup.start(
                    environment.process.executable,
                    environment.process.runtime.isStandalone,
                );

                // probe it until it serves every space, telling why it does not by the deadline
                const deadline = environment.clock.now() + READY_MILLISECONDS;
                const { status, reason } = await setup.machine.loopback.probe(deadline);
                const isReady = status === "up";
                const isSignedOut = (await context.login()) === undefined;
                const { terminal } = context;
                await terminal.print(
                    json
                        ? JSON.stringify({ started: true, isReady, ...(isReady ? {} : { reason }) })
                        : isReady || isSignedOut
                          ? terminal.line("done", "Destack started")
                          : terminal.line("running", "Destack is starting", reason),
                );

                // sign the person in next
                const isNext = !json && terminal.isTerminal && isSignedOut;
                await (isNext ? terminal.print(terminal.next("destack login")) : undefined);
            },
        },
        stop: {
            description: "Stop Destack",
            isJson: true,
            async run({ isJson: json }, context) {
                // stop the machine, reporting whether one ran
                const stopped = await (await Setup.current(context.environment)).halt();
                const line = stopped
                    ? context.terminal.line("done", "Destack stopped")
                    : context.terminal.line("waiting", "Destack is not running");
                await context.terminal.print(json ? JSON.stringify({ stopped }) : line);
            },
        },
        install: {
            description: "Install Destack",
            options: {
                source: {
                    type: "string",
                    description: "Downloaded release",
                    example: "~/Downloads/destack",
                },
                directory: {
                    type: "string",
                    description: "System installation directory",
                    example: "/opt/destack",
                },
            },
            async run({ options }, context) {
                // install into a system directory when --directory or DESTACK_INSTALL_DIRECTORY is set
                const source = CommandOption.string(options["source"], "source");
                const directory =
                    CommandOption.string(options["directory"], "directory") ??
                    context.environment.process.variables["DESTACK_INSTALL_DIRECTORY"]?.trim();
                if (directory !== undefined && directory !== "") {
                    const { runInstall } = await import("../server/deploy.ts");
                    await runInstall(context.environment, [
                        ...(source === undefined ? [] : ["--source", source]),
                        "--directory",
                        directory,
                    ]);

                    return;
                }
                await Setup.install(context.environment, source);
            },
        },
        deploy: {
            description: "Deploy a signed release to a Linux service",
            arguments: [{ name: "role" }],
            options: {
                config: {
                    type: "string",
                    description: "Configuration file path to install",
                    example: "/tmp/machine.json",
                },
                "origin-pull-ca": {
                    type: "string",
                    description: "Cloudflare Authenticated Origin Pull CA file path",
                    example: "/tmp/ca.pem",
                },
            },
            async run({ arguments: positionals, options }, context) {
                // delegate system service deployment to runDeploy
                const { runDeploy } = await import("../server/deploy.ts");
                const role = positionals[0];
                const configuration = CommandOption.string(options["config"], "config");
                const originPullCa = CommandOption.string(
                    options["origin-pull-ca"],
                    "origin-pull-ca",
                );
                await runDeploy(context.environment, [
                    ...(role === undefined ? [] : [role]),
                    ...(configuration === undefined ? [] : ["--config", configuration]),
                    ...(originPullCa === undefined ? [] : ["--origin-pull-ca", originPullCa]),
                ]);
            },
        },
        update: {
            description: "Update Destack",
            isJson: true,
            options: {
                stage: {
                    type: "boolean",
                    description: "Download without a restart",
                },
            },
            async run({ options, isJson: json }, context) {
                const setup = await Setup.current(context.environment);
                await setup.update({ isStaging: options["stage"] === true, json });
            },
        },
        activate: {
            description: "Finish the update",
            isHidden: true,
            async run(_call, context) {
                await (await Setup.current(context.environment)).activate();
            },
        },
        uninstall: {
            description: "Uninstall Destack",
            options: {
                native: {
                    type: "boolean",
                    description: "Remove the registration only",
                    isHidden: true,
                },
            },
            async run({ options }, context) {
                const setup = await Setup.current(context.environment);
                await setup.uninstall({ isNative: options["native"] === true });
            },
        },
    },
};
