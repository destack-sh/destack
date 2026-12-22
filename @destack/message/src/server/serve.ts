import type { PackageImplementation } from "@destack/object/server";
import { Task } from "@destack/workflow";
import { implementWorkflow } from "@destack/workflow/server";
import { task } from "../object/task.ts";
import type messagePackage from "../package.ts";
import { implementEndpoint } from "./endpoint.ts";
import { implementMessage, type MessageOptions } from "./message.ts";

/** Serve messages through the given providers, with webhook endpoints and the package's tasks. */
export function serveMessages(
    options: MessageOptions,
): PackageImplementation<typeof messagePackage> {
    // forget browsers their push services forgot through the package's tasks
    const tasks = implementWorkflow(task, { run: (step, input) => new Task(step, input).run() });

    return {
        objects: [implementMessage(options), implementEndpoint(options.keys), ...tasks.objects],
    };
}
