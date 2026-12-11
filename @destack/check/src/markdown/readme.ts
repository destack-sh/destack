import { join } from "node:path";
import type { Environment } from "@destack/environment";
import { API, SymbolFlags } from "typescript/unstable/async";
import { readDefinition } from "../check/configuration.ts";
import { type ToolResult, runBun } from "../check/tool.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { CheckError } from "../error/index.ts";
import { Toolchain } from "../toolchain/index.ts";
import { Workspace } from "../workspace/index.ts";
import { classifyLines } from "./markdown.ts";

/** The directory a package's README listings are compiled in, with their own tsconfig. */
export const README_DIRECTORY = "node_modules/.cache/destack/readme";

/** The directory a package's README names resolve in, beside the workspace's exports. */
export const README_NAMES_DIRECTORY = "node_modules/.cache/destack/readme-names";

/** A code name without members: a type, a constant, or a function written as a signature. */
const CODE_NAME =
    /(?<![\w$.-])(?:[A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*(?![\w$-])|[A-Z][A-Z0-9]*_[A-Z0-9_]+|[a-z][A-Za-z0-9]*(?=\((?:\s*(?:\.\.\.)?[A-Za-z_$][\w$]*\s*(?:,\s*(?:\.\.\.)?[A-Za-z_$][\w$]*\s*)*)?\)))/gu;

/** An identifier of a listing. */
const IDENTIFIER = /[A-Za-z_$][\w$]*/gu;

/** A fenced TypeScript listing: its language and its body. */
const LISTING = /^```(ts|tsx)(?: no_run)?\n([\s\S]*?)^```$/gmu;

/** A README's TypeScript listing: its language and its body. */
export interface ReadmeListing {
    /** The listing's language, `ts` or `tsx`. */
    readonly language: "ts" | "tsx";
    /** The listing's code. */
    readonly body: string;
}

/** A code name in a README's prose, and its line. */
export interface ReadmeName {
    /** The name. */
    readonly name: string;
    /** The zero-based line. */
    readonly line: number;
}

/** A package README's TypeScript listings, each compiled as a module of its own. */
export const Readme = {
    /** Read a README's TypeScript listings in order. */
    listings(markdown: string): ReadmeListing[] {
        return [...markdown.matchAll(LISTING)].map(([, language, body = ""]) => ({
            language: language === "tsx" ? "tsx" : "ts",
            body,
        }));
    },

    /** Read the code names in backticks outside the comparison that no listing has. */
    names(markdown: string): ReadmeName[] {
        // read the identifiers of the listings, which compile on their own
        const listed = new Set(
            Readme.listings(markdown).flatMap((listing) => listing.body.match(IDENTIFIER) ?? []),
        );

        // read the prose lines of each section but the comparison
        let section = "";
        const lines = classifyLines(markdown).flatMap(({ text, region }, line) => {
            section = text.startsWith("## ") ? text.slice(3).trim() : section;

            return region === "prose" && section !== "Comparison" ? [{ text, line }] : [];
        });

        // read the code names in backticks, leaving out keys such as Control+r and string text
        return lines.flatMap(({ text, line }) =>
            [...text.matchAll(/`([^`]+)`/gu)]
                .map(([, span = ""]) => span)
                .filter((span) => !span.includes("+"))
                .flatMap((span) => [
                    ...span.replaceAll(/"[^"]*"|'[^']*'/gu, "").matchAll(CODE_NAME),
                ])
                .map(([name]) => ({ name, line }))
                .filter(({ name }) => !listed.has(name)),
        );
    },

    /** Find the code names of a package's README that no export of its workspace or global has. */
    async resolve(directory: string, environment: Environment<"files">): Promise<Diagnostic[]> {
        // read the README's code names, none without a README
        const { files } = environment;
        const source = join(directory, "README.md");
        const names = (await files.exists(source))
            ? Readme.names(await files.readTextFile(source))
            : [];
        if (names.length === 0) {
            return [];
        }

        // list the module of each export of the workspace's packages
        const workspace = await Workspace.read(directory, files);
        if (workspace === undefined) {
            throw CheckError.of(
                "CONFIGURATION_INVALID",
                `package '${directory}' is invalid: missing workspace`,
            );
        }
        const modules = await workspace.exports(files);

        // import each module as a namespace, with JSX on so .tsx modules load
        const folder = join(directory, README_NAMES_DIRECTORY);
        const file = join(folder, "names.ts");
        const imports = modules.map(
            (module, position) =>
                `import type * as module${position} from ${JSON.stringify(module)};`,
        );
        const program = `${imports.join("\n")}\nexport {};\n`;
        const configuration = {
            extends: "../../../../tsconfig.json",
            compilerOptions: { jsx: "preserve" },
            include: [],
            files: ["names.ts"],
        };
        await files.mkdir(folder, { recursive: true });
        await files.writeTextFile(file, program);
        await files.writeTextFile(join(folder, "tsconfig.json"), JSON.stringify(configuration));

        // open the program in TypeScript, closing it once read
        const api = new API({ cwd: directory });
        try {
            // read the exports of each module, refusing one that does not load
            const snapshot = await api.updateSnapshot({
                openProjects: [join(folder, "tsconfig.json")],
            });
            const [project] = snapshot.getProjects();
            if (project === undefined) {
                throw CheckError.of(
                    "CONFIGURATION_INVALID",
                    `program '${file}' is invalid: missing`,
                );
            }
            const { checker } = project;
            const positions = imports.map(
                (_, position) =>
                    program.indexOf(`* as module${position} from`) +
                    `* as module${position} from "`.length,
            );
            const symbols = await checker.getSymbolAtPosition(file, positions);
            const known = new Set<string>();
            for (const [position, symbol] of symbols.entries()) {
                if (symbol === undefined) {
                    throw CheckError.of(
                        "CONFIGURATION_INVALID",
                        `module '${modules[position]}' is invalid: it does not load`,
                    );
                }
                for (const { name } of await checker.getExportsOfModule(symbol)) {
                    known.add(name);
                }
            }

            // report each name that no export or global has
            const at = { document: file, position: program.length };
            const meaning = SymbolFlags.Value | SymbolFlags.Type | SymbolFlags.Namespace;
            const missing: Diagnostic[] = [];
            for (const { name, line } of names) {
                const isGlobal =
                    !known.has(name) &&
                    (await checker.resolveName(name, meaning, at, false)) !== undefined;
                if (!known.has(name) && !isGlobal) {
                    missing.push({
                        code: "markdown(readme-name)",
                        message: `name '${name}' is missing: no export, global or listing has it`,
                        severity: "error",
                        filename: "README.md",
                        labels: [{ span: { offset: 0, length: 0, line: line + 1, column: 1 } }],
                    });
                }
            }

            return missing;
        } finally {
            await api.close();
        }
    },

    /** Typecheck a package's README listings in their own program, none for an app without one. */
    async check(
        directory: string,
        toolchain: Toolchain,
        environment: Environment<"files" | "process">,
    ): Promise<ToolResult> {
        // read the README, which every library has and an app may leave out
        const { files } = environment;
        const source = join(directory, "README.md");
        const isApp = (await readDefinition(directory, files))?.role === "app";
        const isWritten = await files.exists(source);
        if (!isWritten && isApp) {
            return { code: 0, stdout: "", stderr: "" };
        } else if (!isWritten) {
            throw CheckError.of(
                "CONFIGURATION_INVALID",
                `package '${directory}' is invalid: missing README.md`,
            );
        }

        // write each listing as a module of its own, replacing the last run's
        const folder = join(directory, README_DIRECTORY);
        const listings = Readme.listings(await files.readTextFile(source));
        await files.remove(folder, { recursive: true, force: true });
        await files.mkdir(folder, { recursive: true });
        const names = listings.map((listing, position) => `${position + 1}.${listing.language}`);
        for (const [position, listing] of listings.entries()) {
            await files.writeTextFile(
                join(folder, names[position] ?? ""),
                `${listing.body}export {};\n`,
            );
        }

        // pass a README without listings, which leaves nothing to compile
        if (names.length === 0) {
            return { code: 0, stdout: "", stderr: "" };
        }

        // compile them alone on the package's tsconfig, as rustdoc compiles doc listings apart from the crate
        const configuration = {
            extends: "../../../../tsconfig.json",
            include: [],
            files: names,
        };
        await files.writeTextFile(join(folder, "tsconfig.json"), JSON.stringify(configuration));

        return await runBun(
            [
                "check",
                "--no-script",
                "--project",
                folder,
                "--no-pretty",
                "--no-follow-imports",
                ...names.map((name) => join(folder, name)),
            ],
            "bun check",
            directory,
            environment,
        );
    },
};
