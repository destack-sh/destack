import { none } from "@destack/access";
import { argument, Localization, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { field } from "../field/index.ts";
import { defineObject, device, type ObjectType } from "../object/index.ts";
import { archivable, trashable } from "../trait/index.ts";
import type { MethodMessage } from "./message.ts";

/** The cards of a device, which archive, delete to a trash, and verify. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: device,
        fields: { title: field.string(schema.string()) },
        access: {
            permissions: { write: none() },
        },
        traits: [archivable({ by: "write" }), trashable({ within: { days: 30 }, by: "write" })],
    },
    (method) => ({
        verify: method.mutation({
            title: t`Verify`,
            permission: "write",
            success: t`${argument("objects")} verified`,
        }),
        ping: method.mutation({ title: t`Ping`, permission: "write" }),
        remove: method.delete({ title: t`Remove` }),
        add: method.create({ title: t`New card` }),
    }),
);

/** Render every message of a method in English over some objects of a type. */
function rendered(type: ObjectType, method: string, count: number): Record<string, string> {
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const render = (which: MethodMessage) =>
        localization.render(type.message(method, which, type.amount(count)));

    return {
        title: render("title"),
        question: render("question"),
        success: render("success"),
        failure: render("failure"),
        event: render("event"),
    };
}

test("read built-in messages by kind", () => {
    // render each form, the renderer isolating every value it fills in
    expect({
        archive: rendered(card, "archive", 1),
        delete: rendered(card, "delete", 3),
    }).toEqual({
        archive: {
            title: "Archive",
            question: "Archive ⁨card⁩?",
            success: "⁨Card⁩ archived",
            failure: "Could not archive ⁨card⁩",
            event: "archived ⁨card⁩",
        },
        // a deletion on a type with a trash moves to it
        delete: {
            title: "Delete",
            question: "Move ⁨3 ⁨cards⁩⁩ to trash?",
            success: "⁨3 ⁨cards⁩⁩ moved to trash",
            failure: "Could not move ⁨3 ⁨cards⁩⁩ to trash",
            event: "moved ⁨3 ⁨cards⁩⁩ to trash",
        },
    });
});

test("read custom messages as declared, else by an outcome kind, else around the title", () => {
    expect({
        verify: rendered(card, "verify", 2),
        ping: rendered(card, "ping", 2),
        remove: rendered(card, "remove", 1),
        add: rendered(card, "add", 1),
    }).toEqual({
        verify: {
            title: "Verify",
            question: "⁨Verify⁩?",
            success: "⁨2 ⁨cards⁩⁩ verified",
            failure: "“⁨Verify⁩” did not work",
            event: "ran “⁨Verify⁩”",
        },
        ping: {
            title: "Ping",
            question: "⁨Ping⁩?",
            success: "⁨Ping⁩: done",
            failure: "“⁨Ping⁩” did not work",
            event: "ran “⁨Ping⁩”",
        },
        // a deletion and a creation with their own titles keep their kinds' messages
        remove: {
            title: "Remove",
            question: "Move ⁨card⁩ to trash?",
            success: "⁨Card⁩ moved to trash",
            failure: "Could not move ⁨card⁩ to trash",
            event: "moved ⁨card⁩ to trash",
        },
        add: {
            title: "New card",
            question: "Create ⁨card⁩?",
            success: "⁨Card⁩ created",
            failure: "Could not create ⁨card⁩",
            event: "created ⁨card⁩",
        },
    });
});

test("read a method's message kind, a deletion with a trash as moving to it", () => {
    expect(
        ["archive", "delete", "remove", "add", "verify"].map((name) => card.messageKind(name)),
    ).toEqual(["archive", "trash", "trash", "create", "custom"]);
});
