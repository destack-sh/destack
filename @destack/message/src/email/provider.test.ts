import { Letterhead } from "@destack/email/letterhead";
import { LocaleTag } from "@destack/locale";
import type { EmailContent } from "./message.ts";
import { PackageId } from "@destack/package";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { MailError } from "@destack/email/error";
import { type TestMailAnswer, TestMailTransport } from "@destack/email/test";
import type { Outcome } from "../provider/index.ts";
import { TestMessage } from "../test/index.ts";
import { emailProvider } from "./provider.ts";
import { testSimulation } from "@destack/object/test";

/** The identifier of the message every test sends, which keys its email. */
const ID = schema.identifier("message").parse("message-019f5530-8000-7000-8000-0000000000e1");

/** The person every test emails. */
const ADA = schema.identifier("user").parse("user-019f5530-8000-7000-8000-0000000000e5");

/** The time every test's message was created at. */
const NOW = Date.UTC(2026, 9, 5);

/** The space every test sends from. */
const SCOPE = schema.identifier("space").parse("space-019f5530-8000-7000-8000-0000000000e2");

/** The notification every test's message is about. */
const SOURCE = {
    packageId: PackageId.parse("package-019f5530-8000-7000-8000-0000000000e3"),
    type: "notification",
    scope: SCOPE,
    id: "notification-019f5530-8000-7000-8000-0000000000e4",
};

/** The answers a transport gives in turn: one send, then each refusal a provider meets. */
const ANSWERS: readonly TestMailAnswer[] = [
    "sent",
    MailError.of(
        "COMMAND_UNAVAILABLE",
        "command 'RCPT TO' is unavailable: the server answered 450 'mailbox busy'",
        {
            data: { code: 450, enhancedCode: "4.2.1", text: "mailbox busy" },
        },
    ),
    MailError.of(
        "COMMAND_INVALID",
        "command 'RCPT TO' is invalid: the server answered 550 'no such user'",
        {
            data: { code: 550, enhancedCode: "5.1.1", text: "no such user" },
        },
    ),
    MailError.of("PROVIDER_EXHAUSTED", "sending rate exceeds the SES limit", {
        data: { awsCode: "Throttling" },
    }),
    MailError.of("CREDENTIALS_UNAVAILABLE", "SES credential is unavailable: expired", {
        data: { awsCode: "ExpiredTokenException" },
    }),
    MailError.of("PROVIDER_UNAVAILABLE", "SES is unavailable", { data: {} }),
    MailError.of("PROVIDER_UNREACHABLE", "could not connect to SES"),
    MailError.of("MESSAGE_INVALID", "sender address is invalid: unverified", {
        data: { awsCode: "MessageRejected" },
    }),
    MailError.of("ADDRESS_INVALID", "address is invalid: not a dot-atom addr-spec"),
];

/** What emails to the person link. */
const LINKS = {
    origin: "https://universe.example.test",
    settings: "https://example.test/notifications",
    icon: "https://site.example.test/icon.png",
} as const;

/** What the email of a mention says. */
const TEXT = { channel: "email", subject: "Mentioned", text: "On it" } as const;

/** Send one email message through a transport answering as scripted, reading the outcome. */
function send(
    transport: TestMailTransport,
    store: ReturnType<typeof TestMessage.store>,
    content: EmailContent = TEXT,
): Promise<Outcome> {
    return emailProvider(transport).send(
        {
            id: ID,
            scope: SCOPE,
            createdAt: NOW,
            to: { channel: "email", user: ADA, address: "ada@example.com", links: LINKS },
            source: SOURCE,
            content,
        },
        store,
    );
}

test("put a card to a person on the letterhead", async () => {
    // send a card
    const transport = new TestMailTransport(["sent"]);
    const store = TestMessage.store(testSimulation({ start: NOW }).environment("email"));
    const card: EmailContent = {
        ...TEXT,
        preview: "On it",
        html: "<tr><td>On it</td></tr>",
        locale: LocaleTag.parse("en"),
    };
    await send(transport, store, card);

    // expect the letterhead of the platform around the card
    const letterhead = new Letterhead({
        title: "Destack",
        icon: new URL(LINKS.icon),
        footer: { kind: "settings", url: new URL(LINKS.settings) },
    });
    expect(transport.sent).toEqual([
        { ...letterhead.wrap(card), to: "ada@example.com", key: ID, date: NOW },
    ]);
});

test("read transport refusals as outcomes", async () => {
    // send one email message per answer through one transport, in turn
    const transport = new TestMailTransport(ANSWERS);
    const store = TestMessage.store(testSimulation({ start: NOW }).environment("email"));
    const outcomes: Outcome[] = [];
    for (let index = 0; index < ANSWERS.length; index++) {
        outcomes.push(await send(transport, store));
    }

    // hand the transport each email keyed by its identifier, and read each answer as an outcome
    const mail = {
        to: "ada@example.com",
        subject: "Mentioned",
        text: "On it",
        key: ID,
        date: NOW,
    };
    expect({ outcomes, sent: transport.sent }).toEqual({
        outcomes: [
            { kind: "sent" },
            {
                kind: "deferred",
                refusal: {
                    reason: "COMMAND_UNAVAILABLE",
                    code: "450",
                    message:
                        "command 'RCPT TO' is unavailable: the server answered 450 'mailbox busy'",
                },
            },
            {
                kind: "failed",
                refusal: {
                    reason: "COMMAND_INVALID",
                    code: "550",
                    message: "command 'RCPT TO' is invalid: the server answered 550 'no such user'",
                },
            },
            {
                kind: "deferred",
                refusal: {
                    reason: "PROVIDER_EXHAUSTED",
                    code: "Throttling",
                    message: "sending rate exceeds the SES limit",
                },
            },
            {
                kind: "deferred",
                refusal: {
                    reason: "CREDENTIALS_UNAVAILABLE",
                    code: "ExpiredTokenException",
                    message: "SES credential is unavailable: expired",
                },
            },
            {
                kind: "deferred",
                refusal: { reason: "PROVIDER_UNAVAILABLE", message: "SES is unavailable" },
            },
            {
                kind: "deferred",
                refusal: { reason: "PROVIDER_UNREACHABLE", message: "could not connect to SES" },
            },
            {
                kind: "failed",
                refusal: {
                    reason: "MESSAGE_INVALID",
                    code: "MessageRejected",
                    message: "sender address is invalid: unverified",
                },
            },
            {
                kind: "failed",
                refusal: {
                    reason: "ADDRESS_INVALID",
                    message: "address is invalid: not a dot-atom addr-spec",
                },
            },
        ],
        sent: ANSWERS.map(() => mail),
    });
});
