/** The stack lines a recorded site keeps, below the wait itself. */
const SITE_LINES = 6;

/** The stack lines above a site: the error's message and the frame of `begin`. */
const SKIPPED_LINES = 2;

/** The sites of the waits each abort reason ended, recorded once enabled, as tests do. */
export class AbortTrace {
    /** The recorded sites by reason, absent until enabled. */
    #sites: WeakMap<object, string[]> | undefined;

    /** Record the sites of the waits each abort ends, and of each abort, from now on. */
    enable(): void {
        // record once
        if (this.#sites !== undefined) {
            return;
        }
        this.#sites = new WeakMap();

        // show where each abort happened in its reason's stack
        const mark = (reason: unknown) => this.#mark(reason, "aborted at", this.begin());
        const { prototype } = AbortController;
        // oxlint-disable-next-line typescript/unbound-method -- the wrapper calls it on each controller
        const { abort } = prototype;
        prototype.abort = function (this: AbortController, reason?: unknown) {
            const isFirst = !this.signal.aborted;
            abort.call(this, reason);
            if (isFirst) {
                mark(this.signal.reason);
            }
        };

        // show where an abort reason is reported as a failure
        const report = globalThis.reportError;
        globalThis.reportError = (error: unknown) => {
            this.#mark(error, "reported at", this.begin());
            report(error);
        };
    }

    /** Read where a wait begins, absent while disabled. */
    begin(): string | undefined {
        if (this.#sites === undefined) {
            return undefined;
        }
        const lines = new Error("wait").stack?.split("\n") ?? [];

        return lines
            .slice(SKIPPED_LINES, SKIPPED_LINES + SITE_LINES)
            .map((line) => line.trim())
            .join("\n");
    }

    /** Record a wait's site under the reason that ended it. */
    end(reason: unknown, site: string | undefined): void {
        if (this.#sites === undefined || site === undefined) {
            return;
        }
        if (typeof reason !== "object" || reason === null) {
            return;
        }
        const sites = this.#sites.get(reason) ?? [];
        sites.push(site);
        this.#sites.set(reason, sites);

        // show the sites in the reason's stack
        this.#mark(reason, "ended waits begun at", sites.join("\n--\n"));
    }

    /** Replace a section of a reason's stack under a heading. */
    #mark(reason: unknown, heading: string, section: string | undefined): void {
        if (typeof reason !== "object" || reason === null || section === undefined) {
            return;
        }
        const stack = "stack" in reason && typeof reason.stack === "string" ? reason.stack : "";
        const [kept = ""] = stack.split(`\n${heading}:\n`);
        Object.defineProperty(reason, "stack", {
            value: `${kept}\n${heading}:\n${section}`,
            configurable: true,
            writable: true,
        });
    }

    /** Throw an aborted signal's reason, recording the wait's site under it. */
    throwIfAborted(signal: AbortSignal, site: string | undefined): void {
        if (signal.aborted) {
            this.end(signal.reason, site);
        }
        signal.throwIfAborted();
    }
}

// NOTE #Architecture: global by design, as every wait in the process records into it
/** The process's trace of the waits that aborts end, enabled by the test setup. */
export const abortTrace = new AbortTrace();
