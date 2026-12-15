import { expect, test } from "@destack/test";
import { BearerProtocol, HeaderProtocol, WebSocketClosure } from "./websocket.ts";

test("carry tokens as they are and other values in base64url", () => {
    // offer a JWT-shaped bearer and a JSON value beside another subprotocol
    const json = new HeaderProtocol("destack.test.", "base64url");
    const bearer = BearerProtocol.write("eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJhZGEifQ.c2lnbmF0dXJl");
    const value = json.write('{"subject":"ada"}');
    const headers = new Headers({ "sec-websocket-protocol": `orpc, ${bearer}, ${value}` });

    // write the bearer as it is, and read both values back
    expect([bearer, value, BearerProtocol.read(headers), json.read(headers)]).toEqual([
        "destack.bearer.eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJhZGEifQ.c2lnbmF0dXJl",
        "destack.test.eyJzdWJqZWN0IjoiYWRhIn0",
        "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJhZGEifQ.c2lnbmF0dXJl",
        '{"subject":"ada"}',
    ]);
});

test("refuse a bearer that is no token", () => {
    expect(() => BearerProtocol.write("a/b=")).toThrow(
        new TypeError("'destack.bearer.' carries tokens alone: found '/'"),
    );
});

test("read close codes as sent and as planned", () => {
    // send no status as normal and a lost connection as an internal error, keeping the rest
    const codes = [1000, 1001, 1005, 1006, 1008, 1011, 1012, 1015, 4000];

    expect(
        codes.map((code) => [
            code,
            WebSocketClosure.sendable(code),
            WebSocketClosure.isPlanned(code),
        ]),
    ).toEqual([
        [1000, 1000, true],
        [1001, 1001, true],
        [1005, 1000, false],
        [1006, 1011, false],
        [1008, 1008, false],
        [1011, 1011, false],
        [1012, 1012, true],
        [1015, 1011, false],
        [4000, 4000, false],
    ]);
});
