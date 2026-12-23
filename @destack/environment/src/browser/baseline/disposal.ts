import type { NativeVersions, Shim } from "./shim.ts";

/** The browsers shipping explicit resource management, per browser-compat-data. */
const NATIVE: NativeVersions = { chrome: 134, edge: 134, firefox: 141 };

/** The symbol of a synchronous disposal, the registered one where a browser lacks it. */
const DISPOSE: typeof Symbol.dispose = Symbol.dispose ?? Symbol.for("Symbol.dispose");

/** The symbol of an asynchronous disposal, the registered one where a browser lacks it. */
const ASYNC_DISPOSE: typeof Symbol.asyncDispose =
    Symbol.asyncDispose ?? Symbol.for("Symbol.asyncDispose");

/** An error thrown while disposing after another, as the built-in `SuppressedError`. */
class Suppression extends Error {
    /** The later error. */
    readonly error: unknown;
    /** The earlier error it suppressed. */
    readonly suppressed: unknown;

    /** Take the later error, the earlier one and a message. */
    constructor(error?: unknown, suppressed?: unknown, message?: string) {
        // name it as the built-in
        super(message);
        this.name = "SuppressedError";
        this.error = error;
        this.suppressed = suppressed;
    }
}

/** What a stack runs as it disposes, the last added first. */
class Disposals<Answer> {
    /** The disposals left, absent once run or moved. */
    #left: (() => Answer)[] | undefined = [];

    /** Whether the disposals ran or moved to another stack. */
    get isDisposed(): boolean {
        return this.#left === undefined;
    }

    /** Add a disposal, refusing a disposed stack. */
    add(run: () => Answer): void {
        this.#open().push(run);
    }

    /** Take every disposal, the last added first, none once disposed. */
    take(): (() => Answer)[] {
        const left = this.#left ?? [];
        this.#left = undefined;

        return left.toReversed();
    }

    /** Hand every disposal to another stack, refusing a disposed one. */
    moveTo(other: Disposals<Answer>): void {
        other.#left = this.#open();
        this.#left = undefined;
    }

    /** Read the disposals left, refusing a disposed stack. */
    #open(): (() => Answer)[] {
        if (this.#left === undefined) {
            throw new ReferenceError("the stack is already disposed");
        }

        return this.#left;
    }
}

/** The errors of a disposal, each later one suppressing those before. */
class Failure {
    /** The error so far, absent without one. */
    #thrown: { readonly error: unknown } | undefined;

    /** Add an error. */
    add(error: unknown): void {
        this.#thrown = {
            error: this.#thrown === undefined ? error : new Suppression(error, this.#thrown.error),
        };
    }

    /** Throw the error, if any. */
    settle(): void {
        if (this.#thrown !== undefined) {
            throw this.#thrown.error;
        }
    }
}

/** Resources disposed together, as the built-in `DisposableStack`. */
class SyncStack implements DisposableStack {
    /** The disposals. */
    readonly #disposals = new Disposals<void>();

    /** Whether the stack was disposed or moved. */
    get disposed(): boolean {
        return this.#disposals.isDisposed;
    }

    /** The name of the built-in. */
    get [Symbol.toStringTag](): string {
        return "DisposableStack";
    }

    /** Add a resource, or nothing for null, and return it. */
    use<Resource extends Disposable | null | undefined>(resource: Resource): Resource {
        if (resource !== null && resource !== undefined) {
            const dispose = disposalOf(resource, [DISPOSE, Symbol.dispose]);
            this.#disposals.add(() => void dispose());
        }

        return resource;
    }

    /** Add a value with what disposes it, and return it. */
    adopt<Value>(value: Value, onDispose: (value: Value) => void): Value {
        this.#disposals.add(() => onDispose(value));

        return value;
    }

    /** Add a callback. */
    defer(onDispose: () => void): void {
        this.#disposals.add(onDispose);
    }

    /** Move the resources to a new stack, which leaves this one disposed. */
    move(): DisposableStack {
        const moved = new SyncStack();
        this.#disposals.moveTo(moved.#disposals);

        return moved;
    }

    /** Dispose the resources, the last added first. */
    dispose(): void {
        const failure = new Failure();
        for (const run of this.#disposals.take()) {
            try {
                run();
            } catch (error) {
                failure.add(error);
            }
        }
        failure.settle();
    }

    /** Dispose the resources, as `using` does. */
    [DISPOSE](): void {
        this.dispose();
    }
}

/** Resources disposed together and awaited, as the built-in `AsyncDisposableStack`. */
class AsyncStack implements AsyncDisposableStack {
    /** The disposals. */
    readonly #disposals = new Disposals<unknown>();

    /** Whether the stack was disposed or moved. */
    get disposed(): boolean {
        return this.#disposals.isDisposed;
    }

    /** The name of the built-in. */
    get [Symbol.toStringTag](): string {
        return "AsyncDisposableStack";
    }

    /** Add a resource by its asynchronous disposal, else its synchronous one, and return it. */
    use<Resource extends AsyncDisposable | Disposable | null | undefined>(
        resource: Resource,
    ): Resource {
        if (resource !== null && resource !== undefined) {
            const symbols = [ASYNC_DISPOSE, Symbol.asyncDispose, DISPOSE, Symbol.dispose];
            this.#disposals.add(disposalOf(resource, symbols));
        }

        return resource;
    }

    /** Add a value with what disposes it, and return it. */
    adopt<Value>(value: Value, onDispose: (value: Value) => PromiseLike<void> | void): Value {
        this.#disposals.add(() => onDispose(value));

        return value;
    }

    /** Add a callback. */
    defer(onDispose: () => PromiseLike<void> | void): void {
        this.#disposals.add(onDispose);
    }

    /** Move the resources to a new stack, which leaves this one disposed. */
    move(): AsyncDisposableStack {
        const moved = new AsyncStack();
        this.#disposals.moveTo(moved.#disposals);

        return moved;
    }

    /** Dispose the resources, the last added first, each once the one before settled. */
    async disposeAsync(): Promise<void> {
        const failure = new Failure();
        for (const run of this.#disposals.take()) {
            try {
                await run();
            } catch (error) {
                failure.add(error);
            }
        }
        failure.settle();
    }

    /** Dispose the resources, as `await using` does. */
    async [ASYNC_DISPOSE](): Promise<void> {
        await this.disposeAsync();
    }
}

/** Find a resource's disposal by the first symbol it has, refusing one without any. */
function disposalOf(resource: object, symbols: readonly symbol[]): () => unknown {
    for (const symbol of symbols) {
        const method: unknown = Reflect.get(resource, symbol);
        if (typeof method === "function") {
            return (): unknown => Reflect.apply(method, resource, []);
        }
    }

    throw new TypeError("the resource has no disposal");
}

/** The disposal built-ins the baseline installs. */
export const DISPOSAL_SHIMS: readonly Shim[] = [
    {
        feature: "javascript.builtins.Symbol.dispose",
        owner: Symbol,
        name: "dispose",
        implementation: DISPOSE,
        native: NATIVE,
    },
    {
        feature: "javascript.builtins.Symbol.asyncDispose",
        owner: Symbol,
        name: "asyncDispose",
        implementation: ASYNC_DISPOSE,
        native: NATIVE,
    },
    {
        feature: "javascript.builtins.SuppressedError",
        owner: globalThis,
        name: "SuppressedError",
        implementation: Suppression,
        native: NATIVE,
    },
    {
        feature: "javascript.builtins.DisposableStack",
        owner: globalThis,
        name: "DisposableStack",
        implementation: SyncStack,
        native: NATIVE,
    },
    {
        feature: "javascript.builtins.AsyncDisposableStack",
        owner: globalThis,
        name: "AsyncDisposableStack",
        implementation: AsyncStack,
        native: NATIVE,
    },
];
