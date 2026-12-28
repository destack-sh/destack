import { testSimulation } from "@destack/test/world";
import { expect, test } from "@destack/test";
import { schema, toJsonSchema } from "@destack/schema";
import { Plan, type Compatibility, type Step } from "./plan.ts";

/** Plan a change between two schemas, reading a refusal as its message. */
function plan(
    before: schema.Schema,
    after: schema.Schema,
    compatibility: Compatibility,
    isConverted = false,
) {
    try {
        return Plan.of({
            target: "value",
            before: toJsonSchema(before),
            after: toJsonSchema(after),
            release: "2026.10.0",
            compatibility,
            isConverted,
        }).steps;
    } catch (error) {
        if (!(error instanceof Error)) {
            throw error;
        }

        return error.message;
    }
}

test("plan schema changes by readers", () => {
    const small = schema.enum(["a"]);
    const large = schema.enum(["a", "b"]);
    const other = schema.number();

    expect([
        plan(small, small, "backward"),
        plan(small, large, "backward"),
        plan(large, small, "backward"),
        plan(large, small, "backward", true),
        plan(small, other, "backward", true),
        plan(large, small, "forward"),
        plan(small, large, "forward"),
        plan(small, other, "forward"),
    ]).toEqual([
        [],
        [{ action: "update", risk: "safe", target: "value", detail: "wider values" }],
        "cannot reach the desired state: value: declare a conversion for 2026.10.0",
        [
            {
                action: "convert",
                risk: "fallible",
                target: "value",
                detail: "convert values to 2026.10.0",
            },
        ],
        [
            {
                action: "convert",
                risk: "fallible",
                target: "value",
                detail: "convert values to 2026.10.0",
            },
        ],
        [{ action: "update", risk: "safe", target: "value", detail: "narrower values" }],
        [
            {
                action: "update",
                risk: "backward-incompatible",
                target: "value",
                detail: "wider values: earlier readers stay on their release",
            },
        ],
        [
            {
                action: "update",
                risk: "backward-incompatible",
                target: "value",
                detail: "incompatible values: earlier readers stay on their release",
            },
        ],
    ]);
});

test("classify and digest plans", async () => {
    const add: Step = {
        action: "create",
        target: "table/note/column/priority",
        risk: "safe",
        detail: "add column priority",
    };
    const drop: Step = {
        action: "delete",
        target: "table/note/column/body",
        risk: "destructive",
        detail: "drop column body",
    };

    // rank plans by their highest risk, safe when empty
    expect([Plan.classify({ steps: [] }), Plan.classify({ steps: [add, drop] })]).toEqual([
        "safe",
        "destructive",
    ]);

    // digest the same steps equally and different steps differently, in a world
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    const first = await Plan.digest({ steps: [add, drop] }, crypto);
    expect(await Plan.digest({ steps: [add, drop] }, crypto)).toBe(first);
    expect(await Plan.digest({ steps: [drop, add] }, crypto)).not.toBe(first);
});

test("approve a plan by its approved steps", async () => {
    // approve a removal and a grant
    const { crypto } = testSimulation().environment("test");
    const add: Step = { action: "create", risk: "safe", target: "a", detail: "add a" };
    const drop: Step = { action: "delete", risk: "destructive", target: "b", detail: "drop b" };
    const give: Step = { action: "grant", risk: "privileged", target: "c", detail: "give c" };
    const reviewed = { steps: [drop, give] };
    const approval = { plan: reviewed, approvedPlan: await Plan.digest(reviewed, crypto) };

    // ask for a removal and for a grant alone
    const plans = [[], [add], [drop], [give], [add, drop]].map((steps) => ({ steps }));
    expect(plans.map((each) => Plan.needsApproval(each))).toEqual([false, false, true, true, true]);

    // cover the plan and its remaining steps, and no other step
    const covered = [reviewed, { steps: [give] }, { steps: [drop, give, add] }].map(
        async (each) => await Plan.isApproved(each, approval, crypto),
    );
    expect(await Promise.all(covered)).toEqual([true, true, false]);

    // refuse the steps of a stored plan that nobody approved
    const waiting = { plan: reviewed, approvedPlan: null };
    expect(await Plan.isApproved({ steps: [give] }, waiting, crypto)).toBe(false);
});
