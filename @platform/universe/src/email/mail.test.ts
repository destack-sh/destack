import "@destack/view/bun/preload";
import { LocalTransport } from "@destack/email/local";
import { LocaleTag } from "@destack/locale";
import { Identifier } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { UniverseMail } from "./mail.ts";

test("mail a sign-in code in the language of the person", async () => {
    // mail a code to somebody who reads German
    const transport = LocalTransport.memory();
    const environment = testSimulation().environment("universe");
    const mail = await UniverseMail.open({
        transport,
        origin: "http://destack.localhost:4100",
        environment,
    });
    await mail.signIn({
        address: "nora@example.com",
        locale: LocaleTag.parse("de-CH"),
        code: "482915",
        link: new URL("http://destack.localhost:4100/sign-up?code=482915"),
    });

    expect(await transport.mails()).toEqual([
        {
            email: "nora@example.com",
            lines: [
                "",
                "Destack",
                "",
                "Bei Destack anmelden",
                "",
                "482915",
                "",
                "Auf diesem Gerät anmelden (http://destack.localhost:4100/sign-up?code=482915)",
                "",
                "Der Code gilt 5 Minuten.",
                "",
                "Das warst nicht du? Dann ignoriere diese E‑Mail.",
                "",
                "--",
                "http://destack.localhost:4100/",
                "",
            ],
        },
    ]);
});

test("mail a change to how a person signs in", async () => {
    // mail a new passkey to somebody who reads German
    const transport = LocalTransport.memory();
    const environment = testSimulation().environment("universe");
    const origin = "http://destack.localhost:4100";
    const mail = await UniverseMail.open({ transport, origin, environment });
    await mail.security({
        id: Identifier.create("security-event", environment),
        kind: "passkey-added",
        title: "MacBook",
        address: "nora@example.com",
        locale: LocaleTag.parse("de-CH"),
        link: new URL(`${origin}/security`),
    });

    expect(await transport.mails()).toEqual([
        {
            email: "nora@example.com",
            lines: [
                "",
                "Destack",
                "",
                "Passkey hinzugefügt",
                "",
                "MacBook",
                "",
                "Das warst nicht du? (http://destack.localhost:4100/security)",
                "",
                "--",
                "http://destack.localhost:4100/",
                "",
            ],
        },
    ]);
});
