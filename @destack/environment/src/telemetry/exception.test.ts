import { expect, test } from "@destack/test";
import { schema } from "@destack/schema";
import { exceptionAttributes } from "./exception.ts";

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
