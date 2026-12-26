import { principal, relation } from "@destack/access";
import { space } from "@destack/account/object";
import { TestDatabase } from "@destack/db/test";
import { waitAborted, yieldToEventLoop } from "@destack/environment";
import { argument, plural, t } from "@destack/locale";
import { Installation } from "@destack/installation/object";
import { controlled, defineObject, field, ObjectConnectionState } from "@destack/object";
import { ObjectRemote, Observable, Subscription } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { Identifier, present } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, refusal, test, vi } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { CommandContext } from "../command/context.ts";
import { decodeChunks, TestCli } from "../test/cli.ts";
import { ObjectWatch } from "./status.ts";

/** A mailbox a person signs in to. */
const mailbox = defineObject({
    name: "mailbox",
    plural: "mailboxes",
    title: t`${plural(argument("count"), { one: "mailbox", other: "mailboxes" })}`,
    scope: space,
    fields: { owner: field.reference(principal.user).caller(), name: field.string() },
    access: {
        permissions: { read: relation("owner"), write: relation("owner") },
        reserved: ["read", "write"],
    },
    traits: [controlled({ conditions: { authorized: "mailbox" }, stalls: ["Pending", "Expired"] })],
});

test("wait for a sign-in the person opens", async () => {
    // wait on a pending mailbox which its person signs in to
    const pending = { status: "unknown", reason: "Pending", message: "waiting for you" };
    const expired = { status: "unknown", reason: "Expired", message: "the code expired" };
    const { decision } = Installation.waitingForReplica("latest");
    const looking = present(decision, "the decision of a waiting installation");
    const current = { status: "true", reason: "Synced", message: "" };
    const page = "https://mail.example/sign-in";
    const blocked = ["PRECONDITION_FAILED", "COMMAND_BLOCKED"];
    const refused = "cannot wait on mailbox 'Work'";

    expect({
        asked: await settle([pending, current], page, "yes\n", true),
        disguised: await settle(
            [pending, current],
            "https://google.com@evil.example/\u001B[2K",
            "yes\n",
            true,
        ),
        followed: await settle([looking, current], undefined, ""),
        signedIn: await settle([pending, pending, current], page, "yes\n"),
        expired: await refusal(settle([pending, expired], page, "yes\n")),
        unopened: await refusal(settle([pending, current], page, "no\n")),
        unanswered: await refusal(settle([pending, current], page, "")),
        pageless: await refusal(settle([pending, current], undefined, "yes\n")),
    }).toEqual({
        asked: {
            output: "   Waiting  mailbox 'Work': waiting for you\n",
            asked: `         ?  The app asks to open a page:\n  mail.example\n  ${page}\nOpen it? yes/no: `,
            opened: [page],
        },
        disguised: {
            output: "   Waiting  mailbox 'Work': waiting for you\n",
            asked: "         ?  The app asks to open a page:\n  evil.example\n  https://google.com@evil.example/%1B[2K\nOpen it? yes/no: ",
            opened: ["https://google.com@evil.example/%1B[2K"],
        },
        followed: {
            output: "Waiting  mailbox 'Work': looking up its release on channel 'latest'\n",
            asked: "",
            opened: [],
        },
        signedIn: {
            output: "Waiting  mailbox 'Work': waiting for you\n",
            asked: "",
            opened: [page],
        },
        expired: [...blocked, `${refused}: the code expired, so open '${page}'`],
        unopened: [...blocked, `${refused}: waiting for you, so open '${page}'`],
        unanswered: [...blocked, `${refused}: waiting for you, so open '${page}'`],
        pageless: [...blocked, `${refused}: waiting for you`],
    });
});

/** Refuse to open the device. */
function unopened(): Promise<never> {
    return Promise.reject(new TypeError("the watch opened the device"));
}

/** Watch a mailbox through some conditions, answering what its command prints and opens. */
async function settle(
    conditions: readonly Readonly<Record<string, string>>[],
    page: string | undefined,
    answer: string,
    isTerminal = false,
) {
    // open the device's mailboxes
    const simulation = testSimulation();
    const environment = simulation.environment("terminal");
    const scope = Identifier.create("space", environment);
    const storage = await TestDatabase.create(DeviceReplica.tables({ type: mailbox }), {
        environment,
    });
    await DeviceReplica.migrate(storage.database, scope, { type: mailbox });
    const owner = principal.user.reference(
        Scope.universe.id,
        Identifier.create("user", environment),
    );
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { type: mailbox },
        scope,
        caller: owner,
        remote: {
            ...ObjectRemote.unanswered(),
            connection: new Observable(ObjectConnectionState.online),
        },
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });

    // answer the mailbox at each condition, then nothing new
    const id = Identifier.create("mailbox", environment);
    vi.spyOn(client.$source, "rows").mockImplementation(() =>
        Subscription.from({
            ready: Promise.resolve(),
            read: async () => [],
            latest: () => undefined,
            async *watch(signal) {
                for (const [sequence, condition] of conditions.entries()) {
                    const authorized = { ...condition, observedGeneration: 1, changedAt: 0 };
                    const row = { id, scope, owner, name: "Work", generation: 1 };
                    yield {
                        value: [{ ...row, conditions: { authorized } }],
                        position: { log: "mailboxes", epoch: "0", sequence },
                        isComplete: true,
                    };
                    await yieldToEventLoop();
                }
                await waitAborted(signal);
            },
            close: async () => {},
        }),
    );

    // watch it as a command does
    const process = TestCli.process({ NO_COLOR: "1" }, environment, {
        stdin: answer,
        ...(isTerminal ? { terminal: { columns: 100, rows: 40 } } : {}),
    });
    await using context = new CommandContext(unopened, unopened, undefined, {
        ...environment,
        process,
    });
    await new ObjectWatch(mailbox, client, id, context, page).settle(false, false);

    return {
        output: decodeChunks(process.stdout.chunks),
        asked: decodeChunks(process.stderr.chunks),
        opened: simulation.opener.opened("terminal"),
    };
}
