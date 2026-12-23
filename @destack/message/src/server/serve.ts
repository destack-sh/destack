import type { ServerDefinition } from "@destack/object/server";
import { Task } from "@destack/workflow";
import { workflowServer } from "@destack/workflow/server";
import messageHandler from "../object/message.handler.ts";
import { task } from "../object/task.ts";
import type messagePackage from "../package.ts";
import { endpointServer } from "./endpoint.ts";
import { messageServer, type MessageOptions } from "./message.ts";

/** Serve messages through the given providers, with webhook endpoints and the package's tasks. */
export function serveMessages(options: MessageOptions): ServerDefinition<typeof messagePackage> {
    // forget browsers their push services forgot through the package's tasks
    const tasks = workflowServer(task, { run: (step, input) => new Task(step, input).run() });

    return {
        handlers: [messageHandler],
        objects: {
            message: messageServer(options),
            endpoint: endpointServer(options.keys),
        },
        types: tasks.types,
    };
}
