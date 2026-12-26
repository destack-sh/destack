import { principal } from "@destack/access";
import { client, user } from "@destack/account/object";
import { eq, Table } from "@destack/db";
import { defineServer } from "@destack/object/server";
import { OWNER_EMAIL } from "@destack/machine/test";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { emailProvider } from "../email/index.ts";
import { MailError } from "@destack/email/error";
import { message, messageAttempt, task } from "../object/index.ts";
import messagePackage, { outboundMail } from "../package.ts";
import { TestMessage } from "../test/index.ts";
import { serveMessages } from "./serve.ts";

/** The text of every email, which only its provider sees. */
const TEXT = "title is too long";

/** The content of every email. */
const CONTENT = { channel: "email", subject: "Regressed", text: TEXT } as const;

/** A compact JWE inside stored JSON, as sealed content is kept. */
const COMPACT_JWE = /eyJ[\w-]+\.[\w-]*\.[\w-]+\.[\w-]+\.[\w-]+/u;

/** The desktop client showing a message. */
const CLIENT = schema.identifier("client").parse("client-019f5530-8000-7000-8000-0000000000c1");

/** A throttled send, which SES refuses with its AWS code. */
const THROTTLED = MailError.of("PROVIDER_EXHAUSTED", "sending rate exceeds the SES limit", {
    data: { awsCode: "Throttling" },
});

/** A refusal for good of an unverified address. */
const REJECTED = MailError.of("MESSAGE_INVALID", "sender address is invalid: unverified", {
    data: { awsCode: "MessageRejected" },
});

/** A server sending email alone, as a machine without push or webhook providers serves messages. */
const EMAIL_ONLY = defineServer(messagePackage, (context) =>
    serveMessages({
        providers: { email: emailProvider(context.resources.get(outboundMail)) },
        keys: context.keys,
    }),
);

/** List the message tables whose rows have the content's text or ciphertext. */
async function listLeaks(fixture: TestMessage): Promise<string[]> {
    const leaking: string[] = [];
    const tables = { message: message.table, attempt: messageAttempt.table };
    for (const [name, table] of Object.entries(tables)) {
        const text = JSON.stringify(await fixture.space.database.select().from(table));
        if (text.includes(TEXT)) {
            leaking.push(`${name}: text`);
        }
        if (COMPACT_JWE.test(text)) {
            leaking.push(`${name}: ciphertext`);
        }
    }

    return leaking;
}

test("settle provider outcomes", async () => {
    // defer one email then send it, refuse one for good, and defer one until the retries exhaust
    const fixture = await TestMessage.open({
        mails: [THROTTLED, "sent", REJECTED, ...Array.from({ length: 8 }, () => THROTTLED)],
    });
    const retried = await fixture.email(CONTENT);
    await fixture.simulation.idle();
    const retrying = await fixture.sending(retried);
    await fixture.retry(retried);

    // refuse the second for good, and give the third up after the policy's attempts
    const refused = await fixture.email(CONTENT);
    await fixture.simulation.idle();
    const exhausted = await fixture.email(CONTENT);
    await fixture.simulation.idle();
    for (let attempt = 1; attempt < 8; attempt++) {
        await fixture.retry(exhausted);
    }

    // hand the provider each try's text, and keep neither text nor ciphertext in any row
    expect({
        retrying,
        sendings: [
            await fixture.sending(retried),
            await fixture.sending(refused),
            await fixture.sending(exhausted),
        ],
        texts: fixture.mails.sent.map((mail) => mail.text),
        leaking: await listLeaks(fixture),
    }).toEqual({
        retrying: {
            status: "pending",
            reason: "Retrying",
            isErased: false,
            attempts: ["deferred"],
        },
        sendings: [
            {
                status: "sent",
                reason: "Synced",
                isErased: true,
                attempts: ["deferred", "sent"],
            },
            {
                status: "failed",
                reason: "MESSAGE_INVALID",
                isErased: true,
                attempts: ["failed"],
            },
            {
                status: "failed",
                reason: "PROVIDER_EXHAUSTED",
                isErased: true,
                attempts: Array.from({ length: 8 }, () => "deferred"),
            },
        ],
        texts: Array.from({ length: 11 }, () => TEXT),
        leaking: [],
    });
});

test("email the person of the home", async () => {
    // let a member send messages, defer an email to the owner, and change the owner's address
    const fixture = await TestMessage.open({ mails: [THROTTLED, "sent"] });
    const { owner, universe } = fixture.space;
    const sender = await fixture.member([message.permission("read"), message.permission("create")]);
    const date = fixture.clock.now();
    const id = await fixture.email(CONTENT);
    await fixture.simulation.idle();
    await universe.storage.database.transaction(
        async (transaction) =>
            await transaction
                .update(user.table)
                .set({ email: "owner.new@example.com" })
                .where(eq(user.table.id, owner.id)),
    );
    await fixture.retry(id);

    // refuse an email to another person, as the owner and as a member who may send messages
    const stranger = await universe.signIn("stranger@example.com");
    const to = { channel: "email", user: stranger.id } as const;
    const refused = [
        await refusal(fixture.send(to, CONTENT)),
        await refusal(fixture.send(to, CONTENT, fixture.space.person(sender))),
    ];
    await fixture.simulation.idle();

    // send each try to the owner's address of its time, and nothing to the other person
    const unknown = ["NOT_FOUND", "OBJECT_NOT_FOUND", `user '${stranger.id}' not found`];
    const mail = {
        subject: CONTENT.subject,
        text: CONTENT.text,
        key: id,
        date,
    };
    expect({ sending: await fixture.sending(id), refused, sent: fixture.mails.sent }).toEqual({
        sending: {
            status: "sent",
            reason: "Synced",
            isErased: true,
            attempts: ["deferred", "sent"],
        },
        refused: [unknown, unknown],
        sent: [
            { ...mail, to: OWNER_EMAIL },
            { ...mail, to: "owner.new@example.com" },
        ],
    });
});

test("unsubscribe gone browsers", async () => {
    // push to a browser the push service answers as gone
    const fixture = await TestMessage.open({ pushes: [410] });
    const { to } = await fixture.browser("/subscriptions/1");
    const id = await fixture.send(to, { channel: "push", data: {}, urgency: "normal", ttl: 60 });
    await fixture.simulation.idle();

    // fail it as gone, and start the browser's unsubscription as the space
    const rows = await fixture.space.database.select().from(task.run.table);
    const started = rows.map((row) => Table.record(task.run.table, row));
    expect({
        sending: await fixture.sending(id),
        started: started.map((row) => ({
            input: row["input"],
            actor: row.actor,
        })),
    }).toEqual({
        sending: {
            status: "failed",
            reason: "RECIPIENT_GONE_NOT_FOUND",
            isErased: true,
            attempts: ["failed"],
        },
        started: [
            {
                input: {
                    call: client.call("unsubscribe", { id: to.client, scope: to.user }),
                },
                actor: principal.space.reference(Scope.universe.id, fixture.space.id),
            },
        ],
    });
});

test("show desktop messages and sign pushes", async () => {
    // send an email and show a desktop message on the owner's client, received twice alike
    const fixture = await TestMessage.open();
    const messages = fixture.owner.client(messagePackage);
    const receive = (id: string) =>
        messages.message.receive({
            scope: fixture.space.id,
            id: message.identifier(id),
        });
    const email = await fixture.email(CONTENT);
    const desktop = await fixture.send({
        channel: "desktop",
        client: fixture.space.owner.clientId,
    });
    const foreign = await fixture.send({ channel: "desktop", client: CLIENT });
    await receive(desktop);
    await receive(desktop);

    // refuse a receipt off a desktop or on another client, and mark the desktop one delivered
    const refused = [await refusal(receive(email)), await refusal(receive(foreign))];
    const [shown] = await fixture.space.database
        .select({ status: message.table.status, ciphertext: message.table.ciphertext })
        .from(message.table)
        .where(eq(message.table.id, desktop));

    // push to a subscribed browser without content, and to a client receiving no pushes
    const { to: empty } = await fixture.browser("/1");
    const pushes = [
        await refusal(fixture.send(empty)),
        await refusal(fixture.send({ ...empty, client: CLIENT })),
    ];

    // read the server key, push once to a subscribed browser, and read the key the push service's post carries
    const { key } = await messages.message.serverKey({ scope: fixture.space.id });
    const { to } = await fixture.browser("/subscriptions/1");
    await fixture.send(to, { channel: "push", data: {}, urgency: "normal", ttl: 60 });
    await fixture.simulation.idle();
    const signed = fixture.pushes.requests.map((request) =>
        request.headers.get("authorization")?.split(", k=").at(1),
    );

    expect({ refused, shown, pushes, signed }).toEqual({
        refused: [
            [
                "PRECONDITION_FAILED",
                "MESSAGE_BLOCKED",
                `cannot receive message '${email}': not a sent desktop message`,
            ],
            [
                "FORBIDDEN",
                "CLIENT_DENIED",
                `message '${foreign}' is forbidden: shows on another client`,
            ],
        ],
        shown: { status: "delivered", ciphertext: null },
        pushes: [
            ["BAD_REQUEST", "CONTENT_REQUIRED", "encrypted push content is required"],
            [
                "NOT_FOUND",
                "RECIPIENT_GONE_NOT_FOUND",
                `push subscription of client '${CLIENT}' not found`,
            ],
        ],
        // sign the push service's post with the server key
        signed: [key],
    });
});

test("require a push provider", async () => {
    // serve a machine sending email alone
    const fixture = await TestMessage.open({ server: EMAIL_ONLY });
    const messages = fixture.owner.client(messagePackage);
    const to = { channel: "push", client: CLIENT, user: fixture.space.owner.id } as const;

    // refuse the server key and a push
    const unsupported = [
        "NOT_IMPLEMENTED",
        "CHANNEL_UNSUPPORTED",
        "sending push messages on this machine is not supported",
    ];
    expect([
        await refusal(messages.message.serverKey({ scope: fixture.space.id })),
        await refusal(fixture.send(to, { channel: "push", data: {}, urgency: "normal", ttl: 60 })),
    ]).toEqual([unsupported, unsupported]);
});
