import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import { abortTrace } from "@destack/environment";
import { BunEnvironment } from "@destack/environment/bun";
import type * as vitest from "vitest";
import type {
    OnTestFailedHandler,
    OnTestFinishedHandler,
    ProvidedContext,
    RunnerTestCase,
    TestContext,
} from "vitest";

/** Minimal runtime shape of `bun:test` needed when executing tests under Bun. */
interface BunTestModule {
    /** Register a test case. */
    readonly test: {
        (name: string, body: () => unknown, timeout?: number): unknown;
        readonly skip: (name: string, body?: () => unknown) => unknown;
        readonly only: (name: string, body?: () => unknown) => unknown;
        readonly todo: (name: string) => unknown;
    };
    /** Group test cases. */
    readonly describe: unknown;
    /** Create an assertion. */
    readonly expect: (value: unknown) => unknown;
    /** Compile-time type assertion helper. */
    readonly expectTypeOf: unknown;
    /** Register a before-all hook. */
    readonly beforeAll: unknown;
    /** Register an after-all hook. */
    readonly afterAll: unknown;
    /** Register a before-each hook. */
    readonly beforeEach: unknown;
    /** Register an after-each hook. */
    readonly afterEach: (hook: () => void) => void;
    /** Vitest-compatible mock, timer, and global-stub helper. */
    readonly vi: {
        readonly waitFor: <Value>(
            callback: () => Value | Promise<Value>,
            options?: { readonly timeout?: number; readonly interval?: number },
        ) => Promise<Value>;
    };
}

/** Minimal per-test runtime state tracked when executing under `bun test`. */
interface BunTestState {
    /** The test's full name. */
    readonly name: string;
    /** Whether the test is running concurrently. */
    readonly concurrent: boolean;
    /** The abort controller firing when the test ends or times out. */
    readonly abort: AbortController;
    /** Metadata attached by worlds and diagnostics. */
    readonly meta: Record<string, unknown>;
    /** LIFO cleanup callbacks registered via `onTestFinished`. */
    readonly finished: OnTestFinishedHandler[];
    /** Failure callbacks registered via `onTestFailed`. */
    readonly failed: OnTestFailedHandler[];
    /** Final outcome once the test body settles. */
    state: "pass" | "fail" | undefined;
    /** Epoch milliseconds when this test started. */
    readonly startTime: number;
}

/** The active `bun test` state for the current async execution context. */
const ACTIVE_TEST = new AsyncLocalStorage<BunTestState>();

/** The most sites of waits a hanging test shows, the longest first, which background loops are. */
const WAIT_COUNT = 20;

// NOTE #Architecture: global by design, as Bun's hooks receive no test
/** The tests whose bodies run now. */
const RUNNING = new Set<BunTestState>();

/** Record the waits of each test, and refuse a test that ends while its body still runs. */
export function traceWaits(): void {
    abortTrace.enable(() => ACTIVE_TEST.getStore());
    bunTest?.afterEach(() => {
        // find the test Bun gave up, as concurrent ones run on beside each other
        const state = [...RUNNING].find((each) => !each.concurrent);
        if (state === undefined) {
            return;
        }
        RUNNING.delete(state);

        // show where it waits
        const waits = abortTrace.describe(state, WAIT_COUNT);
        throw new Error(
            `test '${state.name}' still runs, waiting at:\n${waits === "" ? "no recorded wait" : waits}`,
        );
    });
}

/** Report whether the current process is running inside a Vitest worker. */
export function isVitestWorker(): boolean {
    return (
        BunEnvironment.system.process.variables["VITEST"] === "true" &&
        "__vitest_worker__" in globalThis
    );
}

/** Load `bun:test` synchronously when running under Bun outside Vitest. */
function loadBunTest(): BunTestModule | undefined {
    if (isVitestWorker() || !Reflect.has(globalThis, "Bun")) {
        return undefined;
    }

    return createRequire(import.meta.url)("bun:test") as BunTestModule;
}

/** The loaded `bun:test` module, absent inside Vitest workers or Node. */
const bunTest = loadBunTest();

/** The loaded `vitest` module, absent when running natively under `bun test`. */
const vitestModule = bunTest === undefined ? await import("vitest") : undefined;

/** Build a RunnerTestCase-compatible handle for the currently running `bun test`. */
function toRunnerTestCase(state: BunTestState): RunnerTestCase {
    const task = {
        name: state.name,
        concurrent: state.concurrent,
        meta: state.meta,
        result: { state: state.state ?? "run", startTime: state.startTime },
        context: {
            signal: state.abort.signal,
            task: undefined as unknown,
            expect: activeExpect,
            onTestFailed: registerTestFailed,
            onTestFinished: registerTestFinished,
        },
    };
    task.context.task = task;

    return task as unknown as RunnerTestCase;
}

/** Read a value from Vitest's `inject`, or undefined outside a Vitest worker. */
export function vitestInject<Key extends keyof ProvidedContext>(key: Key): ProvidedContext[Key] {
    if (vitestModule === undefined) {
        return undefined as unknown as ProvidedContext[Key];
    }

    return vitestModule.inject(key);
}

/** Read the currently running test across both Vitest and `bun test`. */
export function currentTest(): RunnerTestCase | undefined {
    if (vitestModule !== undefined) {
        return vitestModule.TestRunner.getCurrentTest();
    }
    const state = ACTIVE_TEST.getStore();

    return state === undefined ? undefined : toRunnerTestCase(state);
}

/** Register a cleanup hook that runs after the current test settles. */
function registerTestFinished(callback: OnTestFinishedHandler): void {
    // register it with Vitest in its worker
    if (vitestModule !== undefined) {
        vitestModule.onTestFinished(callback);

        return;
    }

    // refuse a hook that no test would run
    const state = ACTIVE_TEST.getStore();
    if (state === undefined) {
        throw new TypeError("onTestFinished is invalid: must be called within a running test");
    }
    state.finished.push(callback);
}

/** Register a hook that runs when the current test fails. */
function registerTestFailed(callback: OnTestFailedHandler): void {
    // register it with Vitest in its worker
    if (vitestModule !== undefined) {
        vitestModule.onTestFailed(callback);

        return;
    }

    // refuse a hook that no test would run
    const state = ACTIVE_TEST.getStore();
    if (state === undefined) {
        throw new TypeError("onTestFailed is invalid: must be called within a running test");
    }
    state.failed.push(callback);
}

/** Wrap a `bun test` body to track `onTestFinished`, `onTestFailed`, and `currentTest`. */
function wrapTestBody(
    name: string,
    concurrent: boolean,
    body: ((context: TestContext) => unknown) | undefined,
): (() => Promise<void>) | undefined {
    if (body === undefined) {
        return undefined;
    }

    return async () => {
        const state: BunTestState = {
            name,
            concurrent,
            abort: new AbortController(),
            meta: {},
            finished: [],
            failed: [],
            state: undefined,
            startTime: BunEnvironment.system.clock.now(),
        };
        RUNNING.add(state);
        await ACTIVE_TEST.run(state, async () => {
            // execute the test body, then run failure and cleanup hooks in order
            const context = toRunnerTestCase(state).context;
            const failures: unknown[] = [];
            try {
                await body(context);
                state.state = "pass";
            } catch (error) {
                state.state = "fail";
                failures.push(error);
            }

            // run the failure hooks, then finish in reverse order
            if (state.state === "fail") {
                failures.push(...(await runHooks(state.failed, context)));
            }
            RUNNING.delete(state);
            const finishContext = toRunnerTestCase(state).context;
            failures.push(...(await runHooks(state.finished.toReversed(), finishContext)));

            // throw the one failure, or each of them, which Bun prints in full
            const causes = failures.flatMap((error) => failuresOf(error));
            if (causes.length > 1) {
                throw new AggregateError(causes, "the test and its disposal failed");
            } else if (failures.length === 1) {
                throw failures[0];
            }
        });
    };
}

/** Run each hook, also after another failed, and return the failures. */
async function runHooks(
    hooks: readonly OnTestFinishedHandler[],
    context: TestContext,
): Promise<unknown[]> {
    const failures: unknown[] = [];
    for (const hook of hooks) {
        try {
            await hook(context);
        } catch (error) {
            failures.push(error);
        }
    }

    return failures;
}

/** List what an error suppressed while disposing, the first failure first. */
function failuresOf(error: unknown): unknown[] {
    // read it by its shape, as Bun's disposal throws a class of its own
    return error instanceof Error && "suppressed" in error && "error" in error
        ? [...failuresOf(error.suppressed), ...failuresOf(error.error)]
        : [error];
}

/** Format a parameterized test name for `test.each` / `test.for`. */
function formatCaseName(template: string, value: unknown): string {
    if (Array.isArray(value)) {
        let index = 0;

        return template.replace(/%[sdifjoO#]/gu, () => String(value[index++]));
    }
    if (typeof value === "object" && value !== null) {
        return template.replace(/\$([a-zA-Z0-9_]+)/gu, (_match, key: string) =>
            String(Reflect.get(value, key)),
        );
    }

    return template.replace(/%[sdifjoO#]/gu, () => String(value));
}

/** Wrap a `bun:test` test registration function to inject AsyncLocalStorage state. */
function createBunTest(): typeof vitest.test {
    // fall back to Vitest outside bun test
    if (bunTest === undefined) {
        if (vitestModule === undefined) {
            throw new Error("test runner is unavailable");
        }

        return vitestModule.test;
    }
    const raw = bunTest.test;
    // build a test registration function bound to optional Vitest-style fixtures
    const makeRunner = (fixtures: Readonly<Record<string, unknown>>): typeof vitest.test => {
        // wrap a test body so each fixture runs around it in declaration order
        const fixtureEntries = Object.entries(fixtures);
        const withFixtures = (
            body: (context: TestContext) => unknown,
        ): ((context: TestContext) => Promise<void>) => {
            if (fixtureEntries.length === 0) {
                return async (context) => {
                    await body(context);
                };
            }

            return async (context) => {
                // run each fixture wrapper around the test body in declaration order
                const extended: Record<string, unknown> = { ...(context as unknown as object) };
                const runAt = async (index: number): Promise<void> => {
                    // invoke the test body once every fixture has run
                    const entry = fixtureEntries[index];
                    if (entry === undefined) {
                        await body(extended as unknown as TestContext);

                        return;
                    }
                    const [key, definition] = entry;
                    const provider: unknown = Array.isArray(definition)
                        ? definition[0]
                        : definition;
                    if (typeof provider !== "function") {
                        extended[key] = provider;
                        await runAt(index + 1);

                        return;
                    }
                    await Reflect.apply(provider, undefined, [
                        extended,
                        async (value: unknown) => {
                            extended[key] = value;
                            await runAt(index + 1);
                        },
                    ]);
                };
                await runAt(0);
            };
        };

        // register a single test with optional timeout options
        const register = (name: string, bodyOrOptions?: unknown, maybeBody?: unknown): unknown => {
            // handle both test(name, fn) and test(name, options, fn)
            if (typeof bodyOrOptions === "function") {
                const wrapped = wrapTestBody(
                    name,
                    false,
                    withFixtures(bodyOrOptions as (context: TestContext) => unknown),
                );

                // pass on the limit of test(name, fn, timeout)
                const timeout = typeof maybeBody === "number" ? maybeBody : undefined;

                return raw(name, wrapped ?? (() => {}), timeout);
            }
            if (typeof maybeBody === "function") {
                const timeout =
                    typeof bodyOrOptions === "number"
                        ? bodyOrOptions
                        : typeof bodyOrOptions === "object" &&
                            bodyOrOptions !== null &&
                            "timeout" in bodyOrOptions
                          ? (bodyOrOptions as { timeout?: number }).timeout
                          : undefined;
                const wrapped =
                    wrapTestBody(
                        name,
                        false,
                        withFixtures(maybeBody as (context: TestContext) => unknown),
                    ) ?? (() => {});

                return timeout === undefined ? raw(name, wrapped) : raw(name, wrapped, timeout);
            }

            return raw(name, () => {});
        };

        // support test.each(cases)(template, [options,] body)
        const each =
            (cases: readonly unknown[]) =>
            (template: string, bodyOrOptions: unknown, maybeBody?: unknown) => {
                const body = (typeof bodyOrOptions === "function" ? bodyOrOptions : maybeBody) as (
                    ...args: unknown[]
                ) => unknown;
                const options = typeof bodyOrOptions === "function" ? undefined : bodyOrOptions;
                for (const row of cases) {
                    const name = formatCaseName(template, row);
                    const run = () =>
                        Array.isArray(row) ? Reflect.apply(body, undefined, row) : body(row);
                    if (options === undefined) {
                        register(name, run);
                    } else {
                        register(name, options, run);
                    }
                }
            };

        // support test.for(cases)(template, [options,] body) with TestContext
        const forEach =
            (cases: readonly unknown[]) =>
            (template: string, bodyOrOptions: unknown, maybeBody?: unknown) => {
                const body = (typeof bodyOrOptions === "function" ? bodyOrOptions : maybeBody) as (
                    row: unknown,
                    context: TestContext,
                ) => unknown;
                const options = typeof bodyOrOptions === "function" ? undefined : bodyOrOptions;
                for (const row of cases) {
                    const name = formatCaseName(template, row);
                    const run = (context: TestContext) => body(row, context);
                    if (options === undefined) {
                        register(name, run);
                    } else {
                        register(name, options, run);
                    }
                }
            };

        return Object.assign(register, {
            skip: (name: string, body?: () => unknown) => raw.skip(name, body),
            only: (name: string, body: (context: TestContext) => unknown) =>
                raw.only(name, wrapTestBody(name, false, withFixtures(body)) ?? (() => {})),
            todo: (name: string) => raw.todo(name),
            each,
            for: forEach,
            skipIf: (condition: boolean) =>
                condition ? (name: string, body?: () => unknown) => raw.skip(name, body) : register,
            runIf: (condition: boolean) =>
                condition ? register : (name: string, body?: () => unknown) => raw.skip(name, body),
            concurrent: (name: string, body: (context: TestContext) => unknown) =>
                raw(name, wrapTestBody(name, true, withFixtures(body)) ?? (() => {})),
            extend: (extra: Readonly<Record<string, unknown>>) =>
                makeRunner({ ...fixtures, ...extra }),
        }) as unknown as typeof vitest.test;
    };

    return makeRunner({});
}

/** Create a `bun:test` expect with `expect.poll` support. */
function createBunExpect(): typeof vitest.expect {
    // fall back to Vitest outside bun test
    if (bunTest === undefined) {
        if (vitestModule === undefined) {
            throw new Error("expect is unavailable");
        }

        return vitestModule.expect;
    }
    const base = bunTest.expect;
    const createPollProxy = (
        callback: () => unknown,
        options: { readonly timeout?: number; readonly interval?: number } | undefined,
        isNegated: boolean,
    ): unknown =>
        new Proxy(
            {},
            {
                get(_target, property) {
                    if (property === "not") {
                        return createPollProxy(callback, options, !isNegated);
                    }

                    return (...args: unknown[]) =>
                        bunTest.vi.waitFor(async () => {
                            // evaluate the callback and invoke the requested matcher
                            const value = await callback();
                            const assertion = Object(base(value)) as object;
                            const target: unknown = isNegated
                                ? Reflect.get(assertion, "not")
                                : assertion;
                            const matcher: unknown =
                                typeof target === "object" && target !== null
                                    ? Reflect.get(target, property)
                                    : undefined;
                            if (typeof matcher !== "function") {
                                throw new TypeError(`unknown matcher '${String(property)}'`);
                            }

                            return Reflect.apply(matcher, target, args);
                        }, options);
                },
            },
        );
    const poll = (
        callback: () => unknown,
        options?: { readonly timeout?: number; readonly interval?: number },
    ) => createPollProxy(callback, options, false);

    return Object.assign(base, { poll }) as unknown as typeof vitest.expect;
}

/** Read initial provided context values from `DESTACK_TEST_CONTEXT` under `bun test`. */
export function environmentProvidedContext(): Partial<ProvidedContext> {
    const raw = BunEnvironment.system.process.variables["DESTACK_TEST_CONTEXT"];
    if (raw === undefined || raw === "") {
        return {};
    }

    return JSON.parse(raw) as Partial<ProvidedContext>;
}

/** Active `expect` implementation (Vitest inside Vitest workers, `bun:test` under Bun). */
const activeExpect: typeof vitest.expect =
    vitestModule !== undefined ? vitestModule.expect : createBunExpect();

/** Active `test` implementation. */
export const test: typeof vitest.test =
    vitestModule !== undefined ? vitestModule.test : createBunTest();

/** Active `describe` implementation. */
export const describe: typeof vitest.describe =
    vitestModule !== undefined
        ? vitestModule.describe
        : (bunTest?.describe as typeof vitest.describe);

/** Active `expect` implementation. */
export const expect: typeof vitest.expect = activeExpect;

/** Active `expectTypeOf` implementation. */
export const expectTypeOf: typeof vitest.expectTypeOf =
    vitestModule !== undefined
        ? vitestModule.expectTypeOf
        : (bunTest?.expectTypeOf as typeof vitest.expectTypeOf);

/** Active `beforeAll` implementation. */
export const beforeAll: typeof vitest.beforeAll =
    vitestModule !== undefined
        ? vitestModule.beforeAll
        : (bunTest?.beforeAll as typeof vitest.beforeAll);

/** Active `afterAll` implementation. */
export const afterAll: typeof vitest.afterAll =
    vitestModule !== undefined
        ? vitestModule.afterAll
        : (bunTest?.afterAll as typeof vitest.afterAll);

/** Active `beforeEach` implementation. */
export const beforeEach: typeof vitest.beforeEach =
    vitestModule !== undefined
        ? vitestModule.beforeEach
        : (bunTest?.beforeEach as typeof vitest.beforeEach);

/** Active `afterEach` implementation. */
export const afterEach: typeof vitest.afterEach =
    vitestModule !== undefined
        ? vitestModule.afterEach
        : (bunTest?.afterEach as typeof vitest.afterEach);

/** Active `onTestFinished` implementation. */
export const onTestFinished: typeof vitest.onTestFinished = registerTestFinished;

/** Active `onTestFailed` implementation. */
export const onTestFailed: typeof vitest.onTestFailed = registerTestFailed;

/** Active `vi` implementation. */
export const vi: typeof vitest.vi =
    vitestModule !== undefined ? vitestModule.vi : (bunTest?.vi as unknown as typeof vitest.vi);
