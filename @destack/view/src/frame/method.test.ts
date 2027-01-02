import { toJsonShape } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { FRAME_FORMAT, FRAME_METHODS, FrameConnect, FrameMessage } from "./method.ts";

test("digest the frame protocol beside its format", async () => {
    // describe the opening message, the channel's messages and each method
    const { crypto } = testSimulation().environment("test");
    const methods = Object.entries(FRAME_METHODS).map(([name, method]) => ({
        name,
        from: method.from,
        parameters: toJsonShape(method.parameters),
        result: method.result === undefined ? null : toJsonShape(method.result),
    }));
    const described = {
        connect: toJsonShape(FrameConnect),
        message: toJsonShape(FrameMessage),
        methods,
    };

    // compare the digest beside the tag: a changed protocol takes a raised number and a new digest
    expect(await FRAME_FORMAT.describe(described, crypto)).toEqual({
        format: "destack.view.frame/79",
        oldest: 79,
        digest: "bc7b2911f6ba058cf78838ae57f976f885e9e728ad12fea7540ae746b8764b6c",
    });
});

test("refuse a request with a field of the page", () => {
    // name another installation and another return in an app's request
    const { parameters } = FRAME_METHODS["confirmation.request"];
    const refused = [{ installation: "mail" }, { return: "/mail" }].map((field) => {
        const { error } = parameters.safeParse({ request: { assurance: "2", ...field } });

        return error?.issues.map(({ code, path, message }) => ({ code, path, message }));
    });

    expect(refused).toEqual([
        [
            {
                code: "unrecognized_keys",
                path: ["request"],
                message: 'Unrecognized key: "installation"',
            },
        ],
        [{ code: "unrecognized_keys", path: ["request"], message: 'Unrecognized key: "return"' }],
    ]);
});
