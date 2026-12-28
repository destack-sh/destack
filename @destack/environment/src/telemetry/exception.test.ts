import { expect, test } from "@destack/test";
import { schema } from "@destack/schema";
import { exceptionAttributes, exceptionCauses } from "./exception.ts";

test("name the issues of a schema error among the causes", () => {
    // fail a parse of a row and of a scalar beneath wrapping failures, and fail once without a parse
    const row = schema.object({
        protocol: schema.object({}),
        ports: schema.array(schema.number()),
    });
    const rowIssues = row.safeParse({ ports: [80, "443"] }).error;
    const scalarIssues = schema.number().safeParse("80").error;
    const failures = [
        new Error("the row is invalid", { cause: rowIssues }),
        new Error("the port is invalid", { cause: scalarIssues }),
        new Error("the row is gone"),
    ];

    // record each issue's path and code beside the wrapper's type and message, none without a parse
    const described = failures.map((failure) => {
        const { "exception.stacktrace": _stacktrace, ...attributes } = exceptionAttributes(
            failure,
            true,
        );

        return attributes;
    });
    expect(described).toEqual([
        {
            "error.type": "Error",
            "exception.type": "Error",
            "exception.message": "the row is invalid",
            "exception.escaped": true,
            "destack.exception.issues": ["protocol: invalid_type", "ports.1: invalid_type"],
        },
        {
            "error.type": "Error",
            "exception.type": "Error",
            "exception.message": "the port is invalid",
            "exception.escaped": true,
            "destack.exception.issues": ["invalid_type"],
        },
        {
            "error.type": "Error",
            "exception.type": "Error",
            "exception.message": "the row is gone",
            "exception.escaped": true,
        },
    ]);
});

test("name a thrown value that is not an error by its kind and JSON", () => {
    // throw an object, an object without a prototype, a cycle, a text and nothing
    const cycle: Record<string, unknown> = {};
    cycle["self"] = cycle;
    const thrown: unknown[] = [
        { code: 404, path: "/notes" },
        Object.setPrototypeOf({ code: 500 }, null),
        cycle,
        "",
        undefined,
    ];

    // record each by its class or type, and its value as JSON
    const described = thrown.map((value) => {
        const attributes = exceptionAttributes(value, false);

        return [attributes["exception.type"], attributes["exception.message"]];
    });
    expect(described).toEqual([
        ["Object", '{"code":404,"path":"/notes"}'],
        ["Object", '{"code":500}'],
        ["Object", "[object Object]"],
        ["string", '""'],
        ["undefined", "undefined"],
    ]);
});

test("write the name and message of a cause without a stack", () => {
    // wrap an error without a stack
    const timeout = new DOMException("The operation timed out.", "TimeoutError");
    Object.defineProperty(timeout, "stack", { value: "" });
    const failure = new Error("export failed", { cause: timeout });
    const stacktrace = schema
        .string()
        .parse(exceptionAttributes(failure, true)["exception.stacktrace"]);

    expect(exceptionCauses(stacktrace)).toEqual(["TimeoutError: The operation timed out."]);
});
