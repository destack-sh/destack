import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, reaction, revision, tracked, update } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { type JSX, Show, useClient, useQuery } from "@destack/view";
import { defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { ObjectUpdate } from "./object-update.tsx";

/** A plan that takes updates on how it goes. */
const plan = defineObject(
    {
        name: "plan",
        plural: "plans",
        title: t`${plural(argument("count"), { one: "plan", other: "plans" })}`,
        scope: [principal.space],
        fields: {
            /** What the plan is about. */
            title: field.string(schema.string().max(200)).labeled(t.context("label")`title`),
        },
        attachments: [update.attach({ by: "write" })],
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [tracked({ by: "write" })],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** A view of plans, whose scenarios render one plan's newest update. */
const plans = defineView({
    name: "plans",
    title: t.context("title")`Plans`,
    objects: [plan, update, reaction, revision],
    component: () => import("../../tests/fixture/root.tsx"),
});

/** A plan with two updates, of which only the newer shows. */
export const objectUpdateNewest = defineScenario({
    of: plans,
    interaction: viewInteraction,
    name: "newest",
    parameters: {},
    render: () => <FirstPlan />,
    when: [
        { call: "plan.create", as: "owner", input: { title: "Offsite" }, bind: "offsite" },
        {
            call: "update.create",
            as: "owner",
            input: {
                parent: "$offsite.reference",
                health: "onTrack",
                body: [{ text: "Venue booked" }],
            },
        },
        {
            call: "update.create",
            as: "owner",
            input: {
                parent: "$offsite.reference",
                health: "atRisk",
                body: [{ text: "Train strike" }],
            },
        },
    ],
    then: [
        { count: { role: "heading", name: "Latest update" }, is: 1 },
        { texts: { css: "[data-slot=activity-card] [data-slot=activity-value]" }, is: ["At risk"] },
        { count: { text: "Train strike" }, is: 1 },
        { count: { text: "Venue booked" }, is: 0 },
        { count: { role: "button", name: "Post update" }, is: 1 },
    ],
});

/** A plan without updates, which offers to post the first. */
export const objectUpdateNone = defineScenario({
    of: plans,
    interaction: viewInteraction,
    name: "none",
    parameters: {},
    render: () => <FirstPlan />,
    when: [{ call: "plan.create", as: "owner", input: { title: "Offsite" } }],
    then: [
        { count: { role: "heading", name: "Latest update" }, is: 1 },
        { count: { text: "No updates" }, is: 1 },
        { count: { role: "button", name: "Post update" }, is: 1 },
    ],
});

/** Render the first plan's newest update section. */
function FirstPlan(): JSX.Element {
    // read the plans
    const client = useClient({ plan });
    const rows = useQuery(() => client.plan.findMany({}));

    return <Show when={rows()[0]}>{(row) => <ObjectUpdate object={plan} row={row()} />}</Show>;
}
