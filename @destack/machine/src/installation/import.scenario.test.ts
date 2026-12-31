import { space } from "@destack/account/object";
import { eq } from "@destack/db";
import { BuildError } from "@destack/build/error";
import * as object from "@destack/installation/object";
import { Build } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { Localization, SOURCE_LOCALE } from "@destack/locale";
import { AccessPresentation, field, InstallationBindings } from "@destack/object";
import { Digest, Identifier, present } from "@destack/schema";
import { expect, test, vi } from "@destack/test";
import { contentOf, openHome, openSpace } from "../../tests/fixture/content.ts";
import { fill, journal, JOURNAL_PACKAGE } from "../../tests/fixture/journal.ts";
import { causeOf, ids, type TestSpace } from "../test/index.ts";
import { main, notesBuild, noteType, requesting } from "../test/deployment.ts";
import { Space } from "../space/space.ts";
import { exportSpace, importFile, sendFile, titlesOf } from "../../tests/fixture/import.ts";

test("import an app as a new installation", async () => {
    // run a build of an app with values that a space decides
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    await source.install(JOURNAL_PACKAGE.build);
    await source.simulation.idle();
    const { table } = object.installation;
    const read = async ({ database }: TestSpace) =>
        await database.select().from(table).where(eq(table.packageId, journal.id));
    const { id } = present((await read(source))[0], "the app");
    const [built] = await source.database
        .select({ id: object.installationRevision.table.buildId })
        .from(object.installationRevision.table)
        .where(eq(object.installationRevision.table.installationId, id));
    const build = present(built, "the build").id;
    const digest = Digest.parse("0".repeat(64));
    await source.database.transaction(async (transaction) => {
        await transaction
            .update(table)
            .set({
                source: { kind: "build", build },
                trust: "trusted",
                directories: [{ path: "/shared", access: "write" }],
                rollout: digest,
                approvedPlan: digest,
                bindings: InstallationBindings.parse({
                    [journal.id]: {
                        calendar: {
                            target: { type: "installation", spaceId: fixture.id, name: "home" },
                        },
                    },
                }),
            })
            .where(eq(table.id, id));
    });
    await source.database.transaction(async (transaction) => {
        const checkout = {
            kind: "checkout" as const,
            machine: Identifier.create("machine", source.environment),
            checkout: Identifier.create("checkout", source.environment),
            package: journal.id,
            declarations: digest,
        };
        const { table: builds } = object.build;
        await transaction.update(builds).set({ source: checkout }).where(eq(builds.id, build));
    });
    const file = await exportSpace(source);

    // import it with the values of the new space
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    const { ready } = await importFile(target, file);
    const { table: builds } = object.build;
    const recorded = await target.database.select({ id: builds.id }).from(builds);
    const known = new Set<string>(recorded.map((row) => row.id));
    const apps = (await read(target)).map((row) => ({
        source: row.source.kind,
        isRecorded: row.source.kind === "build" && known.has(row.source.build),
        isShared: row.source.kind === "build" && row.source.build === build,
        trust: row.trust,
        directories: row.directories,
        rollout: row.rollout,
        approvedPlan: row.approvedPlan,
        bindings: row.bindings,
        isDeployed: row.currentId !== null,
    }));
    expect({ ready, apps }).toEqual({
        ready: "true",
        apps: [
            {
                source: "build",
                isRecorded: true,
                isShared: false,
                trust: "untrusted",
                directories: [],
                rollout: null,
                approvedPlan: null,
                bindings: {},
                isDeployed: true,
            },
        ],
    });
});

test("approve an update after an import", async () => {
    // run a build whose next release reads the space
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    const { crypto } = fixture.environment;
    const first = await notesBuild([main, requesting({})], crypto, {}, []);
    const changed = noteType({ body: field.string().optional() }, { version: "2026.10.0" });
    const request = requesting({ space: { space: [space.permission("read")] } });
    const next = await notesBuild([changed, request], crypto, {}, [], {}, "2026.10.0");
    const own = source.as(source.owner.subject).client(installationPackage);
    const { id } = await own.installation.create({
        scope: source.id,
        packageId: ids.package,
        name: "notes",
        source: await source.recordBuild(first),
    });
    await source.simulation.idle();

    // record the next release's declarations in the file
    const { table: revisions } = object.installationRevision;
    const { blobs } = await source.space;
    const declarations = await blobs.writeJson(await next.declarations());
    await source.database.transaction(async (transaction) => {
        await transaction
            .update(revisions)
            .set({ release: "2026.10.0", declarations })
            .where(eq(revisions.installationId, id));
    });
    const file = await exportSpace(source);

    // import it, then deploy the next release
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    const { ready } = await importFile(target, file);
    const { installation: installed } = target.as(target.owner.subject).client(installationPackage);
    const [before] = await installed.findMany({
        scope: target.id,
        where: { packageId: ids.package },
    });
    const imported = present(before, "the app");
    await installed.update({
        scope: target.id,
        id: imported.id,
        source: await target.recordBuild(next),
    });
    await target.simulation.idle();

    // wait for the approval while the first release runs
    const after = await installed.get({ scope: target.id, id: imported.id });
    expect({
        ready,
        isDeployed: imported.current !== null,
        isUnchanged: after.current?.id === imported.current?.id,
        cause: causeOf(object.installation, after),
    }).toEqual({
        ready: "true",
        isDeployed: true,
        isUnchanged: true,
        cause: { message: "waiting for approval of 1 step", reason: "AwaitingApproval" },
    });
});

test("compare the access of an app", async () => {
    // run a build that reads the space
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    const request = requesting({ space: { space: [space.permission("read")] } });
    const built = await notesBuild([main, request], fixture.environment.crypto, {}, []);
    const { installation } = source.as(source.owner.subject).client(installationPackage);
    await installation.create({
        scope: source.id,
        packageId: ids.package,
        name: "notes",
        source: await source.recordBuild(built),
    });
    await source.simulation.idle();

    // compare its file with another home, whose machine never ran it
    const file = await exportSpace(source);
    using _loadable = vi.spyOn(Space.prototype, "isLoadable").mockResolvedValue(false);
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    const { backup, id } = await sendFile(target, file);
    const { file: compared } = await backup.compare({ spaceId: target.id, id });
    const localization = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });
    const apps = compared?.installations.map(({ id: _, title, types, access, ...app }) => ({
        ...app,
        title: typeof title === "string" ? title : localization.render(title),
        types: types.map((each) => ({
            ...each,
            title: localization.render(each.title, { count: 2 }),
        })),
        access: access.map((each) => AccessPresentation.write(each, localization)),
    }));
    expect(apps).toEqual([
        {
            name: "notes",
            title: "Test",
            icon: "box",
            color: "gray",
            publisher: null,
            types: [{ packageId: ids.package, type: "note", title: "notes" }],
            code: "file",
            trust: "untrusted",
            access: ["\u2068Spaces\u2069: \u2068Can view\u2069"],
        },
    ]);
});

test("import a release without its registry", async () => {
    // write a home with a release as a file
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    await source.install(JOURNAL_PACKAGE.build);
    await source.simulation.idle();
    const { table } = object.installation;
    await source.database.transaction(async (transaction) => {
        await transaction
            .update(table)
            .set({ source: { kind: "release", version: "2026.10.0" } })
            .where(eq(table.packageId, journal.id));
    });
    const file = await exportSpace(source);

    // read it while the registry does not answer, until the import ends
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    const { cache } = target.machine;
    const conditionOf = async (id: Identifier<"backup">) => {
        const { table: backups } = object.backup;
        const [row] = await target.database.select().from(backups).where(eq(backups.id, id));
        const { status, reason } = present(row?.conditions["ready"], "the condition");

        return [status, reason];
    };
    {
        using _ = vi
            .spyOn(cache, "release")
            .mockRejectedValue(BuildError.of("STORE_UNAVAILABLE", "store is unavailable: test"));
        const { id } = await sendFile(target, file);
        const waiting = await conditionOf(id);
        await target.simulation.sleep(10 * 60_000);
        expect([waiting, await conditionOf(id)]).toEqual([
            ["unknown", "REGISTRY_UNAVAILABLE"],
            ["false", "REGISTRY_UNAVAILABLE"],
        ]);
    }
    target.takeRefusals();

    // install the build of a release that no registry has
    using _ = vi.spyOn(cache, "release").mockResolvedValue(undefined);
    const { ready } = await importFile(target, file);
    const apps = await target.database.select().from(table).where(eq(table.packageId, journal.id));
    expect({
        ready,
        apps: apps.map((row) => [row.source.kind, row.trust, row.currentId !== null]),
    }).toEqual({ ready: "true", apps: [["build", "untrusted", true]] });
});

test("import a suspended app", async () => {
    // suspend an app with objects
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    await source.install(JOURNAL_PACKAGE.build);
    await fill(source);
    await source.simulation.idle();
    const titles = await titlesOf(source);
    const { table } = object.installation;
    await source.database.transaction(async (transaction) => {
        await transaction
            .update(table)
            .set({ status: "suspended" })
            .where(eq(table.packageId, journal.id));
    });
    await source.simulation.idle();
    const file = await exportSpace(source);

    // import it as it was, with its objects
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    const { ready, omitted } = await importFile(target, file);
    const apps = await target.database.select().from(table).where(eq(table.packageId, journal.id));

    // resume it, and read its objects
    const { id } = present(apps[0], "the app");
    const { installation } = target.as(target.owner.subject).client(installationPackage);
    await installation.update({ scope: target.id, id, status: "enabled" });
    await target.simulation.idle();
    expect({
        ready,
        omitted,
        titles: await titlesOf(target),
        apps: apps.map(({ status, deletedAt }) => [status, deletedAt]),
    }).toEqual({
        ready: "true",
        omitted: [["secret", "token", 1]],
        titles,
        apps: [["suspended", null]],
    });
});

test("import a space without the code of an app", async () => {
    // write a home with an app as a file
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    await source.install(JOURNAL_PACKAGE.build);
    await fill(source);
    await source.simulation.idle();
    const file = await exportSpace(source);

    // read the image of the app
    const { build, installation, installationRevision } = object;
    const reader = source.database.snapshot();
    const [app] = await reader
        .read(installation.table)
        .findMany({ where: { packageId: journal.id } });
    const deployed = await reader
        .read(installationRevision.table)
        .findFirst({ where: { id: present(app?.current, "the revision").id } });
    const built = await reader
        .read(build.table)
        .findFirst({ where: { id: present(deployed, "the revision").build.id } });
    const image = Build.image(present(built, "the build"));

    // import it where the code does not load, then where the app has no release
    // oxlint-disable-next-line typescript/unbound-method -- the spy calls it on each space
    const { isLoadable } = Space.prototype;
    using _loadable = vi.spyOn(Space.prototype, "isLoadable").mockImplementation(async function (
        this: Space,
        digest,
    ) {
        return digest !== image && (await isLoadable.call(this, digest));
    });
    const outcomes: Record<string, unknown> = {};
    for (const [name, email] of [
        ["unloaded", "bob@example.org"],
        ["unreleased", "dan@example.org"],
    ] as const) {
        const { fixture: target } = await openHome(fixture, email);
        const { distribution } = target.machine;
        const release = distribution.release.bind(distribution);
        using _release = vi
            .spyOn(distribution, "release")
            .mockImplementation((packageId) =>
                name === "unreleased" && packageId === journal.id
                    ? undefined
                    : release.call(distribution, packageId),
            );
        const imported = await importFile(target, file);

        // read what is left of the app
        const { rows } = await contentOf(target);
        const names = [...rows.keys()].filter((each) => each.startsWith("example__journal"));
        const apps = await target.database
            .select()
            .from(installation.table)
            .where(eq(installation.table.packageId, journal.id));
        outcomes[name] = { ...imported, names, apps: apps.length };
        target.takeRefusals();
    }
    const secret = ["secret", "token", 1];
    const omitted = ["installation", "journal", 4];
    const ended = { people: [], title: "Before the trip", reason: "import", restore: null };
    expect(outcomes).toEqual({
        unloaded: {
            ...ended,
            notes: 3,
            installations: [["journal", "destack"]],
            file: null,
            ready: "false",
            omitted: [secret],
            names: [],
            apps: 0,
        },
        unreleased: {
            ...ended,
            notes: undefined,
            installations: [],
            file: null,
            ready: "true",
            omitted: [secret, omitted],
            names: [],
            apps: 0,
        },
    });
});

test("leave out an app with other tables", async () => {
    // write a home with two apps as a file
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    const { crypto } = fixture.environment;
    const first = noteType({ body: field.string().optional() }, { version: "2026.12.3" });
    await source.install(JOURNAL_PACKAGE.build);
    await fill(source);
    await source.install(
        await notesBuild([first, requesting({})], crypto, {}, [], {}, "2026.12.3"),
    );
    await source.simulation.idle();
    const file = await exportSpace(source);

    // publish a release that has another type of a field
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    const changed = noteType({ body: field.number() }, { version: "2026.12.4" });
    await target.publish(await notesBuild([changed], crypto, {}, [], {}, "2026.12.4"));
    const { cache } = target.machine;
    const release = cache.release.bind(cache);
    using _ = vi
        .spyOn(cache, "release")
        .mockImplementation(async (packageId, wanted) =>
            packageId === ids.package
                ? await release(packageId, { kind: "release", version: "2026.12.4" })
                : await release(packageId, wanted),
        );

    // find it before the import, which brings the rest
    const { backup, id } = await sendFile(target, file);
    const { file: compared } = await backup.compare({ spaceId: target.id, id });
    const { ready, omitted } = await importFile(target, file);
    const { table: installed } = object.installation;
    const apps = await target.database.select().from(installed);
    target.takeRefusals();
    const lost = ["release", "notes", 0];
    expect({
        compared: compared?.omitted.map((each) => [each.kind, each.title, each.count]),
        installations: compared?.installations.map(({ name }) => name),
        ready,
        omitted,
        apps: apps.filter(({ source: { kind } }) => kind !== "distribution").length,
        titles: (await titlesOf(target)).length,
    }).toEqual({
        compared: [lost],
        installations: ["journal"],
        ready: "true",
        omitted: [["secret", "token", 1], lost],
        apps: 0,
        titles: 2,
    });
});

test("compare the applied tables of an app", async () => {
    // install a release, then one without a field of it
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    const { crypto } = fixture.environment;
    const body = field.string().optional();
    const first = noteType({ body, mood: field.string().optional() }, { version: "2026.12.3" });
    const next = noteType({ body }, { version: "2026.12.4" });
    const { table } = object.databaseState;
    const states = async () => await source.database.select().from(table);
    const others = new Set((await states()).map(({ id }) => id));
    await source.install(await notesBuild([first], crypto, {}, [], {}, "2026.12.3"));
    const earlier = present(
        (await states()).find(({ id }) => !others.has(id)),
        "the tables of the first release",
    );
    await source.update(await notesBuild([next], crypto, {}, [], {}, "2026.12.4"));
    await source.simulation.idle();

    // read the first tables as an update leaves them, then as another installation has them
    const compared: unknown[] = [];
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    for (const phase of ["draining", "active"] as const) {
        await source.database.transaction(async (transaction) => {
            await transaction.delete(table).where(eq(table.id, earlier.id));
            await transaction.insert(table).values({ ...earlier, phase, status: "applied" });
        });
        const { backup, id } = await sendFile(target, await exportSpace(source));
        const { file } = await backup.compare({ spaceId: target.id, id });
        compared.push([
            file?.installations.map(({ name }) => name),
            file?.omitted.map(({ kind, title }) => [kind, title]),
        ]);
    }
    expect(compared).toEqual([
        [["notes"], []],
        [[], [["release", "notes"]]],
    ]);
});
