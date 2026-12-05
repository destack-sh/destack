import { join, resolve } from "node:path";
import { type Environment, FileSystemError, type HostCapability } from "@destack/environment";
import { UniverseHome } from "@destack/machine/home";
import { schema } from "@destack/schema";
import { Profile } from "@destack/update/release";
import { CHECKOUT } from "@platform/distribution/checkout";
import type { RegionCode } from "@destack/account/object";
import { PLATFORM, REGIONS } from "../platform/index.ts";

/** The local universe's domain, which resolves to loopback by RFC 6761. */
export const LOCAL_DOMAIN = "destack.localhost";

/** The usage of a local universe's flags. */
export const USAGE =
    "use local <serve|reset|publish|seed|desktop> [--runtime <bun|workerd>] [--universe <name>], a name of a-z, 0-9 and _";

/** The default local universe's universe port, which its other ports follow. */
const UNIVERSE_PORT = 4100;

/** The local universe without `--universe`: database destack_local, target/local. */
const DEFAULT_NAME = "local";

/** A local universe's name, a PostgreSQL identifier's tail and a directory name. */
const NAME = /^[a-z][a-z0-9_]*$/u;

/** The ports between two local universes' universe ports: their five ports, rounded up. */
const PORT_BLOCK = 10;

/** The file in a local universe's directory with the universe port it took at its first open. */
const PORTS_FILE = "ports.json";

/** The file a served stage records its variables in, which `just local cli` reads. */
const VARIABLES_FILE = "variables.env";

/** The ports file: the universe's port, which its other services follow. */
const Ports = schema.object({ universe: schema.number().int().positive() });

/** The runtimes of a local universe's managed machines: Bun, or workerd as production. */
const LOCAL_RUNTIMES = ["bun", "workerd"] as const;

/** Where a local universe's managed machines run. */
export type LocalRuntime = (typeof LOCAL_RUNTIMES)[number];

/** The loopback port each service of a local universe listens on. */
export interface LocalPorts {
    /** The universe's port, which the platform region's managed machine serves. */
    readonly universe: number;
    /** This computer's own machine's port, which the local universe's people use. */
    readonly machine: number;
    /** Each region's managed machine's port, by region code. */
    readonly machines: Readonly<Record<RegionCode, number>>;
    /** The port wrangler serves the universe's Worker on under workerd. */
    readonly worker: number;
    /** The port the local release client's OIDC issuer answers on. */
    readonly publisher: number;
}

/** The loopback ports of local universes. */
export const LocalPorts = {
    /** Lay a local universe's ports out from its universe port, the other services after it. */
    at(universe: number): LocalPorts {
        // serve the platform region at the universe's port, and each other region after it
        const others = REGIONS.filter((region) => region.code !== PLATFORM.regionId);
        const machines: Record<RegionCode, number> = Object.fromEntries([
            [PLATFORM.regionId, universe] as const,
            ...others.map((region, index) => [region.code, universe + 2 + index] as const),
        ]);

        // put the Worker after the regions, and the release client's issuer after it
        const worker = universe + 2 + others.length;

        return { universe, machine: universe + 1, machines, worker, publisher: worker + 1 };
    },
};

/** A local universe's place on this computer: its directory, its ports and its device. */
export class LocalStage {
    /** The universe's name as `--universe` gives it. */
    readonly name: string;
    /** Where the managed machines run. */
    readonly runtime: LocalRuntime;
    /** The directory keeping the universe's history and the managed machines' state. */
    readonly directory: string;
    /** The database keeping the account service's tables. */
    readonly database: string;
    /** The loopback port each of the universe's services listens on. */
    readonly ports: LocalPorts;
    /** The device the universe's machine, desktop app and cli share. */
    readonly home: UniverseHome;

    /** Lay a stage out, its workerd state apart from the Bun state of its name. */
    private constructor(name: string, runtime: LocalRuntime, ports: LocalPorts, user: string) {
        // keep the default Bun universe's device in its own home directory, any other below its directory
        const stored = LocalStage.#stored(name, runtime);
        const directory = resolve(CHECKOUT, "target", stored);
        const profile = new Profile("local");
        const origin = `http://${LOCAL_DOMAIN}:${ports.universe}`;
        this.name = name;
        this.runtime = runtime;
        this.directory = directory;
        this.database = `destack_${stored}`;
        this.ports = ports;
        this.home =
            stored === DEFAULT_NAME
                ? new UniverseHome(profile, origin, user)
                : new UniverseHome(profile, origin, user, resolve(directory, "device"));
    }

    /** Read a stage from `[--runtime <runtime>] [--universe <name>]`, refusing more. */
    static async of(
        arguments_: readonly string[],
        environment: Environment<HostCapability>,
    ): Promise<LocalStage> {
        // read the flags, refusing any word after them
        const { stage, rest } = await LocalStage.read(arguments_, environment);
        if (rest.length > 0) {
            throw new Error(USAGE);
        }

        return stage;
    }

    /** Read a stage from its leading flags, answering the words after them. */
    static async read(
        arguments_: readonly string[],
        environment: Environment<HostCapability>,
    ): Promise<{ readonly stage: LocalStage; readonly rest: readonly string[] }> {
        // read each leading flag and its value, refusing a flag given twice or without a value
        const flags = new Map<string, string>();
        let index = 0;
        for (
            let flag = arguments_[index];
            flag === "--runtime" || flag === "--universe";
            flag = arguments_[index]
        ) {
            const value = arguments_[index + 1];
            if (value === undefined || flags.has(flag)) {
                throw new Error(USAGE);
            }
            flags.set(flag, value);
            index += 2;
        }

        // refuse a runtime or a name outside their sets
        const runtime = LOCAL_RUNTIMES.find((known) => known === (flags.get("--runtime") ?? "bun"));
        const name = flags.get("--universe") ?? DEFAULT_NAME;
        if (runtime === undefined || !NAME.test(name)) {
            throw new Error(USAGE);
        }

        // lay it out from its universe's port
        const port = await LocalStage.#port(name, runtime, environment);
        const stage = new LocalStage(name, runtime, LocalPorts.at(port), environment.host.home);

        return { stage, rest: arguments_.slice(index) };
    }

    /** The flags that select the stage, empty for the default Bun universe. */
    get flags(): string {
        const runtime = this.runtime === "bun" ? "" : ` --runtime ${this.runtime}`;
        const name = this.name === DEFAULT_NAME ? "" : ` --universe ${this.name}`;

        return `${runtime}${name}`;
    }

    /** The directory of the distribution the universe's machines ship. */
    get distribution(): string {
        return join(this.directory, "distribution");
    }

    /** The file the universe's printed mail is kept in, which sign-ins read their codes from. */
    get mail(): string {
        return join(this.directory, "mail.txt");
    }

    /** The variables that put the desktop app and the cli on the universe's device and origin. */
    get variables(): Record<string, string> {
        return {
            DESTACK_PROFILE: this.home.profile.name,
            DESTACK_UNIVERSE_ORIGIN: this.home.universe,
            ...(this.home.isCustom ? { DESTACK_DIRECTORY: this.home.directory } : {}),
            DESTACK_DISTRIBUTION: this.distribution,
        };
    }

    /** Record the stage's variables as `KEY=value` lines for the cli runs of `just local cli`. */
    async record(environment: Environment<"files">): Promise<void> {
        const lines = Object.entries(this.variables).map(([key, value]) => `${key}=${value}\n`);
        await environment.files.mkdir(this.directory, { recursive: true });
        await environment.files.writeTextFile(join(this.directory, VARIABLES_FILE), lines.join(""));
    }

    /** Read the universe port a stage took at its first open, else take its block. */
    static async #port(
        name: string,
        runtime: LocalRuntime,
        environment: Environment<HostCapability>,
    ): Promise<number> {
        // read the port the universe took before
        const { files } = environment;
        const target = resolve(CHECKOUT, "target");
        const directory = resolve(target, LocalStage.#stored(name, runtime));
        const recorded = await LocalStage.#recorded(directory, environment);
        if (recorded !== undefined) {
            return recorded;
        }

        // take the default port for the default universe, else the first block no other holds
        await files.mkdir(target, { recursive: true });
        const taken = new Set<number>();
        for (const entry of await files.readDirectory(target)) {
            const other = await LocalStage.#recorded(resolve(target, entry.name), environment);
            if (other !== undefined) {
                taken.add(other);
            }
        }
        let port = UNIVERSE_PORT;
        if (name !== DEFAULT_NAME) {
            port += PORT_BLOCK;
            while (taken.has(port)) {
                port += PORT_BLOCK;
            }
        }

        // record it for the universe's later opens
        await files.mkdir(directory, { recursive: true });
        await files.writeTextFile(
            resolve(directory, PORTS_FILE),
            JSON.stringify({ universe: port }),
        );

        return port;
    }

    /** Read the universe port a stage recorded, absent before its first open. */
    static async #recorded(
        directory: string,
        environment: Environment<HostCapability>,
    ): Promise<number | undefined> {
        const text = await environment.files
            .readTextFile(resolve(directory, PORTS_FILE))
            .catch((error: unknown) => {
                if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                    return undefined;
                }
                throw error;
            });

        return text === undefined ? undefined : Ports.parse(JSON.parse(text)).universe;
    }

    /** Join a stage's directory and database suffix: its name, and its runtime unless Bun. */
    static #stored(name: string, runtime: LocalRuntime): string {
        return runtime === "bun" ? name : `${name}_${runtime}`;
    }
}
