import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { defineWebhook, StandardSignature } from "@destack/object";
import { ResourceHandle, type Secret } from "@destack/resource";
import { describeWorkflow } from "../inspect/index.ts";
import { defineWorkflow } from "../workflow/workflow.ts";
import { ChangeTrigger, ScheduleTrigger, WebhookTrigger } from "./trigger.ts";
import { NO_OUTPUT } from "../workflow/workflow.ts";
import { t } from "@destack/locale";
import { note } from "../../tests/fixture/workflow.ts";

/** The module the tests declare their workflows in: this package. */
const MODULE = { package: import.meta.destack.package };

/** Deliveries of payments, signed with a bound secret. */
const payments = defineWebhook(
    {
        name: "payments",
        signature: new StandardSignature(),
        secret: new ResourceHandle<Secret>(MODULE.package, "payments-secret"),
    },
    MODULE,
);

/** Summarise a note each morning, as notes are published and per payment. */
const summarize = defineWorkflow(
    {
        name: "summarize",
        title: t`Summarize`,
        input: schema.object({ id: schema.string() }),
        triggers: [
            {
                name: "daily",
                kind: "schedule",
                schedule: {
                    timing: { timing: "cron", cron: "0 9 * * *", timezone: "UTC" },
                    concurrency: "forbid",
                    deadline: 60_000,
                },
                input: (occurrence) => ({ id: String(occurrence.at) }),
            },
            {
                name: "published",
                kind: "change",
                change: {
                    object: note,
                    where: { status: "published" },
                    operations: ["create", "update"],
                },
                input: (change) => ({ id: schema.string().parse(change.after?.["id"]) }),
            },
            {
                name: "paid",
                kind: "webhook",
                webhook: payments,
                input: (delivery) => ({ id: delivery.id }),
            },
        ],
        output: NO_OUTPUT,
    },
    MODULE,
);

test("describe triggers", () => {
    expect(describeWorkflow(summarize).triggers).toEqual([
        {
            name: "daily",
            kind: "schedule",
            schedule: {
                timing: { timing: "cron", cron: "0 9 * * *", timezone: "UTC" },
                concurrency: "forbid",
                deadline: 60_000,
            },
        },
        {
            name: "published",
            kind: "change",
            change: {
                object: { packageId: note.package.id, name: "note" },
                where: { status: "published" },
                operations: ["create", "update"],
                from: "now",
                actor: "package",
            },
        },
        {
            name: "paid",
            kind: "webhook",
            webhook: { packageId: MODULE.package.id, name: "payments" },
        },
    ]);
});

test("refuse snapshot creation triggers", () => {
    expect(
        () =>
            new ChangeTrigger("removed", {
                change: { object: note, operations: ["delete"], from: "snapshot" },
                input: () => ({ id: "" }),
            }),
    ).toThrow(
        "trigger 'removed' starts with a snapshot of created rows but does not fire on creations",
    );
});

test("refuse snapshot actor triggers", () => {
    expect(
        () =>
            new ChangeTrigger("seeded", {
                change: { object: note, operations: ["create"], from: "snapshot", actor: "change" },
                input: () => ({ id: "" }),
            }),
    ).toThrow(
        "trigger 'seeded' acts for each change's actor but starts with a snapshot, whose rows have none",
    );
});

test("refuse agent triggers on a field without subjects", () => {
    expect(
        () =>
            new ChangeTrigger("titled", {
                change: { object: note, operations: ["create"], actor: { field: "title" } },
                input: () => ({ id: "" }),
            }),
    ).toThrow(
        new TypeError(
            "trigger 'titled' acts as the agent in 'title', which is not a subject field of 'note'",
        ),
    );
});

test("key events in log order", () => {
    // key an occurrence by its time, a delivery by its parameters and sender, and a change by its position and row
    const delivery = {
        id: "d-1",
        event: "push",
        payload: null,
        parameters: { repository: "a" },
        receivedAt: 1,
    };
    expect([
        ScheduleTrigger.key({ at: 1_700_000_000_000 }),
        WebhookTrigger.key(delivery),
        changeKey("e1", 42, "note-1"),
    ]).toEqual(["0001700000000000", '{"repository":"a"} d-1', "e1/0000000000000042/note-1"]);

    // order changes by epoch, by sequence across digit counts and by snapshot row
    const ordered = [
        changeKey("e1", 9),
        changeKey("e1", 10),
        changeKey("e1", 10, "a"),
        changeKey("e2", 1),
    ];
    expect(ordered.toReversed().toSorted()).toEqual(ordered);
});

/** Key a created change at a log position, at a snapshot row when given. */
function changeKey(epoch: string, sequence: number, id?: string): string {
    return ChangeTrigger.key({
        position: { log: "log-1", epoch, sequence },
        operation: "create",
        ...(id === undefined ? {} : { key: { id } }),
    });
}
