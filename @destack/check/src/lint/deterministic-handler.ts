import type { Rule } from "@oxlint/plugins";

/** The calls that read the clock, draw at random or use the network, by object and member. */
const NONDETERMINISTIC: Readonly<Record<string, readonly string[]>> = {
    "": ["fetch"],
    Date: ["now"],
    Math: ["random"],
    crypto: ["randomUUID", "getRandomValues"],
    performance: ["now"],
};

/** The phases of a handler that run in the transaction, again on every attempt. */
const TRANSACTION_PHASES = new Set(["handle", "authorize"]);

/** An AST node the rule walks, by the fields it reads. */
interface Node {
    /** The node's AST type. */
    readonly type: string;
    /** The node containing this one, absent at the root. */
    readonly parent?: Node | null;
}

/** The code that runs again on every attempt: a method's handler, or a workflow's function. */
type Handler = "method" | "workflow";

/** What a workflow's function records a nondeterministic value or effect with. */
const STEP_REPLACEMENT = "step.run(name, schema, work)";

/** Reject reading the clock, drawing at random and using the network in handlers and workflows. */
export const deterministicHandler: Rule = {
    meta: {
        type: "problem",
        schema: [],
        docs: { description: "keep method handlers and workflow functions deterministic" },
        messages: {
            call: "a handler runs again on every attempt: use {{replacement}} in place of {{name}}",
            step: "a workflow runs again on every advance: use {{replacement}} in place of {{name}}",
        },
    },
    create(context) {
        return {
            CallExpression(node) {
                // read the called global or member
                const callee = node.callee;
                const name =
                    callee.type === "Identifier"
                        ? { object: "", member: callee.name }
                        : callee.type === "MemberExpression" &&
                            callee.object.type === "Identifier" &&
                            callee.property.type === "Identifier"
                          ? { object: callee.object.name, member: callee.property.name }
                          : undefined;

                // report a nondeterministic call inside a handler or a workflow
                const isNondeterministic =
                    name !== undefined &&
                    (NONDETERMINISTIC[name.object]?.includes(name.member) ?? false);
                const handler = handlerOf(node);
                if (name !== undefined && isNondeterministic && handler !== undefined) {
                    const called =
                        name.object === "" ? name.member : `${name.object}.${name.member}`;
                    context.report({
                        node,
                        messageId: handler === "method" ? "call" : "step",
                        data: {
                            name: `${called}()`,
                            replacement:
                                handler === "method" ? replacementOf(called) : STEP_REPLACEMENT,
                        },
                    });
                }
            },
            NewExpression(node) {
                // report a clock read through a date without arguments in a handler or a workflow
                const isClock =
                    node.callee.type === "Identifier" &&
                    node.callee.name === "Date" &&
                    node.arguments.length === 0;
                const handler = handlerOf(node);
                if (isClock && handler !== undefined) {
                    context.report({
                        node,
                        messageId: handler === "method" ? "call" : "step",
                        data: {
                            name: "new Date()",
                            replacement: handler === "method" ? "call.now" : STEP_REPLACEMENT,
                        },
                    });
                }
            },
        };
    },
};

/** Read the call method a handler uses in place of a nondeterministic call. */
function replacementOf(called: string): string {
    if (called === "Math.random" || called === "crypto.getRandomValues") {
        return "call.random()";
    } else if (called === "crypto.randomUUID") {
        return "call.deriveId(type.identity)";
    } else if (called === "fetch") {
        return "a prepare phase";
    } else {
        return "call.now";
    }
}

/** Read whether a node sits in a method's handler or a workflow's function. */
function handlerOf(node: Node): Handler | undefined {
    for (let current = node.parent; current !== undefined && current !== null;) {
        const parent = current.parent;
        // leave the work a workflow's step records, which runs once
        if (isFunction(current) && isCallOf(parent, "run", current)) {
            return undefined;
        }
        // take a method's handling or authorization
        else if (
            isFunction(current) &&
            parent !== undefined &&
            parent !== null &&
            isHandler(current, parent)
        ) {
            return "method";
        }
        // take a workflow's function
        else if (isFunction(current) && isRun(current, parent)) {
            return "workflow";
        }
        current = parent;
    }

    return undefined;
}

/** Decide whether a node calls a member with an argument. */
function isCallOf(node: Node | null | undefined, member: string, argument: Node): boolean {
    // read the call's callee and arguments
    if (
        node === undefined ||
        node === null ||
        node.type !== "CallExpression" ||
        !("callee" in node) ||
        !("arguments" in node) ||
        !Array.isArray(node.arguments)
    ) {
        return false;
    }
    const called: readonly unknown[] = node.arguments;

    return isMember(node.callee, member) && called.includes(argument);
}

/** Decide whether a function is the `run` of a `workflowServer(workflow, { run })` call. */
function isRun(function_: Node, property: Node | null | undefined): boolean {
    return (
        isPropertyOf(property, "run", function_) && isArgumentOf(property?.parent, "workflowServer")
    );
}

/** Decide whether a node is the second argument of a call to a function by name. */
function isArgumentOf(argument: Node | null | undefined, name: string): boolean {
    // read the call around the argument
    const call = argument?.parent;
    if (
        call === undefined ||
        call === null ||
        call.type !== "CallExpression" ||
        !("callee" in call) ||
        !("arguments" in call) ||
        !Array.isArray(call.arguments)
    ) {
        return false;
    }
    const called: readonly unknown[] = call.arguments;

    return isIdentifier(call.callee) && call.callee.name === name && called[1] === argument;
}

/** Decide whether a node is an object's property by name, with a value when given. */
function isPropertyOf(node: Node | null | undefined, name: string, value?: Node): boolean {
    return (
        node !== undefined &&
        node !== null &&
        node.type === "Property" &&
        "key" in node &&
        isIdentifier(node.key) &&
        node.key.name === name &&
        (value === undefined || ("value" in node && node.value === value))
    );
}

/** Decide whether a function handles or authorizes a method of a handler or a server. */
function isHandler(function_: Node, property: Node): boolean {
    // read the object the function's property sits in
    if (property.type !== "Property" || !("value" in property) || property.value !== function_) {
        return false;
    }
    const object = property.parent;
    if (object === undefined || object === null || object.type !== "ObjectExpression") {
        return false;
    }

    // accept a method's value in the implemented methods, or a transaction phase of its handler
    const key = "key" in property && isIdentifier(property.key) ? property.key.name : undefined;
    const handler = object.parent;
    const isTransactionPhase =
        key !== undefined &&
        TRANSACTION_PHASES.has(key) &&
        handler !== undefined &&
        handler !== null &&
        handler.type === "Property" &&
        isImplemented(handler.parent);

    return isImplemented(object) || isTransactionPhase;
}

/** Decide whether an object has a type's methods: a handler's, or the `methods` of a server. */
function isImplemented(object: Node | null | undefined): boolean {
    // take the methods of `defineHandler(type, { … })`
    if (isArgumentOf(object, "defineHandler")) {
        return true;
    }

    // take the methods of an object's server: named `…Server`, or listed in a package's objects
    const property = object?.parent;
    const server = property?.parent;
    const around = server?.parent;

    return (
        isPropertyOf(property, "methods") &&
        (isServer(around) || isPropertyOf(around?.parent?.parent, "objects"))
    );
}

/** Decide whether a node declares or returns an object's server, a name ending in `Server`. */
function isServer(node: Node | null | undefined): boolean {
    // read the constant, or the function returning it
    const declared = node?.type === "ReturnStatement" ? node.parent?.parent : node;

    return (
        declared !== undefined &&
        declared !== null &&
        "id" in declared &&
        isIdentifier(declared.id) &&
        declared.id.name.endsWith("Server")
    );
}

/** Decide whether a node is a function. */
function isFunction(node: Node): boolean {
    return node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression";
}

/** Decide whether a node is an identifier. */
function isIdentifier(
    node: unknown,
): node is { readonly type: "Identifier"; readonly name: string } {
    return (
        typeof node === "object" && node !== null && "type" in node && node.type === "Identifier"
    );
}

/** Decide whether a node reads a member by name. */
function isMember(node: unknown, member: string): boolean {
    return (
        typeof node === "object" &&
        node !== null &&
        "type" in node &&
        node.type === "MemberExpression" &&
        "property" in node &&
        isIdentifier(node.property) &&
        node.property.name === member
    );
}
