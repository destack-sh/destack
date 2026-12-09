import { join } from "node:path";
import type { FileSystem } from "@destack/environment";

/** The variable Bun reads the universe's npm address from, as a checkout's bunfig names it. */
export const REGISTRY_VARIABLE = "DESTACK_REGISTRY";

/** The file Bun reads a checkout's settings from. */
const FILE = "bunfig.toml";

/** The address a Destack scope resolves at: the variable, which Bun expands. */
const ADDRESS = `$${REGISTRY_VARIABLE}`;

/** A route's line, its scope captured, as `with` writes it. */
const ROUTE = /^"(@[^"]+)" = \{ url = "\$DESTACK_REGISTRY" \}$/u;

/** The table header of Bun's scoped registries. */
const SCOPES_HEADER = "[install.scopes]";

/** A checkout's bunfig.toml, which routes the Destack scopes to the universe's registry. */
export class Bunfig {
    /** The file's text, empty without a file. */
    readonly text: string;
    /** The Destack scopes it routes to the universe's registry, sorted. */
    readonly scopes: readonly string[];

    /** Take a bunfig's text. */
    constructor(text: string) {
        // keep the text, and read the scopes of its route lines
        this.text = text;
        this.scopes = text
            .split("\n")
            .flatMap((line) => ROUTE.exec(line.trim())?.[1] ?? [])
            .toSorted();
    }

    /** Read a directory's bunfig, empty without one. */
    static async read(directory: string, files: FileSystem): Promise<Bunfig> {
        const path = join(directory, FILE);
        const text = (await files.exists(path)) ? await files.readTextFile(path) : "";

        return new Bunfig(text);
    }

    /** Route exactly these Destack scopes to the universe, keeping every other setting. */
    with(scopes: readonly string[]): Bunfig {
        // keep every line but its routes
        const kept = this.text.split("\n").filter((line) => !ROUTE.test(line.trim()));

        // write one route per scope below the table's header, adding the table for any route
        const routes = [...new Set(scopes)]
            .toSorted()
            .map((scope) => `"${scope}" = { url = "${ADDRESS}" }`);
        const header = kept.findIndex((line) => line.trim() === SCOPES_HEADER);
        const lines =
            header >= 0
                ? kept.toSpliced(header + 1, 0, ...routes)
                : routes.length > 0
                  ? [...kept, "", SCOPES_HEADER, ...routes]
                  : kept;

        return new Bunfig(`${lines.join("\n").trim()}\n`);
    }

    /** Write the bunfig into a directory. */
    async write(directory: string, files: FileSystem): Promise<void> {
        await files.writeTextFile(join(directory, FILE), this.text);
    }
}
