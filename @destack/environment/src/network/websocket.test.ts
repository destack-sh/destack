import { expect, test } from "@destack/test";
import { BearerProtocol, HeaderProtocol } from "./websocket.ts";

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
