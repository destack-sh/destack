import { t } from "@destack/locale";
import { definePackage } from "@destack/object";
import { WorkflowError } from "./error/index.ts";
import { job } from "./job/object.ts";

/** The workflow package serving placed jobs across spaces. */
export default definePackage({
    title: t.context("title")`Workflow`,
    description: t`Run durable functions step by step as objects of the space they run in.`,
    icon: "app/automations",
    color: "blue",
    objects: [job],
    errors: WorkflowError,
});
