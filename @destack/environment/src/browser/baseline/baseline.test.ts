import { expect, onTestFinished, test } from "@destack/test";
import { BASELINE, installBaseline } from "./baseline.ts";

/** Run the same calls through the platform's built-ins and through the baseline's, side by side. */
function compare(run: () => unknown): { native: unknown; installed: unknown } {
    // record the platform's answers, then take its built-ins away
    const native = run();
    const saved = BASELINE.map(({ owner, name }) => Object.getOwnPropertyDescriptor(owner, name));
    for (const { owner, name } of BASELINE) {
        Reflect.deleteProperty(owner, name);
    }
    onTestFinished(() => {
        BASELINE.forEach(({ owner, name }, index) => {
            const descriptor = saved[index];
            if (descriptor !== undefined) {
                Object.defineProperty(owner, name, descriptor);
            }
        });
    });

    // install the baseline in their place and answer again
    installBaseline();

    return { native, installed: run() };
}

/** Read the names and messages of what a call throws, the suppressed error's included. */
function caught(call: () => void): unknown {
    try {
        call();

        return undefined;
    } catch (error) {
        return error instanceof SuppressedError
            ? { name: error.name, error: named(error.error), suppressed: named(error.suppressed) }
            : error instanceof Error
              ? error.name
              : error;
    }
}

/** Read an error's message. */
function named(error: unknown): unknown {
    return error instanceof Error ? error.message : error;
}

/** Dispose a moved stack of a resource, a value and two callbacks that fail. */
function disposeStack() {
    // fill a stack
    const ran: string[] = [];
    const fail = (name: string) => () => {
        ran.push(name);
        throw new Error(name);
    };
    const stack = new DisposableStack();
    stack.use({ [Symbol.dispose]: () => void ran.push("resource") });
    stack.use(null);
    stack.adopt("value", (value) => void ran.push(value));
    stack.defer(fail("first"));
    stack.defer(fail("second"));

    // move it, then dispose the one it moved to
    const moved = stack.move();

    return { stack, moved, ran, thrown: caught(() => moved.dispose()) };
}

test("encode hex and base64", () => {
    const bytes = Uint8Array.from([0, 1, 127, 128, 250, 251, 252, 253, 254, 255]);
    const { native, installed } = compare(() => [
        bytes.toHex(),
        bytes.toBase64(),
        bytes.toBase64({ alphabet: "base64url" }),
        bytes.toBase64({ alphabet: "base64url", omitPadding: true }),
        Array.from(Uint8Array.fromHex("00017f80fafbfcfdfeff")),
        Array.from(Uint8Array.fromHex("ABCDEF")),
        Array.from(Uint8Array.fromBase64("AAF/gPr7/P3+/w==")),
        Array.from(Uint8Array.fromBase64("AAF_gPr7_P3-_w", { alphabet: "base64url" })),
        Array.from(Uint8Array.fromBase64(" AAF/ gPr7\n/P3+/w ")),
    ]);

    // the baseline's answers match the platform's on every call
    expect(installed).toEqual(native);
});

test("refuse malformed hex and base64", () => {
    const { native, installed } = compare(() =>
        ["abc", "zz", "A*==", "AAF_gP"].map((value, index) => {
            try {
                return index < 2 ? Uint8Array.fromHex(value) : Uint8Array.fromBase64(value);
            } catch (error) {
                return error instanceof Error ? error.name : String(error);
            }
        }),
    );

    // both refuse every input with a SyntaxError
    expect([native, installed]).toEqual([
        ["SyntaxError", "SyntaxError", "SyntaxError", "SyntaxError"],
        ["SyntaxError", "SyntaxError", "SyntaxError", "SyntaxError"],
    ]);
});

test("escape regexes and parse URLs", () => {
    const { native, installed } = compare(() => [
        RegExp.escape("a.b*c(d)[e]{f}|g/h\\i^$+?"),
        RegExp.escape("1st, -x=y <a> #&!%:;@~'`\""),
        RegExp.escape("tab\tline\nend"),
        URL.parse("https://destack.sh/docs/")?.href,
        URL.parse("/blog/", "https://destack.sh")?.href,
        URL.parse("not a url"),
    ]);

    // the baseline's answers match the platform's on every call
    expect(installed).toEqual(native);
});

test("combine and compare sets", () => {
    const left = new Set([1, 2, 3, 4]);
    const right = new Set([3, 4, 5]);
    const { native, installed } = compare(() => [
        [...left.union(right)],
        [...left.intersection(right)],
        [...left.difference(right)],
        [...left.symmetricDifference(right)],
        [left.isSubsetOf(right), new Set([3]).isSubsetOf(right)],
        [left.isSupersetOf(new Set([1, 2])), left.isSupersetOf(right)],
        [left.isDisjointFrom(new Set([9])), left.isDisjointFrom(right)],
        [...left.union(new Map([[7, "seven"]]))],
    ]);

    // the baseline's answers match the platform's on every call, maps as set-likes included
    expect(installed).toEqual(native);
});

test("refuse invalid set-likes", () => {
    const larger = new Set([5, 4, 3, 2, 1]);
    const smaller = new Set([1, 3, 5]);
    const refused = (value: unknown) => {
        try {
            const method: unknown = Reflect.get(Set.prototype, "union");
            const union: unknown =
                typeof method === "function" ? Reflect.apply(method, larger, [value]) : undefined;

            return union instanceof Set ? [...union] : union;
        } catch (error) {
            return error instanceof Error ? error.name : String(error);
        }
    };
    const { native, installed } = compare(() =>
        [
            [...larger.intersection(smaller)],
            [...smaller.intersection(larger)],
            [...larger.difference(smaller)],
            [...larger.symmetricDifference(new Set([1, 9]))],
            [larger.isDisjointFrom(new Set([9, 8])), smaller.isSubsetOf(larger)],
            [null, { size: Number.NaN, has: () => true, keys: () => [].values() }],
            [
                { size: -1, has: () => true, keys: () => [].values() },
                { size: 1, keys: () => [].values() },
            ],
        ].map((cases, index) => (index < 5 ? cases : cases.map(refused))),
    );

    // the order follows the side each member walks, and both refuse the same set-likes with the same errors
    expect(installed).toEqual(native);
});

test("dispose resources in reverse, a later error suppressing the earlier", async () => {
    // dispose a moved stack of a resource, a value and callbacks, two of them failing
    const { native, installed } = compare(() => {
        const { stack, moved, ran, thrown } = disposeStack();

        return {
            ran,
            thrown,
            isDisposed: [stack.disposed, moved.disposed],
            refused: caught(() => stack.defer(() => undefined)),
        };
    });

    // wait for each asynchronous disposal before the one below it
    const ran: string[] = [];
    const stack = new AsyncDisposableStack();
    stack.use({ [Symbol.dispose]: () => void ran.push("sync") });
    stack.defer(async () => {
        await Promise.resolve();
        ran.push("async");
    });
    await stack.disposeAsync();

    expect({ installed, ran }).toEqual({ installed: native, ran: ["async", "sync"] });
});
