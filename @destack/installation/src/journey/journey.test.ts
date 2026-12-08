import { t } from "@destack/locale";
import { PackageId } from "@destack/package";
import { expect, test } from "@destack/test";
import { defineJourney } from "../declare/journey.ts";
import { JourneyStep } from "./journey.ts";

/** The package declaring the journey's types. */
const TASKS = PackageId.parse("package-01996ab0-0000-7000-8000-000000000002");

/** Declare a journey from a first project to three planned tasks. */
function firstProject() {
    return defineJourney({
        name: "firstProject",
        title: t`Plan your first project`,
        description: t`Make a project and plan its work as tasks.`,
        steps: [
            {
                name: "project",
                title: t`Make a project`,
                description: t`A project groups the work toward one goal.`,
                type: { packageId: TASKS, type: "project" },
                count: 1,
            },
            {
                name: "plan",
                title: t`Plan its tasks`,
                description: t`Add a task for each piece of work.`,
                type: { packageId: TASKS, type: "task" },
                count: 3,
            },
        ],
    });
}

/** Declare a journey without steps. */
function emptyJourney() {
    return defineJourney({ name: "empty", title: t`Empty`, description: t`Nothing.`, steps: [] });
}

test("decide a step done at its count", () => {
    // read the planning step at two, three and four tasks
    const [, plan] = firstProject().steps;
    const done = [2, 3, 4].map((found) => plan !== undefined && JourneyStep.isDone(plan, found));

    expect(done).toEqual([false, true, true]);
});

test("refuse a journey without steps", () => {
    // refuse an empty journey as it is declared
    expect(emptyJourney).toThrow("Too small: expected array to have >=1 items");
});
