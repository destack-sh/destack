import { type JsonObject, nth, schema } from "@destack/schema";
import { type CommandBody, CommandOption } from "../command/command.ts";
import type { CommandContext } from "../command/context.ts";
import { CliError } from "../error/index.ts";
import { McpProxy } from "./mcp.ts";

/** The answer of a space's MCP endpoint to its `call` tool. */
const BATCH_REPLY = schema.looseObject({
    result: schema
        .looseObject({
            isError: schema.boolean().exactOptional(),
            content: schema.tuple([schema.looseObject({ text: schema.string() })]),
        })
        .exactOptional(),
    error: schema.looseObject({ message: schema.string() }).exactOptional(),
});

/** The change a batch made: what undo takes, and the result of each call. */
const BATCH_ANSWER = schema.object({
    request: schema.string(),
    results: schema.array(schema.json()),
});

/** The identifier and title of the object a call answers. */
const BATCH_RESULT = schema.looseObject({
    id: schema.string(),
    title: schema.string().exactOptional(),
});

/** The object and method a call names, and its identifier unless it creates one. */
const BATCH_CALL = schema.looseObject({
    object: schema.string(),
    method: schema.string(),
    id: schema.string().exactOptional(),
});

/** Run calls of any objects as one change, as the MCP `call` tool takes them. */
export const batchCommand: CommandBody = {
    isJson: true,
    options: {
        input: {
            type: "string",
            description:
                'Calls as JSON or a line each, from @file or - for stdin, such as {"object":"task","method":"create","input":{"title":"Ship"}}',
        },
    },
    async run({ options, isJson: json }, context) {
        // read the calls, refusing none
        const { environment, terminal } = context;
        const read = await CommandOption.jsonInput(
            options["input"],
            "input",
            environment,
            terminal,
        );
        const calls = read.kind === "single" ? [read.item] : read.items;
        if (options["input"] === undefined || calls.length === 0) {
            throw CliError.of("USAGE_INVALID", "option '--input' is invalid: must have a call");
        }

        // name each object by its package, as the space knows no installation's name
        const discovery = await context.discovery();
        const named = calls.map((call) => {
            const word = schema.string().safeParse(call["object"]);
            const noun = word.success ? discovery.find(word.data) : undefined;

            return noun === undefined
                ? call
                : { ...call, object: `${noun.entry.packageId}:${noun.entry.type}` };
        });

        // send them to the space as one call of its tool
        const { endpoint, send } = await McpProxy.locate(context, false);
        const parameters = { name: "call", arguments: { calls: named } };
        const request = { jsonrpc: "2.0", id: 1, method: "tools/call", params: parameters };
        const line = await McpProxy.forward(JSON.stringify(request), endpoint, send);
        const { result, error } = BATCH_REPLY.parse(JSON.parse(line ?? "{}"));
        const text = result?.content[0].text;
        if (text === undefined || result?.isError === true) {
            await refuseDestructive(calls, context);
            throw CliError.of(
                "BATCH_INVALID",
                text ?? error?.message ?? "the space did not answer",
            );
        }

        // print the answer for a program
        if (json) {
            await terminal.print(text);

            return;
        }

        // say what each call did, by the object it answers, else the one it names
        const { request: requestId, results } = BATCH_ANSWER.parse(JSON.parse(text));
        const changes = await Promise.all(
            calls.map(async (call, index) => {
                // find the type a call names, and the object it answers
                const { object, method, id } = BATCH_CALL.parse(call);
                const noun = await discovery.find(object)?.open(context);
                const heading = BATCH_RESULT.safeParse(results[index]).data;

                return { object, method, noun, heading: { id, ...heading } };
            }),
        );
        const lines = changes.map(({ object, method, noun, heading }) =>
            noun === undefined
                ? terminal.event("Changed", "done", object, heading.id)
                : noun.event(method, heading, terminal),
        );
        await terminal.print(lines.join("\n"));

        // tell a person how to take them back, where undo takes back every call
        const { object, heading } = nth(changes, 0);
        const isUndoable =
            heading.id !== undefined &&
            changes.every(({ noun, method }) => noun?.isUndoable(method) === true);
        if (terminal.isTerminal && isUndoable) {
            const undo = `destack ${object} ${heading.id} undo --request ${requestId}`;
            await terminal.print(terminal.hint("undo", undo));
        }
    },
};

/** Refuse a call that removes an object for good, by the command that asks before it. */
async function refuseDestructive(
    calls: readonly JsonObject[],
    context: CommandContext,
): Promise<void> {
    const discovery = await context.discovery();
    for (const each of calls) {
        // open the type the call names
        const call = BATCH_CALL.safeParse(each).data;
        const noun =
            call === undefined ? undefined : await discovery.find(call.object)?.open(context);
        if (call === undefined || noun === undefined) {
            continue;
        }

        // refuse its destructive method
        const { object, method, id = "$" } = call;
        if (noun.type.methods[method] !== undefined && noun.type.isDestructive(method)) {
            const target = id.startsWith("$") ? "<id>" : id;
            const command = `destack ${object} ${target} ${method} --yes`;
            throw CliError.of(
                "COMMAND_BLOCKED",
                `cannot run '${method}' in a batch: run '${command}' instead`,
            );
        }
    }
}
