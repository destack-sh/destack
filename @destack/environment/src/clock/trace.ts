/** The stack lines a recorded site keeps, below the wait itself. */
const SITE_LINES = 6;

/** The stack lines above a site: the error's message and the frame of `begin`. */
const SKIPPED_LINES = 2;

/** A reason's stack as first read, and the sites shown below it by heading, in marking order. */
interface AbortStack {
    /** The reason's own stack. */
    readonly stack: string;
    /** The sites under each heading. */
    readonly sections: Map<string, Error[]>;
}

/** A wait that has not settled. */
interface OpenWait {
    /** What it began in, such as a test. */
    readonly owner: object | undefined;
    /** Where it began. */
    readonly site: Error;
    /** When it began, in milliseconds of `performance.now`. */
    readonly startedAt: number;
}

/** The sites of open waits and of those each abort reason ended, recorded once enabled. */
export class AbortTrace {
    /** The waits that have not settled, in the order they began. */
    readonly #waits = new Set<OpenWait>();
    /** Read what a wait begins in. */
    #owner: () => object | undefined = () => undefined;
    /** The stacks of the reasons marked so far, absent until enabled. */
    #stacks: WeakMap<object, AbortStack> | undefined;

    /** Record the sites of the waits each abort ends, and of each abort, from now on. */
    enable(owner?: () => object | undefined): void {
        // read the owner of each wait
        this.#owner = owner ?? this.#owner;

        // record once
        if (this.#stacks !== undefined) {
            return;
        }
        this.#stacks = new WeakMap();

        // show where each abort happened in its reason's stack
        const mark = (reason: unknown) => this.#mark(reason, "aborted at", this.begin(), false);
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
            this.#mark(error, "reported at", this.begin(), false);
            report(error);
        };
    }

    /** Capture where a wait begins, its stack formatted only once shown, absent while disabled. */
    begin(): Error | undefined {
        return this.#stacks === undefined ? undefined : new Error("wait");
    }

    /** Record a wait as open, returning what closes it once it settles. */
    open(site: Error | undefined): () => void {
        // skip while disabled
        if (site === undefined) {
            return () => {};
        }
        const wait = { owner: this.#owner(), site, startedAt: performance.now() };
        this.#waits.add(wait);

        return () => void this.#waits.delete(wait);
    }

    /** Describe the longest open waits of an owner, one per site. */
    describe(owner: object, count: number): string {
        // count the owner's waits of each site under its longest
        const now = performance.now();
        const sites = new Map<string, { readonly milliseconds: number; count: number }>();
        for (const wait of this.#waits) {
            if (wait.owner === owner) {
                const text = AbortTrace.format(wait.site);
                const milliseconds = Math.round(now - wait.startedAt);
                const shown = sites.get(text) ?? { milliseconds, count: 0 };
                shown.count += 1;
                sites.set(text, shown);
            }
        }

        return [...sites]
            .slice(0, count)
            .map(([text, wait]) => `${wait.count} open for ${wait.milliseconds} ms:\n${text}`)
            .join("\n--\n");
    }

    /** Record a wait's site under the reason that ended it. */
    end(reason: unknown, site: Error | undefined): void {
        this.#mark(reason, "ended waits begun at", site, true);
    }

    /** Record where a timeout signal was created, under the reason it aborted with. */
    create(reason: unknown, site: Error | undefined): void {
        this.#mark(reason, "timed out a signal created at", site, false);
    }

    /** Throw an aborted signal's reason, recording the wait's site under it. */
    throwIfAborted(signal: AbortSignal, site: Error | undefined): void {
        if (signal.aborted) {
            this.end(signal.reason, site);
        }
        signal.throwIfAborted();
    }

    /** Format a site as the stack lines below the wait itself. */
    static format(site: Error): string {
        const lines = site.stack?.split("\n") ?? [];

        return lines
            .slice(SKIPPED_LINES, SKIPPED_LINES + SITE_LINES)
            .map((line) => line.trim())
            .join("\n");
    }

    /** Show a site under a heading of a reason's stack, added to its sites or replacing them. */
    #mark(reason: unknown, heading: string, site: Error | undefined, isAdded: boolean): void {
        // skip while disabled, and reasons without a stack
        if (this.#stacks === undefined || site === undefined) {
            return;
        }
        if (typeof reason !== "object" || reason === null) {
            return;
        }

        // read the reason's stack once
        const marked = this.#stacks.get(reason) ?? AbortTrace.#open(reason);
        this.#stacks.set(reason, marked);

        // add the site to its section, or replace the section's sites
        const sites = isAdded ? (marked.sections.get(heading) ?? []) : [];
        sites.push(site);
        marked.sections.set(heading, sites);
    }

    /** Read a reason's own stack, and show its sections below it whenever its stack is read. */
    static #open(reason: object): AbortStack {
        // read the stack the reason has
        const stack = "stack" in reason && typeof reason.stack === "string" ? reason.stack : "";
        const marked: AbortStack = { stack, sections: new Map() };

        // format the sections on read, replace the stack on write
        Object.defineProperty(reason, "stack", {
            get: () => {
                const sections = [...marked.sections].map(([heading, sites]) => {
                    const formatted = sites.map((site) => AbortTrace.format(site));

                    return `\n${heading}:\n${formatted.join("\n--\n")}`;
                });

                return marked.stack + sections.join("");
            },
            set: (value: unknown) => {
                Object.defineProperty(reason, "stack", {
                    value,
                    configurable: true,
                    writable: true,
                });
            },
            configurable: true,
        });

        return marked;
    }
}

// NOTE #Architecture: global by design, as every wait in the process records into it
/** The process's trace of the waits that aborts end, enabled by the test setup. */
export const abortTrace = new AbortTrace();
