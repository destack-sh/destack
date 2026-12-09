import type { Environment } from "@destack/environment";
import { connection, integration } from "@destack/connection/object";
import connectionPackage from "@destack/connection/package";
import connectionServer from "@destack/connection/server";
import forgePackage from "@destack/forge/package";
import forgeServer from "@destack/forge/server";
import type { ObjectType } from "@destack/object";
import { claim, space } from "@destack/account/object";
import { LocalGitStorage, localGitProvider } from "@destack/git/local";
import { testBuild } from "@destack/object/test";
import { gitStorage } from "@destack/installation/object";
import { testHost } from "@destack/test/host";
import vaultPackage from "@destack/vault/package";
import vaultServer from "@destack/vault/server";
import socialPackage from "@destack/social/package";
import socialServer from "@destack/social/server";
import { TestPackage } from "./package.ts";
import type { TestSpaceOptions } from "./space.ts";

/** The vault as the machine ships it, keeping the secrets of a space's installations. */
export const VAULT: TestPackage = {
    handle: vaultPackage,
    build: await testBuild(vaultPackage, testHost().crypto),
    server: vaultServer,
    connectors: [],
    providers: [],
};

/** Connections as the machine ships them, beside the vault keeping their credentials. */
export const CONNECTION: TestPackage = {
    handle: connectionPackage,
    build: await testBuild(connectionPackage, testHost().crypto),
    server: connectionServer,
    connectors: [],
    providers: [],
};

/** The forge as the machine ships it, beside the vault, with Git storage below its files. */
export const FORGE: TestPackage = {
    handle: forgePackage,
    build: await testBuild(forgePackage, testHost().crypto),
    server: forgeServer,
    connectors: [],
    providers: [],
};

/** Comments, reviews and stars as the machine ships them, which a home's people write. */
export const SOCIAL: TestPackage = {
    handle: socialPackage,
    build: await testBuild(socialPackage, testHost().crypto),
    server: socialServer,
    connectors: [],
    providers: [],
};

/** The types the forge follows as its installation: the connections, its names and its callers. */
const FORGE_FOLLOWS: readonly ObjectType[] = [connection, integration, claim, space];

/** The options of a world whose platform home serves the vault, the connections and the forge. */
export const FORGE_HOME_OPTIONS = {
    ...TestPackage.options([VAULT, CONNECTION, FORGE, SOCIAL]),
    tables: gitStorage.tables,
    // replicate the connections the forge follows as its installation, beside its names and callers
    follows: FORGE_FOLLOWS,
    resources: (directory: string, environment: Environment<"files" | "process" | "host">) => ({
        providers: [localGitProvider(directory, gitStorage, environment)],
        connectors: [LocalGitStorage.connector(directory, environment)],
    }),
} satisfies TestSpaceOptions;
