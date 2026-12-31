import { principal } from "@destack/access";
import { TABLE } from "@destack/db";
import { argument, type Message, plural, SOURCE_LOCALIZATION, t } from "@destack/locale";
import { Sandbox, SandboxName } from "@destack/package";
import type { Step } from "@destack/resource";
import { expect, test } from "@destack/test";
import { defineObject, field } from "../index.ts";
import { compareSandbox } from "../inspect/sandbox.ts";
import { space } from "../test/space.ts";
import type { AccessPresentation } from "./access.ts";
import { StepDescription } from "./step.ts";

/** Mailboxes with a labeled field, a labeled reference and a field without a label. */
const mailbox = defineObject({
    name: "mailbox",
    plural: "mailboxes",
    title: t`${plural(argument("count"), { one: "mailbox", other: "mailboxes" })}`,
    scope: space,
    fields: {
        color: field.string().labeled(t.context("label")`Color`),
        owner: field.reference(principal.user).labeled(t.context("label")`Owner`),
        cursor: field.string(),
    },
    access: { permissions: {} },
});

/** Write a text in the source language, without the marks around its values. */
function write(text: Message | string): string {
    const written = typeof text === "string" ? text : SOURCE_LOCALIZATION.render(text);

    return written.replaceAll(/[\u2068\u2069]/gu, "");
}

/** Write each access as its things, their icon, its actions and its limits. */
function rows(access: readonly AccessPresentation[]) {
    return access.map(({ title, icon, actions, limits }) => [
        write(title),
        icon,
        actions.join(", "),
        ...limits.map((limit) => write(limit)),
    ]);
}

/** Ask for a permission in a step. */
const ask = (target: string, detail: string, fields?: Step["fields"]): Step => ({
    action: "grant",
    target: `access/${target}`,
    risk: "privileged",
    detail: `request ${detail}`,
    ...(fields === undefined ? {} : { fields }),
});

/** Delete or change something in a step. */
const drop = (target: string, detail: string, fields?: Step["fields"]): Step => ({
    action: fields === undefined ? "delete" : "replace",
    target,
    risk: "destructive",
    detail,
    ...(fields === undefined ? {} : { fields }),
});

test("describe each ability a sandbox asks for", () => {
    // ask for every ability at once
    const abilities = Object.fromEntries(SandboxName.options.map((name) => [name, {}]));
    const { steps } = compareSandbox(
        {},
        Sandbox.parse({
            ...abilities,
            network: { connect: ["api.example.org", "*"] },
            files: { access: "write" },
            env: { names: ["HOME"] },
            run: { commands: ["git"] },
        }),
    );
    const reading = compareSandbox({}, { files: { access: "read" } }).steps;
    const access = [...steps, ...reading].map((step) =>
        StepDescription.access(step, () => undefined),
    );

    expect(rows(access)).toEqual([
        ["programs on the computer", "terminal", "run"],
        ["api.example.org", "globe", "connect"],
        ["any address", "globe", "connect"],
        ["connections to the computer", "plug", "receive"],
        ["the folders you choose", "folder", "read, write"],
        ["HOME", "variable", "read", "Environment variable"],
        ["git", "terminal", "run", "Command"],
        ["your camera", "camera", "use"],
        ["your microphone", "mic", "use"],
        ["your location", "map-pin", "read"],
        ["your screen", "monitor", "record"],
        ["your clipboard", "clipboard", "read"],
        ["your whole screen", "maximize", "use"],
        ["your MIDI devices", "piano", "use"],
        ["your USB devices", "usb", "use"],
        ["your input devices, such as game controllers", "gamepad-2", "use"],
        ["your serial ports", "cable", "use"],
        ["your Bluetooth devices", "bluetooth", "use"],
        ["your screen", "sun", "wake"],
        ["when you are away", "clock", "read"],
        ["fonts on your device", "type", "read"],
        ["windows on all your screens", "app-window", "place"],
        ["your virtual and augmented reality devices", "glasses", "use"],
        ["the folders you choose", "folder", "read"],
    ]);
});

test("describe a permission with what limits it", () => {
    // ask for a permission as the space and for each person, a condition, everything and an unknown type
    const { packageId, type } = mailbox.typeReference;
    const steps = [
        ask(`space/space/${packageId}/${type}/read`, "read on mailbox"),
        ask(`user/space/${packageId}/${type}/read`, "read on mailbox for each person"),
        ask(
            `user/account/${packageId}/${type}/read`,
            'read on mailbox where {"color":"red"} for each person in its account',
            { where: { before: null, after: { color: "red" } } },
        ),
        ask("user/space/*", "every permission for each person"),
        ask("space/space/*/present", "present on every type"),
        ask(`space/space/${packageId}/letter/read`, "read on letter"),
    ];
    const access = steps.map((step) =>
        StepDescription.access(step, (reference) =>
            reference.type === type ? mailbox : undefined,
        ),
    );

    expect(rows(access)).toEqual([
        ["mailboxes", undefined, "read"],
        ["mailboxes", undefined, "read", "For each person"],
        [
            "mailboxes",
            undefined,
            "read",
            "Only some items",
            "For each person",
            "In the whole account",
        ],
        ["everything you have access to", "layers", "*"],
        ["titles of everything you have access to", "layers", "read"],
        ["letter.read", undefined, ""],
    ]);
});

test("describe what a database's steps delete", () => {
    // delete a table with its constraint, delete and convert fields, and take an unknown table and step
    const table = mailbox.table[TABLE].sqlName;
    const text = { type: "text", kind: "text", nullable: true };
    const steps = [
        drop(`table/${table}/constraint/owner`, "drop foreign key owner"),
        drop(`table/${table}`, "drop table"),
        drop(`table/${table}`, "rebuild table", {
            color: { before: text, after: null },
            ownerId: { before: text, after: null },
            cursor: { before: text, after: { type: "integer" } },
            size: { before: null, after: text },
        }),
        drop("table/example__other", "drop table"),
        drop("bucket/files", "retire"),
    ];
    const deletions = steps.flatMap((step) => StepDescription.deletions(step, [mailbox]));

    const written = StepDescription.distinct(deletions).map((each) => ({
        ...each,
        title: write(each.title),
        ...(each.field === undefined ? {} : { field: write(each.field) }),
    }));
    expect(written).toEqual([
        { title: "mailboxes", isPartial: false },
        { title: "mailboxes", field: "Color", isPartial: false },
        { title: "mailboxes", field: "Owner", isPartial: false },
        { title: "mailboxes", field: "cursor", isPartial: true },
        { title: "table/example__other: drop table", isPartial: false },
        { title: "bucket/files: retire", isPartial: false },
    ]);
});
