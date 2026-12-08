import { join } from "node:path";
import { Diagnostic } from "@destack/check/diagnostic";
import type { Toolchain } from "@destack/check/toolchain";
import type { Environment } from "@destack/environment";
import type { BuildReader } from "@destack/package/manifest";
import { canonicalize, Digest, present, schema } from "@destack/schema";
import { BuildError } from "../error/index.ts";
import type { BuildStore } from "../store/store.ts";
import type { Bundle } from "./bundle.ts";

/** The format of a cached check, bumped when the checked project's layout changes. */
const COMPATIBILITY_FORMAT = 1;

/** The directory of the app's files in a checked project. */
const APP_DIRECTORY = "app";

/** The directory of the packages an app runs with in a checked project. */
const PACKAGES_DIRECTORY = "node_modules";

/** The file declaring the packages without types in a checked project. */
const AMBIENT_FILE = "ambient.d.ts";

/** The path of a TypeScript module or declaration file. */
const TYPESCRIPT_FILE = /\.[cm]?tsx?$/u;

/** The path of a declaration file. */
const DECLARATION_FILE = /\.d\.[cm]?ts$/u;

/** The compiler options of a checked project: the strict ones every Destack package builds with. */
const COMPILER_OPTIONS = {
    target: "ESNext",
    module: "Preserve",
    moduleResolution: "Bundler",
    allowImportingTsExtensions: true,
    noEmit: true,
    skipLibCheck: true,
    strict: true,
    types: [],
};

/** The diagnostics a cached check stores. */
const Diagnostics = schema.array(Diagnostic);

/** Check an app's image against a platform's bundle. */
export type CompatibilityCheck = (app: Digest, platform: Bundle) => Promise<Compatibility>;

/** Whether an app's source compiles against the declarations a platform's packages ship. */
export class Compatibility {
    /** The app's image. */
    readonly app: Digest;
    /** The platform's bundle. */
    readonly platform: Digest;
    /** What TypeScript reports in the app's files, with paths below the app's build. */
    readonly diagnostics: readonly Diagnostic[];

    /** Make a check's result of its diagnostics. */
    private constructor(app: Digest, platform: Digest, diagnostics: readonly Diagnostic[]) {
        this.app = app;
        this.platform = platform;
        this.diagnostics = diagnostics;
    }

    /** Whether the app's source compiles against the platform. */
    get isCompatible(): boolean {
        return this.diagnostics.length === 0;
    }

    /** Typecheck an app's source against a platform's declarations, once per pair in a store. */
    static async check(
        app: Digest,
        platform: Bundle,
        store: BuildStore,
        toolchain: Toolchain,
        environment: Environment<"files" | "process">,
    ): Promise<Compatibility> {
        // read a pair checked before
        const { crypto } = store.environment;
        const pair = { format: COMPATIBILITY_FORMAT, app, platform: platform.digest };
        const key = await Digest.of(canonicalize({ compatibility: pair }), crypto);
        const cached = await store.cache.read(key);
        if (cached !== undefined) {
            const diagnostics = Diagnostics.parse(JSON.parse(new TextDecoder().decode(cached)));

            return new Compatibility(app, platform.digest, diagnostics);
        }

        // write the app over its dependencies, then typecheck it
        const { files } = environment;
        const directory = await files.makeTemporaryDirectory("destack-compatibility-");
        try {
            await Compatibility.#write(directory, app, platform, store, environment);
            const reported = await toolchain.typecheck(directory, environment);

            // refuse a compiler failure, which reports outside the app and its packages
            const prefix = `${APP_DIRECTORY}/`;
            const failure = reported.find(
                (each) =>
                    !each.filename.startsWith(prefix) &&
                    !each.filename.startsWith(`${PACKAGES_DIRECTORY}/`),
            );
            if (failure !== undefined) {
                throw BuildError.of(
                    "COMPILER_BROKEN",
                    `check of image '${app}' against platform '${platform.digest}' is broken: ${failure.message}`,
                );
            }

            // report the app's files alone, with paths below its build
            const diagnostics = reported
                .filter((each) => each.filename.startsWith(prefix))
                .map((each) => ({ ...each, filename: each.filename.slice(prefix.length) }));
            await store.cache.write(key, new TextEncoder().encode(canonicalize(diagnostics)));

            return new Compatibility(app, platform.digest, diagnostics);
        } finally {
            await files.remove(directory, { recursive: true });
        }
    }

    /** Write an app's project: its source, and each package it runs with by name. */
    static async #write(
        directory: string,
        app: Digest,
        platform: Bundle,
        store: BuildStore,
        environment: Environment<"files">,
    ): Promise<void> {
        // read the builds the app runs with, and the platform's by name
        const image = await store.image(app);
        const recorded = await store.entriesOf(image);
        const shipped = new Map<string, Digest>();
        for (const digest of platform.images) {
            const entries = await store.entriesOf(await store.image(digest));
            for (const [name, release] of Object.entries(entries)) {
                shipped.set(name, release.manifest);
            }
        }

        // write the app's own source
        const root = await store.contents(image.root);
        await Compatibility.#copy(
            root,
            TYPESCRIPT_FILE,
            join(directory, APP_DIRECTORY),
            environment,
        );

        // write each package the app runs with, listing the ones without types
        const untyped: string[] = [];
        const packages = Object.entries(recorded).filter(
            ([, release]) => release.manifest !== image.root,
        );
        for (const [name, release] of packages) {
            // take the platform's declarations where its build ships them
            const target = join(directory, PACKAGES_DIRECTORY, name);
            const released = shipped.get(name);
            const declared =
                released === undefined
                    ? 0
                    : await Compatibility.#copy(
                          await store.contents(released),
                          DECLARATION_FILE,
                          target,
                          environment,
                      );

            // else take the modules of the build the app recorded
            const typed =
                declared > 0
                    ? declared
                    : await Compatibility.#copy(
                          await store.contents(release.manifest),
                          TYPESCRIPT_FILE,
                          target,
                          environment,
                      );
            if (typed === 0) {
                untyped.push(name);
            }
        }

        // declare the packages without types, and the project
        const ambient = untyped.map(
            (name) => `declare module "${name}";\ndeclare module "${name}/*";\n`,
        );
        await environment.files.writeTextFile(join(directory, AMBIENT_FILE), ambient.join(""));
        const project = {
            compilerOptions: COMPILER_OPTIONS,
            include: [APP_DIRECTORY, AMBIENT_FILE],
        };
        await environment.files.writeTextFile(
            join(directory, "tsconfig.json"),
            JSON.stringify(project),
        );
    }

    /** Copy a build's package.json and its files matching a pattern, counting the matches. */
    static async #copy(
        build: BuildReader,
        pattern: RegExp,
        target: string,
        environment: Environment<"files">,
    ): Promise<number> {
        // list the matching files, none for a build without any
        const listed = await build.files();
        const matching = listed.filter((file) => pattern.test(file.path));
        if (matching.length === 0) {
            return 0;
        }

        // write them beside the package.json resolving them
        const manifest = present(
            listed.find((file) => file.path === "package.json"),
            `package.json of build '${await build.digest()}'`,
        );
        for (const file of [manifest, ...matching]) {
            const path = join(target, file.path);
            await environment.files.mkdir(join(path, ".."), { recursive: true });
            await environment.files.writeFile(path, await build.load(file.path));
        }

        return matching.length;
    }
}
