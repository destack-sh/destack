import { BunEnvironment } from "@destack/environment/bun";
import { Command } from "@platform/distribution/output";

/** Load the platform's deployment commands. */
const deployment = () => import("./deployment/command.ts");

/** Load the local universe's commands. */
const local = () => import("./local/command.ts");

/** Load the local cli command, which reads the stage alone. */
const cli = () => import("./local/cli.ts");

/** Load the site's commands. */
const site = () => import("./site/site.ts");

/** The deployment commands by their noun and verb, each loading its own module once it runs. */
const COMMANDS: Readonly<Record<string, Command>> = {
    "platform validate": Command.load(deployment, "validatePlatform"),
    "platform format": Command.load(deployment, "formatPlatform"),
    "platform format-check": Command.load(deployment, "checkPlatformFormat"),
    "platform init": Command.load(deployment, "initializePlatform"),
    "platform diff": Command.load(deployment, "diffPlatform"),
    "platform build": Command.load(deployment, "buildPlatform"),
    "platform deploy": Command.load(deployment, "deployPlatform"),
    "platform forge": Command.load(deployment, "forgePlatform"),
    "platform publish": Command.load(deployment, "publishPlatform"),
    "platform seed": Command.load(deployment, "seedPlatform"),

    "custody seal": Command.load(deployment, "sealCustody"),

    "site deploy": Command.load(site, "deploySite"),

    "local serve": Command.load(local, "serveLocal"),
    "local reset": Command.load(local, "resetLocal"),
    "local publish": Command.load(local, "publishLocal"),
    "local seed": Command.load(local, "seedLocal"),
    "local desktop": Command.load(local, "desktopLocal"),
    "local cli": Command.load(cli, "cliLocal"),
    "local login": Command.load(local, "loginLocal"),
};

// run the command the noun and verb select
await Command.run(COMMANDS, "deployment", BunEnvironment.system);
