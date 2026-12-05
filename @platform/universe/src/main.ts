import { BunEnvironment } from "@destack/environment/bun";
import { Command } from "@platform/distribution";
import {
    buildPlatform,
    checkPlatformFormat,
    deployPlatform,
    diffPlatform,
    formatPlatform,
    initializePlatform,
    forgePlatform,
    publishPlatform,
    seedPlatform,
    sealCustody,
    validatePlatform,
} from "./deployment/command.ts";
import {
    cliLocal,
    desktopLocal,
    loginLocal,
    publishLocal,
    resetLocal,
    seedLocal,
    serveLocal,
} from "./local/command.ts";
import { deploySite } from "./site/site.ts";

/** The deployment commands by their noun and verb, each checking its own arguments. */
const COMMANDS: Readonly<Record<string, Command>> = {
    "platform validate": validatePlatform,
    "platform format": formatPlatform,
    "platform format-check": checkPlatformFormat,
    "platform init": initializePlatform,
    "platform diff": diffPlatform,
    "platform build": buildPlatform,
    "platform deploy": deployPlatform,
    "platform forge": forgePlatform,
    "platform publish": publishPlatform,
    "platform seed": seedPlatform,
    "custody seal": sealCustody,

    "site deploy": deploySite,

    "local serve": serveLocal,
    "local reset": resetLocal,
    "local publish": publishLocal,
    "local seed": seedLocal,
    "local desktop": desktopLocal,
    "local cli": cliLocal,
    "local login": loginLocal,
};

// run the command the noun and verb select
await Command.run(COMMANDS, "deployment", BunEnvironment.system);
