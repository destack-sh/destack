import { RelationGraph } from "../query/query.ts";
import { principal } from "@destack/access";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { present, schema } from "@destack/schema";
import { Hue } from "@destack/style";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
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
    Layout,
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
    const view = Layout.of({
        name: "priority",
        title: t`By priority`,
        display: { kind: "board" as const },
        groupBy: ["properties.priority"],
        hasEmptyGroups: true,
    });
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
        filters: deal
            .filters(fields, new RelationGraph([]))
            .map((each) => each.input.title(localization)),
        sorts: deal.sorts(fields, new RelationGraph([])).map((each) => each.name),
        groupings: deal.groupings(fields, new RelationGraph([])).map((each) => each.name),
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
            filters: [
                "Owner",
                "Access",
                "Author",
                "Editor",
                "Priority",
                "Renewal",
                "Renews",
                "Created",
                "Updated",
                "Text",
            ],
            sorts: ["access", "properties.renews", "createdAt", "updatedAt"],
            groupings: ["owner", "access", "properties.priority"],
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
    // build each kind, a select without options yet
    const kinds = [
        "string",
        "number",
        "boolean",
        "date",
        "time",
        "subject",
        "url",
        "email",
        "phone",
        "select",
    ] as const;
    const calls = kinds.map((kind) => PropertyField.of({ kind }));

    // read each as the value its field takes
    expect(calls.map((each) => Property.field(each).valueType)).toEqual([
        { kind: "text", form: "plain" },
        { kind: "number" },
        { kind: "boolean" },
        { kind: "date" },
        { kind: "time", precision: "minute", unit: "millisecond" },
        { kind: "person" },
        { kind: "url" },
        { kind: "email" },
        { kind: "phone" },
        { kind: "choice", choices: [], machine: undefined },
    ]);
});

test("format a number property, then write it plainly again", () => {
    // format a number with a default as euros, then as a share, then plainly
    const number = [
        ...PropertyField.of({ kind: "number" }),
        { builder: "default", arguments: [2] },
    ];
    const euros = PropertyField.format(number, { style: "currency", currency: "EUR" });
    const share = PropertyField.format(euros, { style: "percent" });
    const plain = PropertyField.format(share, null);

    // read each format, the default kept after it
    expect({
        formats: [euros, share, plain].map((each) => Property.field(each).valueType),
        plain,
    }).toEqual({
        formats: [
            { kind: "number", format: { style: "currency", currency: "EUR" } },
            { kind: "number", format: { style: "percent" } },
            { kind: "number" },
        ],
        plain: number,
    });
    expect(() => PropertyField.format(PropertyField.of({ kind: "string" }), null)).toThrow(
        "invalid input: field: a number property",
    );
});

test("add, change, move and archive options, keeping a select's other calls", () => {
    // build a labeled select, then add three options
    const select = PropertyField.of({ kind: "select" });
    const labeled = [...select, { builder: "labeled", arguments: ["Stage"] }];
    const draft = "oDraftxx1";
    const added = PropertyField.addOption(
        PropertyField.addOption(
            PropertyField.addOption(labeled, draft, "Draft"),
            "oReview01",
            "Review",
        ),
        "oPublish1",
        "Published",
    );

    // recolor the draft, move published first, archive review
    const changed = PropertyField.archiveOption(
        PropertyField.moveOption(
            PropertyField.setOption(added, draft, {
                color: "gray",
                icon: "circle-dashed",
            }),
            "oPublish1",
            draft,
        ),
        "oReview01",
        1_000,
    );

    // read the options in their new order, each new one in its key's hue, and the label kept
    expect({
        choices: choicesOf(changed).map(({ value, title, color, icon }) => ({
            value,
            title,
            color,
            icon,
        })),
        archivedAt: schema
            .tuple([schema.unknown(), schema.record(schema.string(), schema.jsonObject())])
            .parse(present(changed[0], "the enum call").arguments)[1]["oReview01"]?.["archivedAt"],
        label: changed.slice(1),
    }).toEqual({
        choices: [
            { value: "oPublish1", title: "Published", color: Hue.of("oPublish1"), icon: undefined },
            { value: draft, title: "Draft", color: "gray", icon: "circle-dashed" },
            { value: "oReview01", title: "Review", color: Hue.of("oReview01"), icon: undefined },
        ],
        archivedAt: 1_000,
        label: [{ builder: "labeled", arguments: ["Stage"] }],
    });
});

test("refuse an option the select does not have", () => {
    // change, move and place before a key no option holds
    const select: PropertyField = [
        { builder: "enum", arguments: [["oDraftxx1"], { oDraftxx1: { title: "Draft" } }] },
    ];
    expect({
        set: refusalOf(() => PropertyField.setOption(select, "oMissing1", { title: "X" })),
        move: refusalOf(() => PropertyField.moveOption(select, "oMissing1", null)),
        before: refusalOf(() => PropertyField.moveOption(select, "oDraftxx1", "oMissing1")),
    }).toEqual({
        set: "invalid input: key: an option of the select",
        move: "invalid input: key: an option of the select",
        before: "invalid input: before: an option of the select",
    });
});

test("change a select's options through its property's methods", async () => {
    // serve alice's space with a stage select holding a draft option
    await using objects = await TestObjectStore.open({
        packages: [salesPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const sales = objects.as(users.alice).client(salesPackage);
    const scope = objects.scope;
    const stage = await sales.property.create({
        scope,
        of: deal.typeReference,
        key: "stage",
        name: "Stage",
        field: [{ builder: "enum", arguments: [["oDraftxx1"], { oDraftxx1: { title: "Draft" } }] }],
    });

    // add published, color it, move it first, then archive draft
    const { key } = await sales.property.addOption({ scope, id: stage.id, title: "Published" });
    await sales.property.setOption({ scope, id: stage.id, key, icon: "circle-check" });
    await sales.property.moveOption({ scope, id: stage.id, key, before: "oDraftxx1" });
    const archived = await sales.property.archiveOption({ scope, id: stage.id, key: "oDraftxx1" });

    // read published first in its key's hue with its icon, and draft archived after it
    const [enumCall] = archived.field;
    const [keys, looks] = schema
        .tuple([schema.array(schema.string()), schema.record(schema.string(), schema.jsonObject())])
        .parse(present(enumCall, "the enum call").arguments);
    const { archivedAt, ...draft } = present(looks["oDraftxx1"], "the draft's look");
    expect({
        isKey: /^o[a-zA-Z0-9]{8}$/u.test(key),
        isArchived: typeof archivedAt === "number",
        keys,
        looks: { ...looks, oDraftxx1: draft },
    }).toEqual({
        isKey: true,
        isArchived: true,
        keys: [key, "oDraftxx1"],
        looks: {
            oDraftxx1: { title: "Draft" },
            [key]: { title: "Published", color: Hue.of(key), icon: "circle-check" },
        },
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
        { values: { id: target, customer: "Initech" } },
        { context, typeOf: () => deal, read: async () => [row] },
    );

    expect({
        name: action.name,
        title: Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }).render(action.title),
        isPresetting: call.isPresetting,
        chosen: call.current(input, row, deal),
        cleared: call.current(input, { id: "deal-1", properties: { customer: null } }, deal),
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
        share: null,
        caller: principal.user.reference("universe", users.alice),
    };

    // read one line per changed property, in the type's property order, labeled by it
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
            kind: "changed",
            field: "properties.pStage001",
            label: t`Stage`,
            before: "Draft",
            after: "Published",
        },
        {
            kind: "cleared",
            field: "properties.pCusto001",
            label: t`Customer`,
            before: "Acme",
            after: null,
        },
    ]);
});

/** Read the choices a property's calls hold, archived ones too. */
function choicesOf(calls: PropertyField) {
    const { valueType } = Property.field(calls);

    return valueType.kind === "choice" ? valueType.choices : [];
}

/** Run a change, reading the message it refuses with, none when it runs. */
function refusalOf(change: () => unknown): string | undefined {
    try {
        change();

        return undefined;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}
