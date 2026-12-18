import { CALLER_HEADER } from "@destack/access";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { CONNECTION_PING } from "./connection.ts";
import { CallFrame } from "./frame.ts";

/** The rewritten call frame shape checked in tests. */
const RewrittenFrame = schema.looseObject({
    ["p"]: schema.looseObject({ ["h"]: schema.record(schema.string(), schema.string()) }),
});

test("strip caller headers from object and array call frames and fail closed on invalid frames", () => {
    // strip forged caller headers from both record and tuple-array header shapes
    const recordFrame = JSON.stringify({
        ["i"]: "1",
        ["p"]: { ["h"]: { [CALLER_HEADER]: "forged", authorization: "Bearer secret" } },
    });
    const tupleFrame = JSON.stringify({
        ["i"]: "2",
        ["p"]: {
            ["h"]: [
                [CALLER_HEADER, "forged"],
                ["authorization", "Bearer secret"],
            ],
        },
    });
    const strippedRecord = RewrittenFrame.parse(
        JSON.parse(CallFrame.forward(recordFrame, undefined)),
    );
    const strippedTuple = RewrittenFrame.parse(
        JSON.parse(CallFrame.forward(tupleFrame, undefined)),
    );

    // pass pings and oRPC control frames untouched, rejecting unknown frame types
    const controlFrame = JSON.stringify({ ["i"]: "3", ["t"]: 3 });
    const invalidFrame = JSON.stringify({
        ["i"]: "4",
        ["t"]: 0,
        ["p"]: { ["h"]: { [CALLER_HEADER]: "forged" } },
    });

    expect({
        record: strippedRecord["p"]["h"],
        tuple: strippedTuple["p"]["h"],
        ping: CallFrame.forward(CONNECTION_PING, undefined),
        control: CallFrame.forward(controlFrame, undefined),
    }).toEqual({
        record: {},
        tuple: {},
        ping: CONNECTION_PING,
        control: controlFrame,
    });
    expect(() => CallFrame.forward(invalidFrame, undefined)).toThrow(TypeError);
});
