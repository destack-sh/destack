import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Environment, Host } from "@destack/environment";
import type { Version } from "@destack/schema";
import { runBun, type ToolResult } from "../check/tool.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";

/** A plain TypeScript diagnostic line. */
const TYPESCRIPT_DIAGNOSTIC = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/u;

/** The compilers and lint rules on disk: a checked-out toolchain, or a workspace's packages. */
export class Toolchain {
    /** The toolchain's directory, absent in a workspace, whose packages resolve from source. */
    readonly directory: string | undefined;
    /** The version its compilers stamp builds with, absent for the starting process's own. */
    readonly version: Version | undefined;

    /** Read the tools from a directory, or from the source tree when absent, at a version. */
    private constructor(directory: string | undefined, version: Version | undefined) {
        this.directory = directory;
        this.version = version;
    }

    /** Read the tools a workspace installed, at a version, else the starting process's. */
    static workspace(version?: Version): Toolchain {
        return new Toolchain(undefined, version);
    }

    /** Read the tools of a toolchain directory, at a version, else the starting process's. */
    static at(directory: string, version?: Version): Toolchain {
        return new Toolchain(directory, version);
    }

    /** Read the directory of this package, whose dependencies are the checking tools. */
    static packageDirectory(): string {
        return fileURLToPath(new URL("../..", import.meta.url));
    }

    /** Read the suffix of a platform's native addon packages. */
    static platform(host: Host): string {
        const { os, architecture } = host;

        return `${os}-${architecture}${os === "linux" ? "-gnu" : ""}`;
    }

    /** Find an installed package among the toolchain's, else from a package's own directory. */
    locate(chain: readonly string[], from: string): string {
        // find the last package among the toolchain's, else each package from the one before
        const names = this.directory === undefined ? chain : chain.slice(-1);
        let directory = this.directory ?? from;
        for (const name of names) {
            const require = createRequire(join(directory, "package.json"));
            directory = dirname(require.resolve(`${name}/package.json`));
        }

        return directory;
    }

    /** Find the module with this package's lint rules: the toolchain's bundle, or the source. */
    lint(): string {
        return this.directory === undefined
            ? fileURLToPath(new URL("../lint/index.ts", import.meta.url))
            : join(this.directory, "lint.js");
    }

    /** Typecheck the project of a directory's tsconfig.json, reading TypeScript's diagnostics. */
    async typecheck(directory: string, environment: Environment<"process">): Promise<Diagnostic[]> {
        const result = await runBun(
            ["check", "--no-script", "--project", "tsconfig.json", "--no-pretty"],
            "bun check",
            directory,
            environment,
        );

        return Toolchain.diagnostics(result, directory);
    }

    /** Read TypeScript's output as diagnostics. */
    static diagnostics(result: ToolResult, directory: string): Diagnostic[] {
        // report nothing for a clean program
        if (result.code === 0) {
            return [];
        }

        // read each diagnostic line
        const read = result.stdout.split("\n").flatMap((line): Diagnostic[] => {
            const [, filename, lineNumber, column, severity, code, message] =
                TYPESCRIPT_DIAGNOSTIC.exec(line.trim()) ?? [];
            if (filename === undefined || message === undefined) {
                return [];
            }

            return [
                {
                    code: code ?? "typescript",
                    message,
                    severity: severity === "warning" ? "warning" : "error",
                    filename,
                    labels: [
                        {
                            span: {
                                offset: 0,
                                length: 0,
                                line: Number(lineNumber),
                                column: Number(column),
                            },
                        },
                    ],
                },
            ];
        });

        return read.length > 0
            ? read
            : [
                  {
                      code: "typescript",
                      message: `typecheck failed in '${directory}': ${(result.stderr || result.stdout).trim()}`,
                      severity: "error",
                      filename: "tsconfig.json",
                      labels: [],
                  },
              ];
    }
}
