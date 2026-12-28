import { expect, test } from "@destack/test";
import type { Mail } from "../transport/index.ts";
import { LocalTransport } from "./local.ts";

test("read codes and links from printed mail and process lines", async () => {
    // print two emails, with a process's own line before and between them
    const transport = LocalTransport.memory();
    await transport.push("universe listening on :4100");
    await transport.send({
        to: "ada@example.com",
        subject: "Sign in",
        text: "123456\n\nOr continue with this link (https://example.test/sign-in?x=1).",
        key: "ada",
        date: 0,
    });
    await transport.push("machine started");
    await transport.send({
        to: "grace@example.com",
        subject: "Confirm",
        text: "654321",
        key: "grace",
        date: 0,
    });

    // read each code and link by its address, dropping the line before the first email
    expect({ codes: await transport.codes(), links: await transport.links() }).toEqual({
        codes: [
            { email: "ada@example.com", otp: "123456" },
            { email: "grace@example.com", otp: "654321" },
        ],
        links: [{ email: "ada@example.com", url: "https://example.test/sign-in?x=1" }],
    });
});

test("wait for the next code an address gets", async () => {
    // mail a code, then wait for the one after it while it arrives
    const transport = LocalTransport.memory();
    await transport.send(mail("111111"));
    const clock = {
        now: () => 0,
        sleep: async () => transport.send(mail("222222")),
    };

    expect(await transport.code("ada@example.com", 1, clock)).toBe("222222");
});

/** Mail Ada a sign-in code. */
function mail(code: string): Mail {
    return {
        to: "ada@example.com",
        subject: "Sign in",
        text: code,
        key: code,
        date: 0,
    };
}
