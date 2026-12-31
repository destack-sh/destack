/** Why a worker failed, without a message where its module did not load. */
export interface WorkerFailure {
    /** The message of the uncaught error. */
    readonly message?: string;
}

/** The events a worker sends its parent: its messages, and its failure to load or run. */
export interface WorkerEventMap {
    /** A message the worker sent. */
    readonly message: MessageEvent;
    /** The worker's failure to load or run, as the platform's `ErrorEvent` has it. */
    readonly error: WorkerFailure;
}

/** A running worker thread, as the platform's `Worker` has it. */
export interface WorkerThread {
    /** Send the worker a message. */
    readonly postMessage: (message: unknown) => void;
    /** Take each event of a type the worker sends. */
    readonly addEventListener: <Type extends keyof WorkerEventMap>(
        type: Type,
        listener: (event: WorkerEventMap[Type]) => void,
    ) => void;
    /** Stop the worker at once. */
    readonly terminate: () => void;
}

/** The failures of workers. */
export const WorkerFailure = {
    /** Wait for the first failure of a worker. */
    of(thread: WorkerThread): Promise<WorkerFailure> {
        const first = Promise.withResolvers<WorkerFailure>();
        thread.addEventListener("error", first.resolve);

        return first.promise;
    },
};

/** A constructor of module workers, as the platform's `Worker` has it. */
export type WorkerConstructor = new (
    url: URL,
    options: { readonly type: "module"; readonly name?: string },
) => WorkerThread;

/** The host of worker threads, handing its worker constructor to the code starting one. */
export interface WorkerHost {
    /** Start a worker as `new Worker(new URL(module, import.meta.url))`, which builds bundle. */
    readonly start: (create: (Worker: WorkerConstructor) => WorkerThread) => WorkerThread;
}

/** Worker hosts. */
export const WorkerHost = {
    /** The platform's module workers. */
    system: { start: (create) => create(Worker) } satisfies WorkerHost,
};
