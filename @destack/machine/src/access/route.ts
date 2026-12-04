import type { UniverseOrigin } from "@destack/account/address";
import { hostname } from "@destack/account/object";
import { type MethodContext } from "@destack/object";
import { Route, route, type RouteRule } from "@destack/installation/object";
import type {} from "@destack/package/import-meta";
import { InstallationError } from "@destack/installation/error";

/** Implement the routes of a space, refusing an account's own hostname a machine does not serve. */
export function implementRoute(isServingHostnames: boolean, universe: UniverseOrigin) {
    return route.implement({
        methods: {
            create: async (call, next) => {
                // refuse a route on an account's own hostname no request would reach, then a hostname outside the account
                if (!isServingHostnames && !universe.covers(call.input.hostname)) {
                    throw InstallationError.of(
                        "HOSTNAME_BLOCKED",
                        `cannot route '${call.input.hostname}': its requests do not reach this space's machine`,
                    );
                }
                await requireHostname(call, call.input.hostname);
                requireRules(call.input.installation !== undefined, call.input.rules);

                return next();
            },
            update: async (call, next) => {
                // refuse rules that cannot serve, such as an entry of an installation the route lacks
                const current = await call.read(route).findFirst({ where: { id: call.target.id } });
                const installed =
                    call.input.installation === undefined
                        ? current?.installation
                        : call.input.installation;
                requireRules(
                    installed !== undefined && installed !== null,
                    call.input.rules ?? current?.rules ?? [],
                );

                return next();
            },
        },
    });
}

/** Require rules that can serve: one redirect or entry each, valid patterns, an installation. */
function requireRules(hasInstallation: boolean, rules: readonly RouteRule[]): void {
    for (const rule of rules) {
        // require exactly one of a redirect and an entry
        const isRedirect = (rule.filters ?? []).some((filter) => filter.kind === "redirect");
        if (isRedirect === (rule.entry !== undefined)) {
            throw InstallationError.of(
                "ROUTE_INVALID",
                "route rule is invalid: must either redirect or have an entry",
            );
        }

        // require patterns that compile
        const values = [...(rule.matches?.headers ?? []), ...(rule.matches?.query ?? [])];
        const invalid = values.find(
            (each) => each.kind === "regex" && Route.pattern(each.value) === undefined,
        );
        if (invalid !== undefined) {
            throw InstallationError.of(
                "ROUTE_INVALID",
                `pattern '${invalid.value}' for '${invalid.name}' is invalid: must be a URL pattern`,
            );
        }

        // require the installation an installation's entry is served from
        if (rule.entry !== undefined && rule.entry.kind !== "url" && !hasInstallation) {
            throw InstallationError.of(
                "ROUTE_INVALID",
                `route is invalid: a route serving an installation's ${rule.entry.kind} needs its installation`,
            );
        }
    }
}

/** Require a hostname of the space's account by name, the only hostnames its store follows. */
async function requireHostname(call: MethodContext, name: string): Promise<void> {
    // refuse a hostname the space's account lacks
    const [owned] = await call.read(hostname).findMany({ where: { name } });
    if (owned === undefined) {
        throw InstallationError.of("HOSTNAME_NOT_FOUND", `hostname '${name}' not found`);
    }
}
