import { AccessContext, Caller, principal, Role, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { RequestId, Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { users } from "../../tests/fixture/user.ts";
import {
    archivable,
    defineObject,
    definePackage,
    field,
    nested,
    shareable,
    trashable,
} from "../index.ts";
import objectPackage from "../package.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { CallSite } from "./site.ts";

/** The package declaring the projects. */
const PROJECTS = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000b8",
    name: "@example/projects",
    version: "2026.9.0",
});

/** The space of the projects. */
const SPACE = principal.space.reference(
    Scope.universe.id,
    "space-01996ab0-0000-7000-8000-000000000310",
);

/** Marks on any object, for everybody who reads it. */
const mark = defineObject(
    {
        name: "mark",
        plural: "marks",
        title: t`${plural(argument("count"), { one: "mark", other: "marks" })}`,
        scope: [principal.space],
        fields: { text: field.string() },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "mark") },
        },
        traits: [nested({ in: "any", add: "mark" })],
    },
    (method) => ({
        create: method.create(),
        record: method.create({ visibility: "installation" }),
    }),
    { package: PROJECTS },
);

/** Projects with a trash and an archive. */
const project = defineObject(
    {
        name: "project",
        plural: "projects",
        title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
        scope: [principal.space],
        fields: { name: field.string() },
        attachments: [mark.attach({ by: "read" })],
        traits: [
            archivable({ by: "write" }),
            trashable({ within: { days: 30 }, by: "write" }),
            shareable({}),
        ],
    },
    (method) => ({ create: method.create() }),
    { package: PROJECTS },
);

/** The projects with what attaches to them. */
const projects = definePackage(
    { ...testIdentity, objects: [mark, project] },
    { package: PROJECTS },
);

/** Serve a space with a project in each phase to its owner. */
async function serveProjects() {
    // open the space
    const objects = await TestObjectStore.open({
        packages: [projects, objectPackage],
        scope: SPACE,
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const alice = objects.as(users.alice).client(projects);

    // create a project in each phase
    const live = await alice.project.create({ scope, name: "Live" });
    const archived = await alice.project.create({ scope, name: "Archived" });
    const trashed = await alice.project.create({ scope, name: "Trashed" });
    await alice.project.archive({ scope, id: archived.id });
    await alice.project.delete({ scope, id: trashed.id });

    return { objects, scope, alice, live, archived, trashed };
}

/** The refusal of a call. */
const blocked = (message: string) => ["PRECONDITION_FAILED", "OBJECT_BLOCKED", message];

/** The answer for an object that is not there. */
const absent = (id: string) => ["NOT_FOUND", "OBJECT_NOT_FOUND", `project '${id}' not found`];

test("add to an object in each phase", async () => {
    const { objects, scope, alice, live, archived, trashed } = await serveProjects();
    await using _objects = objects;

    // mark each project
    const marks: unknown[] = [];
    for (const { id } of [live, archived, trashed]) {
        const parent = project.reference(scope, id);
        marks.push(await refusal(alice.mark.create({ scope, parent, text: "New" })));
    }

    expect(marks).toEqual([
        "done",
        blocked(`cannot add to project '${archived.id}': archived`),
        blocked(`cannot add to project '${trashed.id}': in the trash`),
    ]);
});

test("add to a trashed object from code", async () => {
    const { objects, scope, trashed } = await serveProjects();
    await using _objects = objects;

    // mark it by each method, from a client and from the code of an installation
    const alice = AccessContext.of(
        Caller.of(principal.user.reference(Scope.universe.id, users.alice)),
        objects.store.clock.now(),
    );
    const parent = project.reference(scope, trashed.id);
    const add = async (name: "create" | "record", site: CallSite) => {
        const calls = [mark.call(name, { scope, parent, text: "New" })];
        const id = RequestId.create(objects.store.environment);

        return await refusal(objects.store.mutate(alice, { id, calls }, { site }));
    };
    const installed: CallSite = { kind: "installation" };
    const answers = {
        client: [await add("create", CallSite.client), await add("record", CallSite.client)],
        installed: [await add("create", installed), await add("record", installed)],
    };

    const inTrash = blocked(`cannot add to project '${trashed.id}': in the trash`);
    const unknown = [
        "BAD_REQUEST",
        "METHOD_INVALID",
        "'mutating' method 'mark.record' is invalid: unknown",
    ];
    expect(answers).toEqual({ client: [inTrash, unknown], installed: [inTrash, "done"] });
});

test("refuse a mark in the trash on the device", async () => {
    const { objects, scope, trashed } = await serveProjects();
    await using _objects = objects;

    // follow the trash on alice's device
    const caller = principal.user.reference(Scope.universe.id, users.alice);
    const device = await objects.replicate({ mark, project }, { scope, caller });
    await device.project.get({ id: trashed.id });

    // refuse before asking the home
    const parent = project.reference(scope, trashed.id);
    expect(await refusal(device.mark.create({ parent, text: "New" }).predicted)).toEqual(
        blocked(`cannot add to project '${trashed.id}': in the trash`),
    );
});

test("request access to an object in each phase", async () => {
    const { objects, scope, live, archived, trashed } = await serveProjects();
    await using _objects = objects;

    // request each as somebody who sees none
    const bob = objects.as(users.bob).client(objectPackage);
    const missing = "project-01996ab0-0000-7000-8000-0000000000ff";
    const answers: unknown[] = [];
    for (const id of [live.id, archived.id, trashed.id, missing]) {
        const object = project.reference(scope, id);
        answers.push(await refusal(bob.accessRequest.create({ scope, object, role: Role.VIEWER })));
    }

    // expect the last two not found
    expect(answers).toEqual(["done", "done", absent(trashed.id), absent(missing)]);
});
