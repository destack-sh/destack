import { principal } from "@destack/access";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import {
    customizable,
    searchable,
    defineObject,
    definePackage,
    field,
    ValueType,
    property,
    Property,
    PropertyField,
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
        title: t`${plural(argument("count"), { one: "deal", other: "deals" })}`,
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
        create: method.create(),
        update: method.update(),
    }),
);

/** Deals, with this package's own properties beside them, as this test module belongs to it. */
const salesPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), deal],
});

test("define, set and query properties", async () => {
    // serve alice's space with a customer, a priority whose low option is archived, a renewal flag and date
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
    await sales.property.create({
        scope,
        of,
        key: "renews",
        name: "Renews",
        field: [{ builder: "date", arguments: [] }],
    });

    // start deals with the defaults, then set a renewal and clear a priority
    const acme = await sales.deal.create({
        scope,
        title: "Acme",
        properties: { customer: "Acme", renews: "2026-12-20" },
    });
    const globex = await sales.deal.create({
        scope,
        title: "Globex",
        properties: { customer: "Globex", renews: "2027-01-15" },
    });
    const changed = await sales.deal.update({
        scope,
        id: acme.id,
        revision: acme.revision,
        properties: { renewal: true, priority: null },
    });

    // refuse a key no property defines, and a day the calendar lacks
    const unknown = await refusal(
        sales.deal.update({
            scope,
            id: globex.id,
            revision: globex.revision,
            properties: { owner: "x" },
        }),
    );
    const badDate = await refusal(
        sales.deal.update({
            scope,
            id: globex.id,
            revision: globex.revision,
            properties: { renews: "2026-13-01" },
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

    // find deals by a property's value, sorted by another, and by a date before the year's end
    const found = await sales.deal.findMany({
        scope,
        where: { "properties.priority": "high" },
        orderBy: { "properties.customer": "desc" },
    });
    const renewing = await sales.deal.findMany({
        scope,
        where: { "properties.renews": { lt: "2027-01-01" } },
    });

    // group deals on a board by priority, its archived option shown while a deal holds it
    const active = await sales.property.findMany({
        scope,
        where: { of, archivedAt: { isNull: true } },
    });
    const view = {
        name: "priority",
        title: t`By priority`,
        display: { kind: "board" as const },
        groupBy: ["properties.priority"],
        hasEmptyGroups: true,
    };
    const fields = Property.fields(active);
    const rows = await sales.deal.findMany({ scope, orderBy: { title: "asc" } });
    const board = deal.groups(
        view,
        rows,
        [deal.groupValues(view, "properties.priority", fields)],
        fields,
    );

    // offer the active properties to filter, sort and group by, and show one in a deal's detail
    const localization = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });
    const offered = {
        filters: deal.filters(fields).map((each) => each.input.title(localization)),
        sorts: deal.sorts(fields).map((each) => each.name),
        groupings: deal.groupings(fields).map((each) => each.name),
    };
    const chosen = deal.valueType("properties.priority", fields);
    const held = globex.properties["priority"];
    const shown = {
        label: deal.field("properties.priority", fields)?.label,
        value:
            chosen.kind === "choice"
                ? ValueType.choice(chosen, present(held, "the priority"), localization)
                : chosen,
    };

    expect({
        acme: acme.properties,
        globex: globex.properties,
        changed: changed.properties,
        kept: [kept.stage, kept.properties],
        searched: searched.map((each) => each.title),
        refusals: [unknown, badDate, uncustomizable, badDefault, rebuilt],
        found: found.map((each) => each.title),
        renewing: renewing.map((each) => each.title),
        board: board.map((group) => [group.value, group.rows.map((row) => row.title)]),
        offered,
        shown,
    }).toEqual({
        acme: { customer: "Acme", priority: "high", renewal: false, renews: "2026-12-20" },
        globex: { customer: "Globex", priority: "high", renewal: false, renews: "2027-01-15" },
        changed: { customer: "Acme", renewal: true, renews: "2026-12-20" },
        kept: [
            "lost",
            { customer: "Initech", priority: "low", renewal: true, renews: "2026-12-20" },
        ],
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
                "invalid input: properties.renews: must be a calendar date such as 2026-12-31",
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
        renewing: ["Acme"],
        board: [
            ["high", ["Globex"]],
            ["low", ["Acme"]],
        ],
        offered: {
            filters: ["Owner", "Author", "Editor", "Priority", "Renewal", "Renews", "Text"],
            sorts: ["properties.renews", "createdAt", "updatedAt"],
            groupings: ["properties.priority"],
        },
        shown: {
            label: "Priority",
            value: { value: "high", title: "high" },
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

test("build the builder calls of each kind people add, replaying into its values", () => {
    // build each kind, a select's option under a drawn key
    const { random } = testSimulation().environment("test");
    const calls = [
        PropertyField.of({ kind: "string" }, random),
        PropertyField.of({ kind: "url" }, random),
        PropertyField.of({ kind: "select", option: "Draft" }, random),
    ];
    const select = present(calls[2]?.[0], "the select's builder call");
    const [[key]] = schema
        .tuple([schema.tuple([schema.string()]), schema.unknown()])
        .parse(select.arguments);

    // read each as the value its field takes, the option keyed apart from its title
    expect({
        key: /^o[a-zA-Z0-9]{8}$/u.test(key),
        types: calls.map((each) => Property.field(each).valueType),
    }).toEqual({
        key: true,
        types: [
            { kind: "text", form: "plain" },
            { kind: "url" },
            {
                kind: "choice",
                choices: [{ value: key, title: "Draft" }],
                machine: undefined,
            },
        ],
    });
});

test("add an option to a select, keeping its other calls and options", () => {
    // build a labeled select with one option, then add a second
    const { random } = testSimulation().environment("test");
    const select = PropertyField.of({ kind: "select", option: "Draft" }, random);
    const labeled = [...select, { builder: "labeled", arguments: ["Stage"] }];
    const added = PropertyField.addOption(labeled, "Published", random);

    // read both options in order, each under its own key, and the label kept
    const { valueType } = Property.field(added);
    const choices = valueType.kind === "choice" ? valueType.choices : [];
    const keys = choices.map((choice) => choice.value);
    expect({
        titles: choices.map((choice) => choice.title),
        keys: keys.map((key) => /^o[a-zA-Z0-9]{8}$/u.test(String(key))),
        isDistinct: new Set(keys).size === keys.length,
        label: added.slice(1),
    }).toEqual({
        titles: ["Draft", "Published"],
        keys: [true, true],
        isDistinct: true,
        label: [{ builder: "labeled", arguments: ["Stage"] }],
    });
});

test("set a property through its action", async () => {
    // build the action changing a deal's customer, labeled by the property's name
    const customer = Property.field([
        { builder: "string", arguments: [] },
        { builder: "labeled", arguments: ["Customer"] },
    ]);
    const action = deal.propertySetter("customer", customer);
    const call = present(action.call, "the setter's call");
    const input = present(
        call.inputs.find(({ name }) => name === "customer"),
        "the customer input",
    );
    const target = deal.policy.reference("device-1", "deal-1");
    const row = { id: "deal-1", properties: { customer: "Acme" } };

    // read the deal's customer, then write a new one under its properties
    const context = {
        subject: undefined,
        scope: "device-1",
        installation: undefined,
        moment: { now: 0, timeZone: "UTC" },
    };
    const calls = await call.calls(
        { values: { target, customer: "Initech" } },
        { context, typeOf: () => deal, read: async () => [row] },
    );

    expect({
        name: action.name,
        title: Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }).render(action.title),
        isPresetting: call.isPresetting,
        chosen: call.chosen(input, row),
        cleared: call.chosen(input, { id: "deal-1", properties: { customer: null } }),
        calls,
    }).toEqual({
        name: "deal.setPropertyCustomer",
        title: "Change \u2068Customer\u2069",
        isPresetting: false,
        chosen: "Acme",
        cleared: null,
        calls: [
            { scope: "device-1", input: { id: "deal-1", properties: { customer: "Initech" } } },
        ],
    });
});

test("write each changed property of a revision as its own line", () => {
    // change a stage property and clear a customer, leaving a flag as it was
    const properties = {
        "properties.pStage001": field.string().labeled(t`Stage`),
        "properties.pCusto001": field.string().labeled(t`Customer`),
        "properties.pFlagx001": field.boolean().labeled(t`Renewal`),
    };
    const session = {
        kind: "update" as const,
        edition: deal.edition,
        fields: {
            properties: {
                before: { pStage001: "Draft", pCusto001: "Acme", pFlagx001: true },
                after: { pStage001: "Published", pFlagx001: true },
            },
        },
        texts: [],
    };

    // read one line per changed property, in key order, labeled by its property
    expect(
        deal.lines(session, properties).map((line) => ({
            kind: line.kind,
            field: "field" in line ? line.field : null,
            label: line.message.values["field"],
            before: "before" in line ? line.before : null,
            after: "after" in line ? line.after : null,
        })),
    ).toEqual([
        {
            kind: "cleared",
            field: "properties.pCusto001",
            label: t`Customer`,
            before: "Acme",
            after: null,
        },
        {
            kind: "changed",
            field: "properties.pStage001",
            label: t`Stage`,
            before: "Draft",
            after: "Published",
        },
    ]);
});
