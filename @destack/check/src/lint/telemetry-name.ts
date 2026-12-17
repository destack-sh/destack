import type { ESTree, Rule } from "@oxlint/plugins";
import { packageOf } from "./package.ts";

/** A dotted lowercase telemetry signal or attribute name, such as `destack.sync.rebase`. */
const DOTTED_NAME = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/u;

/** The OpenTelemetry semantic convention prefixes allowed beside a package's own scope. */
const SEMCONV_PREFIXES = new Set([
    "client",
    "code",
    "db",
    "dns",
    "enduser",
    "error",
    "exception",
    "file",
    "http",
    "messaging",
    "network",
    "process",
    "rpc",
    "server",
    "service",
    "session",
    "url",
    "user_agent",
]);

/** The packages that wrap OpenTelemetry directly and may call raw SDK instrument methods. */
const TELEMETRY_PACKAGES = new Set(["@destack/environment", "@destack/telemetry"]);

/** The log methods whose first argument is a scoped event name. */
const LOG_METHODS = new Set(["debug", "info", "warn"]);

/** The metric methods whose first argument is a metric name. */
const METRIC_METHODS = new Set(["counter", "upDownCounter", "histogram", "gauge"]);

/** Raw OpenTelemetry instrument methods forbidden outside the telemetry packages. */
const RAW_INSTRUMENT_METHODS = new Set([
    "startSpan",
    "startActiveSpan",
    "createCounter",
    "createUpDownCounter",
    "createHistogram",
    "createGauge",
    "createObservableCounter",
    "createObservableUpDownCounter",
    "createObservableGauge",
]);

/** A test or benchmark file, which may use fixture names and raw OTel helpers. */
const TEST_FILE = /\.(?:test|bench)\.[cm]?[jt]sx?$|\/test\//u;

/** Read a string literal's value, absent for any other expression. */
function stringOf(node: ESTree.Node | null | undefined): string | undefined {
    if (node?.type === "Literal" && typeof node.value === "string") {
        return node.value;
    }

    return undefined;
}

/** Read the scope prefix of a package name, such as `destack.` for `@destack/object`. */
function scopePrefix(packageName: string): string {
    const scope = packageName.replace(/^@/u, "").split("/")[0] ?? packageName;

    return `${scope}.`;
}

/** Report whether a dotted name starts with the package's scope or an OTel semconv prefix. */
function hasAllowedPrefix(name: string, prefix: string): boolean {
    if (name.startsWith(prefix)) {
        return true;
    }
    const head = name.split(".")[0];

    return head !== undefined && SEMCONV_PREFIXES.has(head);
}

/** Enforce scoped, dotted telemetry signal and attribute names, and forbid raw OTel bypasses. */
export const telemetryName: Rule = {
    meta: {
        type: "problem",
        schema: [],
        docs: {
            description: "use scoped dotted names on telemetry signals and bounded scope APIs",
        },
        messages: {
            signal: "telemetry signal '{{name}}' is invalid: start with '{{prefix}}' or an OpenTelemetry convention prefix",
            logPrefix: "log event '{{name}}' is invalid: start with '{{prefix}}'",
            attribute:
                "telemetry attribute '{{key}}' is invalid: use a dotted key starting with '{{prefix}}' or an OpenTelemetry convention prefix",
            rawInstrument: "use TelemetryScope instead of calling '{{method}}' directly",
        },
    },
    create(context) {
        // skip tests, benchmarks, and files outside declared packages
        const filename = context.filename.replaceAll("\\", "/");
        if (TEST_FILE.test(filename)) {
            return {};
        }
        const owned = packageOf(filename, context.settings);
        if (owned === undefined) {
            return {};
        }
        const prefix = scopePrefix(owned.name);
        const isTelemetryPackage = TELEMETRY_PACKAGES.has(owned.name);

        /** Check literal attribute keys in an object expression for dotted namespaced keys. */
        function checkAttributes(node: ESTree.Node | null | undefined): void {
            // skip non-literal attribute expressions
            if (node?.type !== "ObjectExpression") {
                return;
            }

            // check each non-computed property key
            for (const property of node.properties) {
                if (property.type !== "Property" || property.computed) {
                    continue;
                }
                const key =
                    property.key.type === "Literal" && typeof property.key.value === "string"
                        ? property.key.value
                        : property.key.type === "Identifier"
                          ? property.key.name
                          : undefined;
                if (key === undefined) {
                    continue;
                }
                if (!DOTTED_NAME.test(key) || !hasAllowedPrefix(key, prefix)) {
                    context.report({
                        node: property.key,
                        messageId: "attribute",
                        data: { key, prefix },
                    });
                }
            }
        }

        /** Check a span or metric name for a dotted scoped or OpenTelemetry convention prefix. */
        function checkSignal(argument: ESTree.Node | null | undefined): void {
            const name = stringOf(argument);
            if (
                argument !== null &&
                argument !== undefined &&
                name !== undefined &&
                (!DOTTED_NAME.test(name) || !hasAllowedPrefix(name, prefix))
            ) {
                context.report({
                    node: argument,
                    messageId: "signal",
                    data: { name, prefix },
                });
            }
        }

        return {
            CallExpression(node) {
                // inspect member calls on log, metric, span, or raw instrument methods
                const { callee } = node;
                if (callee.type !== "MemberExpression" || callee.computed) {
                    return;
                }
                if (callee.property.type !== "Identifier") {
                    return;
                }
                const method = callee.property.name;
                const receiver =
                    callee.object.type === "Identifier"
                        ? callee.object.name
                        : callee.object.type === "MemberExpression" &&
                            !callee.object.computed &&
                            callee.object.property.type === "Identifier"
                          ? callee.object.property.name
                          : undefined;
                const first = node.arguments[0];

                // ban raw OpenTelemetry instrument methods outside the telemetry packages
                if (!isTelemetryPackage && RAW_INSTRUMENT_METHODS.has(method)) {
                    context.report({
                        node: callee.property,
                        messageId: "rawInstrument",
                        data: { method },
                    });
                }
                // check structured log event names and attributes on log.debug/info/warn
                else if (receiver === "log" && LOG_METHODS.has(method)) {
                    const name = stringOf(first);
                    if (
                        first !== undefined &&
                        name !== undefined &&
                        (!DOTTED_NAME.test(name) || !name.startsWith(prefix))
                    ) {
                        context.report({
                            node: first,
                            messageId: "logPrefix",
                            data: { name, prefix },
                        });
                    }
                    checkAttributes(node.arguments[1]);
                }
                // check metric names and declared attribute keys on metric.counter/upDownCounter/histogram/gauge
                else if (receiver === "metric" && METRIC_METHODS.has(method)) {
                    checkSignal(first);
                    const definition = node.arguments[1];
                    if (definition?.type === "ObjectExpression") {
                        const attributesProperty = definition.properties.find(
                            (property) =>
                                property.type === "Property" &&
                                !property.computed &&
                                property.key.type === "Identifier" &&
                                property.key.name === "attributes",
                        );
                        if (attributesProperty?.type === "Property") {
                            checkAttributes(attributesProperty.value);
                        }
                    }
                }
                // check span names and attributes on scope.span(...)
                else if (method === "span" && node.arguments.length >= 3) {
                    checkSignal(first);
                    checkAttributes(node.arguments[1]);
                }
            },
        };
    },
};
