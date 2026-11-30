import { principal, through, union } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import {
    defineObject,
    definePackage,
    field,
    nested,
    type ObjectType,
    shareable,
    tagging,
    ListPage,
} from "../src/index.ts";
import objectPackage from "../src/package.ts";
import { TestObjectStore, testIdentity } from "../src/test/index.ts";
import { users } from "./fixture/user.ts";

/** Tasks, each extending at most one object of any type, or none. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
        scope: [principal.space],
        fields: {
            title: field.string(schema.string().min(1)),
            status: field.enum({ open: { title: t`Open` }, done: { title: t`Done` } }),
        },
        access: {
            // read and write a task as its object's readers and writers, else as the space's
            permissions: {
                read: union(through("parent", "read"), through("scope", "read")),
                write: union(through("parent", "write"), through("scope", "write")),
            },
        },
        traits: [nested({ in: "any", once: true, optional: true, add: "write" })],
    },
    (method) => ({ create: method.create("write"), delete: method.delete("write") }),
);

/** Emails, which can be tasks. */
const email = defineObject(
    {
        name: "email",
        plural: "emails",
        title: t`${plural(argument("count"), { one: "Email", other: "Emails" })}`,
        scope: [principal.space],
        fields: { subject: field.string(schema.string().min(1)) },
        attachments: [task.extend({ by: "write" })],
        traits: [shareable({})],
    },
    (method) => ({ create: method.create("write"), delete: method.delete("write") }),
);

/** Notes, which can be tasks too. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
        scope: [principal.space],
        fields: { text: field.string(schema.string().min(1)) },
        attachments: [task.extend({ by: "write" })],
        traits: [shareable({})],
    },
    (method) => ({ create: method.create("write") }),
);

/** Emails and notes that can be tasks, beside the platform's own types. */
const mailPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), task, email, note],
});

/** The identifier and the shown field of an included object, without its record columns. */
const Picked = schema
    .looseObject({
        id: schema.string(),
        title: schema.string().exactOptional(),
        subject: schema.string().exactOptional(),
        text: schema.string().exactOptional(),
    })
    .transform(({ id, title, subject, text }) => ({
        id,
        ...(title === undefined ? {} : { title }),
        ...(subject === undefined ? {} : { subject }),
        ...(text === undefined ? {} : { text }),
    }));

/** Open alice's space with the mail package, and a client and request maker for it. */
async function open() {
    const objects = await TestObjectStore.open({
        packages: [mailPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const mail = objects.as(users.alice).client(mailPackage);
    const request = () => ({
        requestId: RequestId.create(objects.environment),
        scope: objects.scope,
    });

    return {
        objects,
        mail,
        request,
        [Symbol.asyncDispose]: () => objects[Symbol.asyncDispose](),
    };
}

test("extend an email with one task, read it from the email, and delete it with the email", async () => {
    // make an email a task, then try to make it a task again
    await using store = await open();
    const { mail, request } = store;
    const invoice = await mail.email.create({ ...request(), subject: "Invoice" });
    const pay = await mail.task.create({
        ...request(),
        ...parent(email, invoice.id),
        title: "Pay",
        status: "open",
    });
    const again = await refusal(
        mail.task.create({
            ...request(),
            ...parent(email, invoice.id),
            title: "Pay twice",
            status: "open",
        }),
    );

    // read the email with its task, then delete the email
    const read = await mail.email.list({ scope: store.objects.scope, with: { task: true } });
    await mail.email.delete({ ...request(), id: invoice.id });
    const left = await mail.task.list({ scope: store.objects.scope });

    expect({
        task: Picked.parse(
            ListPage.expand(read).find((item) => item["id"] === invoice.id)?.["task"],
        ),
        again,
        left: left.items.length,
    }).toEqual({
        task: { id: pay.id, title: "Pay" },
        again: ["CONFLICT", "OBJECT_EXISTS", "'task' with the same 'parent' already exists"],
        left: 0,
    });
});

test("read each task's object across types, none for a task of its own", async () => {
    // make an email and a note tasks, and keep a third task on its own
    await using store = await open();
    const { mail, request } = store;
    const invoice = await mail.email.create({ ...request(), subject: "Invoice" });
    const idea = await mail.note.create({ ...request(), text: "Idea" });
    const pay = await mail.task.create({
        ...request(),
        ...parent(email, invoice.id),
        title: "Pay",
        status: "open",
    });
    const draft = await mail.task.create({
        ...request(),
        ...parent(note, idea.id),
        title: "Draft",
        status: "done",
    });
    const call = await mail.task.create({ ...request(), title: "Call", status: "open" });

    // read every task with its object
    const read = await mail.task.list({ scope: store.objects.scope, with: { parent: true } });
    const parentOf = (id: string) =>
        Picked.nullable().parse(
            ListPage.expand(read).find((item) => item["id"] === id)?.["parent"],
        );

    expect([parentOf(pay.id), parentOf(draft.id), parentOf(call.id)]).toEqual([
        { id: invoice.id, subject: "Invoice" },
        { id: idea.id, text: "Idea" },
        null,
    ]);
});

test("find the emails that are open tasks", async () => {
    // make one email an open task, another a done one, and leave a third alone
    await using store = await open();
    const { mail, request } = store;
    const subjects = ["Invoice", "Receipt", "Newsletter"];
    const [invoice, receipt] = await Promise.all(
        subjects.map((subject) => mail.email.create({ ...request(), subject })),
    );
    for (const [each, status] of [
        [invoice, "open"],
        [receipt, "done"],
    ] as const) {
        await mail.task.create({
            ...request(),
            ...parent(email, each?.id ?? ""),
            title: "Do",
            status,
        });
    }

    // list the emails whose task is open
    const tasked = await mail.email.list({
        scope: store.objects.scope,
        where: { task: { status: "open" } },
    });

    expect(tasked.items.map((item) => item.subject)).toEqual(["Invoice"]);
});

test("refuse attaching a type a host has once, and extending with one it has many of", () => {
    expect(
        [() => task.attach({ by: "write" }), () => tagging.extend({ by: "write" })].map(
            (declare) => {
                try {
                    declare();

                    return "declared";
                } catch (error) {
                    return String(error);
                }
            },
        ),
    ).toEqual([
        "TypeError: object 'task' is once per parent: extend with it",
        "TypeError: object 'tagging' is not once per parent: attach it",
    ]);
});

/** Point at an object of a type as a parent. */
function parent(type: ObjectType, id: string) {
    return { parent: { packageId: type.policy.definition.packageId, type: type.name, id } };
}
