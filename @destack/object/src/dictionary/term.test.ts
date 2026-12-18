import { principal } from "@destack/access";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { Scope, Subject } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import {
    defineObject,
    definePackage,
    field,
    link,
    ObjectDescription,
    ObjectTypePool,
    ObjectAppearance,
    searchable,
    shareable,
    term,
} from "../index.ts";
import objectPackage from "../package.ts";
import { ViewSource } from "../method/query.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";
import { TestDatabase } from "@destack/db/test";
import { TaskGroup } from "@destack/environment";
import { DeviceReplica } from "../device/index.ts";

/** Pages, which can be terms and link to each other. */
const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: [principal.space],
        fields: { title: field.string(schema.string().min(1)) },
        attachments: [term.extend({ by: "write" }), link.attach({ by: "write" })],
        traits: [shareable({}), searchable({ text: ["title"] })],
    },
    (method) => ({ create: method.create() }),
);

/** The pages that are terms, by their initial. */
const DICTIONARY = {
    name: "dictionary",
    title: t`Dictionary`,
    children: "tree" as const,
    where: { term: true },
    orderBy: { title: "asc" as const },
    groupBy: ["title"],
    display: { kind: "list" as const },
};

/** Pages beside the platform's own types. */
const wikiPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), page],
});

/** A term as its page reads it: its aliases and status. */
const Read = schema
    .looseObject({ aliases: schema.array(schema.string()), status: schema.string() })
    .transform(({ aliases, status }) => ({ aliases, status }));

test("define, accept and deprecate a term", async () => {
    // serve alice's space with two pages
    await using objects = await TestObjectStore.open({
        packages: [wikiPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const wiki = objects.as(users.alice).client(wikiPackage);
    const { scope } = objects;
    const engine = await wiki.page.create({ scope, title: "Engine" });
    const toolchain = await wiki.page.create({ scope, title: "Toolchain" });
    const on = (id: string) => ({
        parent: { packageId: page.policy.definition.packageId, type: page.name, id },
    });

    // make both pages terms, the first twice
    const defined = await wiki.term.define({
        scope,
        ...on(engine.id),
        title: "Engine",
        aliases: ["std"],
    });
    const again = wiki.term.define({ scope, ...on(engine.id), title: "Engine", aliases: [] });
    const replacing = await wiki.term.define({
        scope,
        ...on(toolchain.id),
        title: "Toolchain",
        aliases: [],
    });

    // accept the first, then deprecate it for the second, which replaces it
    await wiki.term.accept({ scope, id: defined.id });
    await wiki.term.deprecate({ scope, id: defined.id });
    await wiki.link.create({
        scope,
        ...on(toolchain.id),
        kind: "related",
        target: Subject.object({
            packageId: page.policy.definition.packageId,
            type: page.name,
            scope,
            id: engine.id,
        }),
    });

    // read the first page with its term and backlinks
    const read = await wiki.page.get(
        { scope, id: engine.id },
        { with: { term: true, backlinks: true } },
    );
    const kinds = schema
        .array(schema.looseObject({ kind: schema.string() }))
        .parse(Reflect.get(read, "backlinks"))
        .map((each) => each.kind);

    expect({
        again: await again.then(
            () => [],
            (error: unknown) =>
                schema.looseObject({ message: schema.string() }).parse(error).message,
        ),
        term: Read.parse(Reflect.get(read, "term")),
        replaced: replacing.status,
        kinds,
    }).toEqual({
        again: "'term' with the same 'parent' already exists",
        term: { aliases: ["std"], status: "deprecated" },
        replaced: "proposed",
        kinds: ["related"],
    });
});

test("find a page by the text of its term", async () => {
    // serve alice's space with two pages, the first a term with an alias and a definition
    await using objects = await TestObjectStore.open({
        packages: [wikiPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const wiki = objects.as(users.alice).client(wikiPackage);
    const { scope } = objects;
    const incidents = await wiki.page.create({ scope, title: "Incidents" });
    await wiki.page.create({ scope, title: "Deploys" });
    await wiki.term.define({
        scope,
        parent: { packageId: page.policy.definition.packageId, type: page.name, id: incidents.id },
        title: "Incident",
        definition: [{ text: "Anything that breaks the product for people." }],
        aliases: ["outage"],
    });

    // find pages by their title, their term's alias and definition, a word none has, and a term
    const titles = async (words: string) =>
        (
            await wiki.page.findMany({
                scope,
                where: { SEARCH: words },
                orderBy: { title: "asc" },
            })
        ).map((item) => item.title);
    expect({
        title: await titles("deploys"),
        alias: await titles("outage"),
        definition: await titles("breaks product"),
        none: await titles("zebra"),
        terms: (await wiki.page.findMany({ scope, where: { term: true } })).map(
            (item) => item.title,
        ),
        viewed: (
            await wiki.page.findMany({
                scope,
                ...page.narrow(
                    DICTIONARY,
                    {},
                    {
                        subject: undefined,
                        scope,
                        installation: undefined,
                        moment: { now: 0, timeZone: "UTC" },
                    },
                ),
            })
        ).map((item) => item.title),
    }).toEqual({
        title: ["Deploys"],
        alias: ["Incidents"],
        definition: ["Incidents"],
        none: [],
        terms: ["Incidents"],
        viewed: ["Incidents"],
    });
});

test("describe a page by its term's definition", async () => {
    // serve alice's space with a page that is a term and one that is not
    await using objects = await TestObjectStore.open({
        packages: [wikiPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const wiki = objects.as(users.alice).client(wikiPackage);
    const { scope } = objects;
    const incidents = await wiki.page.create({ scope, title: "Incidents" });
    await wiki.page.create({ scope, title: "Deploys" });
    await wiki.term.define({
        scope,
        parent: { packageId: page.policy.definition.packageId, type: page.name, id: incidents.id },
        title: "Incident",
        definition: [{ text: "Anything that breaks the product for people." }],
        aliases: [],
    });

    // read the pages with their extensions, as lookups do
    const rows = await wiki.page.findMany({
        scope,
        with: page.extended,
        orderBy: { title: "asc" },
    });
    const source = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });
    expect(rows.map((row) => ObjectAppearance.description(page, row, source))).toEqual([
        undefined,
        "Anything that breaks the product for people.",
    ]);
});

test("describe a page with its term as an extension", () => {
    // declare the page and the term again from their descriptions, as replicas read them
    const types = ObjectTypePool.of([]).declare(
        [page, term].map((type) => ObjectDescription.of(type)),
    );
    const described = types.find((type) => type.name === "page");

    expect(described?.extensions.map((extension) => extension.name)).toEqual(["term"]);
});

test("find a page by its term's alias on a device", async () => {
    // serve alice's space with two pages, the first a term with an alias
    await using objects = await TestObjectStore.open({
        packages: [wikiPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const wiki = objects.as(users.alice).client(wikiPackage);
    const { scope } = objects;
    const incidents = await wiki.page.create({ scope, title: "Incidents" });
    await wiki.page.create({ scope, title: "Deploys" });
    await wiki.term.define({
        scope,
        parent: { packageId: page.policy.definition.packageId, type: page.name, id: incidents.id },
        title: "Incident",
        definition: [{ text: "Anything that breaks the product for people." }],
        aliases: ["outage"],
    });

    // open alice's device on the pages, holding terms once a view reads them, as a page does
    const storage = await TestDatabase.create([], {
        environment: objects.environment,
        dialect: "sqlite",
        storage: "file",
    });
    await DeviceReplica.migrate(storage.database, scope, { page });
    const device = await DeviceReplica.open({
        database: storage.database,
        objects: { page },
        scope,
        caller: principal.user.reference(Scope.universe.id, users.alice),
        environment: objects.environment,
        remote: objects.as(users.alice).connect(wikiPackage),
    });
    onTestFinished(async () => {
        await device.$close();
        await storage.close();
    });
    await device.$declare([term.typeReference]);
    await using tasks = new TaskGroup();
    tasks.run((signal) => device.$follow(signal));

    // find the page by its term's alias, as a page's list and as a search of every type
    const found = device.page.findMany({ where: { SEARCH: "outage" } }).subscribe();
    await found.ready;
    const titles = (await found.read()).map((item) => item.title);
    await found.close();
    const searched = device.$search("outage", { limit: 10 });
    await searched.ready;
    const hits = (await searched.read()).hits.map((hit) => [hit.reference.type, hit.row["title"]]);
    await searched.close();

    // find the term's host, never the term apart from it
    expect({ titles, hits }).toEqual({ titles: ["Incidents"], hits: [["page", "Incidents"]] });
});

test("describe a page with its term as an extension from a store's descriptions", async () => {
    // serve alice's space with the wiki
    await using objects = await TestObjectStore.open({
        packages: [wikiPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });

    // declare the page as a tab does, from the store's descriptions of it
    const types = ObjectTypePool.of([]).declare(objects.store.types([page.typeReference]));
    const described = types.find((type) => type.name === "page");

    expect(described?.extensions.map((extension) => extension.name)).toEqual(["term"]);
});

test("read a page's term with its definition as a method does", async () => {
    // serve alice's space with a page that is a term
    await using objects = await TestObjectStore.open({
        packages: [wikiPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const wiki = objects.as(users.alice).client(wikiPackage);
    const { scope, store } = objects;
    const incidents = await wiki.page.create({ scope, title: "Incidents" });
    const incident = await wiki.term.define({
        scope,
        parent: { packageId: page.policy.definition.packageId, type: page.name, id: incidents.id },
        title: "Incident",
        definition: [{ text: "Anything that breaks the product for people." }],
        aliases: [],
    });

    // read the page with its term through the store's view, as a method's reads do
    const reads = ViewSource.collections(
        { page },
        store.graph(page),
        (table) => store.database.snapshot().read(table),
        () => ({
            subject: undefined,
            scope,
            installation: undefined,
            moment: { now: 0, timeZone: "UTC" },
        }),
    );
    const found = await reads.page.findMany({ where: { id: incidents.id }, with: page.extended });

    // read the term's definition as its text, never as its chunks
    const terms = found.map((row) => {
        const { id, title, definition } = schema.jsonObject().parse(Reflect.get(row, "term"));

        return { id, title, definition };
    });
    expect(terms).toEqual([
        {
            id: incident.id,
            title: "Incident",
            definition: [{ text: "Anything that breaks the product for people." }],
        },
    ]);
});
