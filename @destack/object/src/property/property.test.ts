import { principal } from "@destack/access";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import {
    customizable,
    searchable,
    defineObject,
    definePackage,
    field,
    ObjectDetail,
    property,
    Property,
    shareable,
} from "../index.ts";
import objectPackage from "../package.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";

/** Deals, which people give properties in their space, with a stage no longer lost. */
const deal = defineObject(
    {
        name: "deal",
        plural: "deals",
        title: t`${plural(argument("count"), { one: "Deal", other: "Deals" })}`,
        scope: [principal.space],
        fields: {
            title: field.string(schema.string().min(1)),
            stage: field
                .enum(["lead", "won", "lost"], { lost: { title: t`Lost`, archivedAt: 1 } })
                .default("lead"),
        },
        traits: [shareable({}), customizable(), searchable({ text: ["title"] })],
    },
    (method) => ({
        create: method.create("write"),
        update: method.update("write"),
    }),
);

/** Deals, with this package's own properties beside them, as this test module belongs to it. */
const salesPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), deal],
});

test("define, set and query properties", async () => {
    // serve alice's space with a customer, a priority whose low option is archived, and a renewal flag
    await using objects = await TestObjectStore.open({
        packages: [salesPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const sales = objects.as(users.alice).client(salesPackage);
    const scope = objects.scope;
    const of = deal.typeReference;
    const customer = await sales.property.create({
        scope,
        of,
        key: "customer",
        name: "Customer",
        field: [{ builder: "string", arguments: [] }],
    });
    const priority = await sales.property.create({
        scope,
        of,
        key: "priority",
        name: "Priority",
        field: [
            {
                builder: "enum",
                arguments: [["high", "low"], { low: { title: "Low", archivedAt: 1 } }],
            },
            { builder: "default", arguments: ["high"] },
        ],
    });
    await sales.property.create({
        scope,
        of,
        key: "renewal",
        name: "Renewal",
        field: [
            { builder: "boolean", arguments: [] },
            { builder: "default", arguments: [false] },
        ],
    });

    // start deals with the defaults, then set a renewal and clear a priority
    const acme = await sales.deal.create({
        scope,
        title: "Acme",
        properties: { customer: "Acme" },
    });
    const globex = await sales.deal.create({
        scope,
        title: "Globex",
        properties: { customer: "Globex" },
    });
    const changed = await sales.deal.update({
        scope,
        id: acme.id,
        revision: acme.revision,
        properties: { renewal: true, priority: null },
    });

    // refuse a key no property defines
    const unknown = await refusal(
        sales.deal.update({
            scope,
            id: globex.id,
            revision: globex.revision,
            properties: { owner: "x" },
        }),
    );

    // accept archived choices and archived properties, which pickers and views stop offering
    const lost = await sales.deal.update({
        scope,
        id: acme.id,
        revision: changed.revision,
        stage: "lost",
        properties: { priority: "low" },
    });
    await sales.property.archive({ scope, id: customer.id });
    const kept = await sales.deal.update({
        scope,
        id: acme.id,
        revision: lost.revision,
        properties: { customer: "Initech" },
    });

    // refuse a property of a type holding none, a default the field does not take, and a changed builder
    const uncustomizable = await refusal(
        sales.property.create({
            scope,
            of: property.typeReference,
            key: "size",
            name: "Size",
            field: [{ builder: "integer", arguments: [] }],
        }),
    );
    const badDefault = await refusal(
        sales.property.create({
            scope,
            of,
            key: "size",
            name: "Size",
            field: [
                { builder: "integer", arguments: [] },
                { builder: "default", arguments: ["big"] },
            ],
        }),
    );
    const rebuilt = await refusal(
        sales.property.update({
            scope,
            id: priority.id,
            revision: priority.revision,
            field: [{ builder: "string", arguments: [] }],
        }),
    );

    // search deals by a property's text, as by their titles
    const searched = await sales.deal.findMany({ scope, where: { SEARCH: "initech" } });

    // find deals by a property's value, sorted by another
    const found = await sales.deal.findMany({
        scope,
        where: { "properties.priority": "high" },
        orderBy: { "properties.customer": "desc" },
    });

    // group deals on a board by priority, its archived option shown while a deal holds it
    const active = await sales.property.findMany({
        scope,
        where: { of, archivedAt: { isNull: true } },
    });
    const view = {
        name: "priority",
        title: t`By priority`,
        layout: { kind: "board" as const },
        groupBy: "properties.priority",
        hasEmptyGroups: true,
    };
    const fields = Property.fields(active);
    const rows = await sales.deal.findMany({ scope, orderBy: { title: "asc" } });
    const board = deal.groups(view, rows, deal.groupValues(view, fields), fields);

    // offer the active properties to filter, sort and group by, and show one in a deal's detail
    const localization = Localization.of(SOURCE_LOCALE, []);
    const offered = {
        filters: deal.filters(fields).map((each) => each.input.title(localization)),
        sorts: deal.sorts(fields).map((each) => each.name),
        groupings: deal.groupings(fields).map((each) => each.name),
    };
    const shown = ObjectDetail.field(
        deal,
        rows.find((row) => row.title === "Globex") ?? {},
        "properties.priority",
        localization,
        fields,
    );

    expect({
        acme: acme.properties,
        globex: globex.properties,
        changed: changed.properties,
        kept: [kept.stage, kept.properties],
        searched: searched.map((each) => each.title),
        refusals: [unknown, uncustomizable, badDefault, rebuilt],
        found: found.map((each) => each.title),
        board: board.map((group) => [group.value, group.rows.map((row) => row.title)]),
        offered,
        shown,
    }).toEqual({
        acme: { customer: "Acme", priority: "high", renewal: false },
        globex: { customer: "Globex", priority: "high", renewal: false },
        changed: { customer: "Acme", renewal: true },
        kept: ["lost", { customer: "Initech", priority: "low", renewal: true }],
        searched: ["Acme"],
        refusals: [
            [
                "BAD_REQUEST",
                "INPUT_INVALID",
                "invalid input: properties.owner: no property defines it",
            ],
            [
                "BAD_REQUEST",
                "INPUT_INVALID",
                "invalid input: of: a customizable type, not 'property'",
            ],
            [
                "BAD_REQUEST",
                "INPUT_INVALID",
                "invalid input: field.default: invalid input: expected number, received string",
            ],
            ["BAD_REQUEST", "INPUT_INVALID", "invalid input: field.0.builder: stays 'enum'"],
        ],
        found: ["Globex"],
        board: [
            ["high", ["Globex"]],
            ["low", ["Acme"]],
        ],
        offered: {
            filters: ["Priority", "Renewal"],
            sorts: ["createdAt", "updatedAt"],
            groupings: ["properties.priority"],
        },
        shown: {
            field: "properties.priority",
            label: "Priority",
            value: { kind: "choice", value: "high", title: "high" },
        },
    });
});

test("refuse a property past the most a type takes", () => {
    const input = { of: deal.typeReference };
    const refused = (defined: number) => {
        try {
            Property.requireRoom(defined, input);

            return undefined;
        } catch (error) {
            return error instanceof Error ? error.message : String(error);
        }
    };

    expect([refused(499), refused(500)]).toEqual([
        undefined,
        "invalid input: of: a type with fewer than 500 properties",
    ]);
});
