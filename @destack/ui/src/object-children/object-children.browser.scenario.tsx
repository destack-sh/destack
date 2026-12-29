import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import {
    defineObject,
    field,
    type FindResult,
    nested,
    orderable,
    presentable,
} from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { For, type JSX, Show, useClient, useQuery } from "@destack/view";
import { defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { FrameContext } from "../frame/context.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import {
    ObjectChildren,
    ObjectChildrenAdd,
    ObjectChildrenHeader,
    ObjectChildrenItem,
    ObjectChildrenItemFields,
    ObjectChildrenList,
} from "./object-children.tsx";

/** A chore made of steps. */
const chore = defineObject(
    {
        name: "chore",
        plural: "chores",
        icon: "box",
        title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
        scope: [principal.space],
        fields: {
            /** What to do. */
            title: field.string().labeled(t.context("label")`title`),
            /** When it starts. */
            startsOn: field
                .date()
                .optional()
                .labeled(t.context("label")`start`),
            /** How far it is. */
            status: field
                .state({
                    initial: "open",
                    final: ["done", "canceled"],
                    completed: "done",
                    states: {
                        open: { title: t.context("option")`Open` },
                        done: { title: t.context("option")`Done` },
                        canceled: { title: t.context("option")`Canceled` },
                    },
                    moves: "any",
                    transitions: {
                        finish: { from: ["open"], to: "done", permission: "write" },
                        cancel: { from: ["open"], to: "canceled", permission: "write" },
                    },
                })
                .labeled(t.context("label")`status`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [
            nested({
                in: "self",
                optional: true,
                add: "write",
                move: "write",
                title: t`${plural(argument("count"), { one: "step", other: "steps" })}`,
            }),
            orderable(),
            presentable({ card: ["status", "startsOn"] }),
        ],
    },
    (method) => ({
        create: method.create({ title: t.context("action")`New chore` }),
        update: method.update(),
    }),
);

/** The chores' view. */
const chores = defineView({
    name: "chores",
    title: t.context("title")`Chores`,
    objects: [chore],
    routes: [],
    component: () => import("../test/root.tsx"),
});

/** The chore with steps. */
const HOUSE = {
    call: "chore.create",
    as: "owner",
    input: { title: "Move house" },
    bind: "house",
} as const;

/** Count the steps of a chore without the canceled one, and list each with its fields. */
export const objectChildrenSteps = defineScenario({
    of: chores,
    interaction: viewInteraction,
    name: "steps",
    parameters: {},
    render: () => <Chore />,
    when: [
        HOUSE,
        {
            call: "chore.create",
            as: "owner",
            input: { title: "Rent a van", parent: { id: "$house.id" }, startsOn: "2026-05-04" },
        },
        {
            call: "chore.create",
            as: "owner",
            input: { title: "Pack boxes", parent: { id: "$house.id" }, status: "done" },
        },
        {
            call: "chore.create",
            as: "owner",
            input: { title: "Paint walls", parent: { id: "$house.id" }, status: "canceled" },
            then: [
                { texts: { role: "heading" }, is: ["Steps"] },
                { texts: { css: "[data-slot=section-count]" }, is: ["1/2"] },
                {
                    texts: { css: "[data-slot=item]" },
                    is: ["Rent a vanOpen4 May", "Pack boxesDone", "Paint wallsCanceled"],
                },
                { visible: { role: "button", name: "Add step" }, is: true },
            ],
        },

        // drag the first step below the second
        { pointerMove: { text: "Rent a van" } },
        { pointerDown: {} },
        { pointerMove: { text: "Pack boxes" }, position: { x: 8, y: 18 } },
        {
            pointerUp: {},
            then: [
                {
                    texts: { css: "[data-slot=item]" },
                    is: ["Pack boxesDone", "Rent a vanOpen4 May", "Paint wallsCanceled"],
                },
            ],
        },
    ],
});

/** Offer to add the first step. */
export const objectChildrenNone = defineScenario({
    of: chores,
    interaction: viewInteraction,
    name: "noSteps",
    parameters: {},
    render: () => <Chore />,
    when: [
        {
            ...HOUSE,
            then: [
                { texts: { css: "[data-slot=section]" }, is: ["Add step"] },
                { count: { role: "heading" }, is: 0 },
            ],
        },
    ],
});

/** Refuse to open a chore. */
function refuse(): never {
    throw new TypeError("the chores open no objects");
}

/** Render the steps of the chore that is no step itself. */
function Chore(): JSX.Element {
    const client = useClient({ chore });
    const found = useQuery(() => client.chore.findFirst({ where: { parent: { isNull: true } } }));

    return (
        <ObjectNavigationContext
            value={{ link: () => undefined, open: refuse, enter: refuse, show: refuse }}
        >
            <FrameContext value={chores}>
                <Show when={found()}>{(row) => <Steps chore={row()} />}</Show>
            </FrameContext>
        </ObjectNavigationContext>
    );
}

/** Render the steps of a chore. */
function Steps(properties: {
    /** The chore. */
    readonly chore: FindResult<typeof chore>;
}): JSX.Element {
    const client = useClient({ chore });
    const steps = useQuery(() =>
        client.chore.findMany({ where: { parent: { id: properties.chore.id } } }),
    );

    return (
        <ObjectChildren object={chore} row={properties.chore}>
            <Show when={steps().length > 0} fallback={<ObjectChildrenAdd />}>
                <ObjectChildrenHeader rows={steps()} status={steps.status()} />
                <ObjectChildrenList>
                    <For each={steps()} keyed={(row) => row.id}>
                        {(row) => (
                            <ObjectChildrenItem row={row()}>
                                <ObjectChildrenItemFields row={row()} />
                            </ObjectChildrenItem>
                        )}
                    </For>
                </ObjectChildrenList>
            </Show>
        </ObjectChildren>
    );
}
