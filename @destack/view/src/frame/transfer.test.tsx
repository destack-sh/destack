import { principal, relation } from "@destack/access";
import { space } from "@destack/account/object";
import { TestDatabase } from "@destack/db/test";
import { argument, plural, t } from "@destack/locale";
import {
    defineObject,
    definePackage,
    field,
    file,
    link,
    type ObjectType,
    presentable,
    Transfer,
} from "@destack/object";
import { Submission } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { TestObjectStore, testIdentity } from "@destack/object/test";
import { schema } from "@destack/schema";
import { type ObjectReference, Scope } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { ActionHost, ActionRegistry } from "../page/action.ts";
import { MountRoot } from "../page/mount.ts";
import { testWorld } from "../test/browser.ts";
import { testMount } from "../test/frame.ts";
import { render } from "../test/index.ts";
import { acceptsTransfer, connectTransfer, createFrom } from "./transfer.ts";

/** The person. */
const PERSON = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000003",
);

/** A plan that people create and read, and link to other objects. */
const plan = defineObject(
    {
        name: "plan",
        plural: "plans",
        title: t`${plural(argument("count"), { one: "plan", other: "plans" })}`,
        scope: [principal.space],
        fields: {
            owner: field
                .reference(principal.user)
                .caller()
                .labeled(t`owner`),
            title: field.string(schema.string()).labeled(t`title`),
        },
        attachments: [link.attach({ by: "write" })],
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
        traits: [presentable({})],
    },
    (method) => ({
        list: method.list(),
        create: method.create({ title: t`New plan` }),
    }),
);

/** Declare a report with attachments. */
function reportWith(attachments: ObjectType["attachments"]): ObjectType {
    return defineObject({
        name: "report",
        plural: "reports",
        title: t`${plural(argument("count"), { one: "report", other: "reports" })}`,
        scope: space,
        fields: { title: field.string(schema.string().min(1)) },
        attachments,
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
    });
}

test("accept what a type attaches", () => {
    // read objects, a picture and both for each type
    const types = [
        reportWith([]),
        reportWith([link.attach({ by: "write" })]),
        reportWith([link.attach({ by: "write", types: { target: ["self"] } })]),
        reportWith([file.attach({ by: "write" })]),
    ];
    const accepted = types.map((type) => [
        acceptsTransfer(type, ["object"]),
        acceptsTransfer(type, ["image/png"]),
        acceptsTransfer(type, ["object", "image/png"]),
    ]);

    expect(accepted).toEqual([
        [false, false, false],
        [true, false, true],
        [false, false, false],
        [false, true, true],
    ]);
});

test("open a new object whose link is refused", async () => {
    // serve plans, and open them on the person's device
    const { simulation, tab } = testWorld();
    const served = definePackage({ ...testIdentity, objects: [plan] });
    const home = await TestObjectStore.open({ simulation, packages: [served] });
    onTestFinished(() => home[Symbol.asyncDispose]());
    const { scope } = home;
    const environment = simulation.environment("view");
    const objects = { plan, link, file };
    const storage = await TestDatabase.create(DeviceReplica.tables(objects), { environment });
    await DeviceReplica.migrate(storage.database, scope, objects);
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects,
        scope,
        caller: PERSON,
        remote: home.as(PERSON).connect(served, { scope }),
    });
    const closing = new AbortController();
    const run = client.$run(closing.signal).catch(() => undefined);
    onTestFinished(async () => {
        closing.abort();
        await run;
        await client.$close();
        await storage.close();
    });
    await client.$ready;
    const subscription = client.$collection(plan).findMany().subscribe();
    onTestFinished(() => subscription.close());

    // refuse each link
    const call = client.$call.bind(client);
    vi.spyOn(client, "$call").mockImplementation((object, name, input) => {
        if (object.same(link)) {
            const refusal = Promise.reject<unknown>(new TypeError("the link is refused"));

            return new Submission(Promise.resolve(undefined), refusal);
        }

        return call(object, name, input);
    });

    // take transfers on a page
    const actions = new ActionRegistry();
    const clients = new Map([[scope, client]]);
    const host = { open: ActionHost.closed, clients, scope, installation: "plans", person: PERSON };
    actions.attach(host, closing.signal);
    actions.offer(plan.action("create"));
    const opened: ObjectReference[] = [];
    const Page = () => {
        connectTransfer(
            {
                open: (object) => void opened.push(object),
                read: async () => ({
                    title: "Launch party",
                    address: "https://ada.space.test/tasks/party",
                }),
            },
            closing.signal,
        );

        return null;
    };
    const mount = testMount(null, clients);
    const page = {
        ...mount,
        context: { ...mount.context, space: schema.identifier("space").parse(scope), user: PERSON },
    };
    render(
        () => (
            <MountRoot mount={page}>
                <Page />
            </MountRoot>
        ),
        { environment: tab, actions },
    );

    // create a plan from another one
    const target = plan.reference(scope, "plan-01996ab0-0000-7000-8000-000000000001");
    const transfer: Transfer = {
        objects: [{ object: target, title: `/plans/${target.id}` }],
        content: {},
        name: null,
    };
    const creation = plan.action("create").reference;
    const reports: string[] = [];
    vi.spyOn(globalThis, "reportError").mockImplementation(
        (error) => void reports.push(String(error)),
    );
    await Promise.allSettled([actions.run(createFrom, null, { creation, transfer })]);
    const plans = await subscription.read();

    expect({ reports, opened, titles: plans.map(({ title }) => title) }).toEqual({
        reports: ["TypeError: the link is refused"],
        opened: plans.map(({ id }) => plan.reference(scope, id)),
        titles: ["Launch party"],
    });
});
