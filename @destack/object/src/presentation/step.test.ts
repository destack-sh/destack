import { principal } from "@destack/access";
import { TABLE } from "@destack/db";
import { argument, plural, SOURCE_LOCALIZATION, t } from "@destack/locale";
import { Sandbox, SandboxName } from "@destack/package";
import type { Step } from "@destack/resource";
import { expect, test } from "@destack/test";
import { defineObject, field } from "../index.ts";
import { compareSandbox } from "../inspect/sandbox.ts";
import { space } from "../test/space.ts";
import { StepDescription, type StepText } from "./step.ts";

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

/** Write texts in the source language, without the marks around their values. */
function write(texts: readonly StepText[]): string[] {
    return texts.map((text) =>
        (typeof text === "string" ? text : SOURCE_LOCALIZATION.render(text)).replaceAll(
            /[\u2068\u2069]/gu,
            "",
        ),
    );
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
    const texts = [...steps, ...reading].map((step) =>
        StepDescription.request(step, () => undefined),
    );

    expect(write(texts)).toEqual([
        "Run as a program on the computer",
        "Connect to api.example.org",
        "Connect to any address",
        "Receive connections on the computer",
        "Read and change the folders you choose",
        "Read the environment variable HOME",
        "Run the command git",
        "Use your camera",
        "Use your microphone",
        "See your location",
        "Record your screen",
        "Read your clipboard",
        "Fill your screen",
        "Use your MIDI devices",
        "Use your USB devices",
        "Use your input devices, such as game controllers",
        "Use your serial ports",
        "Use your Bluetooth devices",
        "Keep your screen on",
        "See when you are away",
        "See the fonts on your device",
        "Place windows on all your screens",
        "Use your virtual and augmented reality devices",
        "Read the folders you choose",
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
    const texts = steps.map((step) =>
        StepDescription.request(step, (reference) =>
            reference.type === type ? mailbox : undefined,
        ),
    );

    expect(write(texts)).toEqual([
        "See mailboxes",
        "See mailboxes, for each person",
        'See mailboxes, where {"color":"red"}, for each person, across the account',
        "See and change everything that you can.",
        "See the titles of everything that you can see.",
        `access/space/space/${packageId}/letter/read: request read on letter`,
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
    const texts = steps.flatMap((step) => StepDescription.deletions(step, [mailbox]));

    expect(write(StepDescription.distinct(texts))).toEqual([
        "Delete all mailboxes",
        "Delete the field “Color” of all mailboxes",
        "Delete the field “Owner” of all mailboxes",
        "Convert the field “cursor” of all mailboxes, which can lose values",
        "table/example__other: drop table",
        "bucket/files: retire",
    ]);
});
