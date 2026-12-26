import { BunEnvironment } from "@destack/environment/bun";
import { Command } from "@platform/distribution/output";

/** Load the platform's deployment commands. */
const deployment = () => import("./deployment/command.ts");

/** Load the local universe's commands. */
const local = () => import("./local/command.ts");

/** Load the check of a packed distribution. */
const check = () => import("./local/check.ts");

/** Load the site's commands. */
const site = () => import("./site/site.ts");

/** The deployment commands by their noun and verb, loaded when they run. */
const COMMANDS: Readonly<Record<string, Command>> = {
    "platform validate": Command.load(deployment, "validatePlatform"),
    "platform format": Command.load(deployment, "formatPlatform"),
    "platform format-check": Command.load(deployment, "checkPlatformFormat"),
    "platform init": Command.load(deployment, "initializePlatform"),
    "platform diff": Command.load(deployment, "diffPlatform"),
    "platform build": Command.load(deployment, "buildPlatform"),
    "platform deploy": Command.load(deployment, "deployPlatform"),
    "platform publish": Command.load(deployment, "publishPlatform"),
    "platform seed": Command.load(deployment, "seedPlatform"),

    "custody seal": Command.load(deployment, "sealCustody"),

    "site export": Command.load(site, "exportSite"),
    "site deploy": Command.load(site, "deploySite"),

    "local universe": Command.load(local, "universeLocal"),
    "local reset": Command.load(local, "resetLocal"),
    "local restart": Command.load(local, "restartLocal"),
    "local publish": Command.load(local, "publishLocal"),
    "local desktop": Command.load(local, "desktopLocal"),
    "local check": Command.load(check, "checkLocal"),
};

// run the command the noun and verb select
await Command.run(COMMANDS, "deployment", BunEnvironment.system);
