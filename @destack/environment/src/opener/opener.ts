import type { OperatingSystem } from "../host/host.ts";
import { ProcessError } from "../process/error.ts";
import type { Process } from "../process/process.ts";

/** The command that opens a URL in the default application on each operating system. */
const OPENERS: Readonly<Record<OperatingSystem, readonly string[]>> = {
    darwin: ["/usr/bin/open"],
    linux: ["xdg-open"],
    win32: ["rundll32.exe", "url.dll,FileProtocolHandler"],
};

/** The variable with the executable that opens URLs in place of the operating system's command. */
const BROWSER = "BROWSER";

/** The person's default applications on the machine, which open URLs. */
export interface Opener {
    /** Open a URL in its default application, a web URL in the person's browser. */
    readonly openUrl: (url: string) => Promise<void>;
    /** Open URLs from another process, such as the caller of a forwarded command. */
    readonly from: (process: Pick<Process, "spawn" | "variables">) => Opener;
}

/** The opener of a host process, running $BROWSER or its operating system's opening command. */
export class ProcessOpener implements Opener {
    /** The process spawning the command, with its variables. */
    readonly #process: Pick<Process, "spawn" | "variables">;
    /** The operating system whose command opens URLs. */
    readonly #os: OperatingSystem;

    /** Open URLs with $BROWSER or an operating system's command, run as a child of a process. */
    constructor(process: Pick<Process, "spawn" | "variables">, os: OperatingSystem) {
        this.#process = process;
        this.#os = os;
    }

    /** Open URLs from another process on the same operating system. */
    from(process: Pick<Process, "spawn" | "variables">): Opener {
        return new ProcessOpener(process, this.#os);
    }

    /** Open a URL in its default application, refusing a failed command. */
    async openUrl(url: string): Promise<void> {
        // read the person's browser, else the operating system's command
        const browser = this.#process.variables[BROWSER] ?? "";
        const command = browser === "" ? OPENERS[this.#os] : [browser];

        // run it with the URL
        const child = this.#process.spawn([...command, url], {
            stdin: "ignore",
            stdout: "ignore",
            stderr: "inherit",
        });

        // refuse a failed command
        const code = await child.exited;
        if (code !== 0) {
            throw ProcessError.of(
                "PROCESS_BROKEN",
                `the opener exited with code ${code} for '${url}'`,
            );
        }
    }
}

/** The openers of a simulation's nodes, each recording the URLs it opened, in order. */
export class SimulatedOpener {
    /** The URLs each node opened, by node. */
    readonly #opened = new Map<string, string[]>();

    /** Give a node its opener, recording each URL it opens. */
    of(node: string): Opener {
        const opener: Opener = {
            openUrl: async (url) => {
                const opened = this.#opened.get(node) ?? [];
                opened.push(url);
                this.#opened.set(node, opened);
            },
            from: () => opener,
        };

        return opener;
    }

    /** List the URLs a node opened, in order. */
    opened(node: string): readonly string[] {
        return this.#opened.get(node) ?? [];
    }
}
