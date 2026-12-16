import type { EncodedSearchResult } from "@destack/object/client";
import type { ObjectTypeReference } from "@destack/sync";
import { canonicalize, present } from "@destack/schema";
import type { Clock } from "@destack/environment";
import type { CommandBody } from "../command/command.ts";
import type { Terminal } from "../terminal/index.ts";
import { PlacementEndpoint } from "@destack/account/object";
import objectPackage from "@destack/object/package";

/** Default maximum hits shown by `destack search`. */
const DEFAULT_LIMIT = 20;

/** Polling interval for `destack search --watch`, in milliseconds. */
const WATCH_INTERVAL_MILLISECONDS = 500;

/** One search invocation's normalized parameters. */
export interface SpaceSearchQuery {
    /** The space scope to search within. */
    readonly scope: string;
    /** The search query text, empty for recently updated objects. */
    readonly text: string;
    /** Optional object type references to narrow the search to. */
    readonly types?: readonly ObjectTypeReference[];
    /** Maximum number of hits to return. */
    readonly limit: number;
    /** Whether to correct typos when exact search finds nothing. */
    readonly typos: "correct" | "keep";
    /** Optional creator or owner subject identifier. */
    readonly creator?: string;
    /** Optional immediate parent object identifier. */
    readonly parent?: string;
    /** Whether to include archived objects. */
    readonly includeArchived?: boolean;
    /** Whether to include trashed objects. */
    readonly includeDeleted?: boolean;
    /** Whether to return facet counts over matched hits. */
    readonly facets?: boolean;
}

/** Search objects across the active space, optionally watching for live updates. */
export const searchCommand: CommandBody = {
    isJson: true,
    arguments: [{ name: "query", default: "" }],
    options: {
        type: {
            description: "Filter to comma-separated object type names",
            type: "string",
        },
        creator: {
            description: "Filter by creator or owner subject identifier",
            type: "string",
        },
        parent: {
            description: "Filter by immediate parent object identifier",
            type: "string",
        },
        limit: {
            description: "Maximum number of hits to return (default 20)",
            type: "string",
        },
        facets: {
            description: "Include facet counts grouped by dimension",
            type: "boolean",
        },
        archived: {
            description: "Include archived objects",
            type: "boolean",
        },
        deleted: {
            description: "Include trashed objects",
            type: "boolean",
        },
        watch: {
            description: "Stream updated search results until interrupted",
            type: "boolean",
        },
    },
    async run({ arguments: { query: text }, options, isJson: json }, context) {
        // connect to the active space's object store
        const location = await context.locate();
        const session = await context.session();
        const connection = session.connection(
            objectPackage,
            location.placement.space,
            async () => PlacementEndpoint.host(location),
            context.consent(),
        );
        context.defer(() => connection.close("the command finished"));

        // resolve optional type names against the space's described object types
        const typeOption = options["type"];
        const typeNames = parseTypeNames(typeof typeOption === "string" ? typeOption : undefined);
        const types =
            typeNames === undefined
                ? undefined
                : (await connection.types())
                      .filter((entry) => typeNames.has(entry.name))
                      .map((entry) => ({ packageId: entry.package.id, type: entry.name }));

        // parse numeric and string option values
        const limitOption = options["limit"];
        const parsedLimit =
            typeof limitOption === "string" ? Number.parseInt(limitOption, 10) : DEFAULT_LIMIT;
        const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : DEFAULT_LIMIT;
        const creatorOption = options["creator"];
        const parentOption = options["parent"];

        // build the search query from CLI arguments and flags
        const query: SpaceSearchQuery = {
            scope: location.placement.space,
            text: present(text, "the query, which defaults to empty"),
            limit,
            typos: "correct",
            ...(types === undefined ? {} : { types }),
            ...(typeof creatorOption === "string" ? { creator: creatorOption } : {}),
            ...(typeof parentOption === "string" ? { parent: parentOption } : {}),
            ...(options["archived"] === true ? { includeArchived: true } : {}),
            ...(options["deleted"] === true ? { includeDeleted: true } : {}),
            ...(options["facets"] === true ? { facets: true } : {}),
        };

        // stream distinct updates when --watch is set
        if (options["watch"] === true) {
            const controller = new AbortController();
            using subscription = context.environment.process.on("SIGINT", () => controller.abort());
            void subscription;
            try {
                for await (const result of SpaceSearch.watch(
                    (input, signal) => connection.searchStore(input, signal),
                    query,
                    context.environment.clock,
                    controller.signal,
                )) {
                    await context.terminal.print(
                        json
                            ? JSON.stringify(result)
                            : SpaceSearch.render(result, context.terminal),
                    );
                }
            } finally {
                controller.abort();
            }

            return;
        }

        // run a single search and print the result
        const result = await connection.searchStore(query);
        await context.terminal.print(
            json ? JSON.stringify(result) : SpaceSearch.render(result, context.terminal),
        );
    },
};

/** Space search helpers shared between `destack search` and tests. */
export const SpaceSearch = {
    /** Yield each distinct search result until aborted, polling on `clock`. */
    async *watch(
        execute: (query: SpaceSearchQuery, signal: AbortSignal) => Promise<EncodedSearchResult>,
        query: SpaceSearchQuery,
        clock: Pick<Clock, "sleep">,
        signal: AbortSignal,
        intervalMilliseconds: number = WATCH_INTERVAL_MILLISECONDS,
    ): AsyncGenerator<EncodedSearchResult> {
        // yield initial result and any subsequent result whose canonical payload changes
        let previous: string | undefined;
        while (!signal.aborted) {
            const result = await execute(query, signal);
            const serialized = canonicalize(result);
            if (serialized !== previous) {
                previous = serialized;
                yield result;
            }
            if (signal.aborted) {
                return;
            }
            try {
                await clock.sleep(intervalMilliseconds, signal);
            } catch (error) {
                if (signal.aborted && error === signal.reason) {
                    return;
                }
                throw error;
            }
        }
    },

    /** Render a search result as concise terminal lines. */
    render(result: EncodedSearchResult, terminal: Pick<Terminal, "style">): string {
        // show a correction notice when typos were fixed
        const lines: string[] = [];
        if (result.isCorrected) {
            lines.push(terminal.style("dim", `Showing results for "${result.text}"`));
        }
        if (result.hits.length === 0) {
            lines.push(terminal.style("dim", "No matches."));

            return lines.join("\n");
        }

        // format each hit with its type, title/id, and optional excerpt
        for (const hit of result.hits) {
            const title =
                typeof hit.row["title"] === "string"
                    ? hit.row["title"]
                    : typeof hit.row["name"] === "string"
                      ? hit.row["name"]
                      : hit.reference.id;
            const label = `${terminal.style("dim", hit.reference.type)}  ${terminal.style("bold", title)}  ${terminal.style("dim", hit.reference.id)}`;
            lines.push(label);
            if (hit.excerpt !== undefined) {
                lines.push(`  ${terminal.style("dim", hit.excerpt)}`);
            }
        }

        // append facet summary when requested
        if (result.facets !== undefined) {
            const typeFacets = result.facets["type"];
            if (typeFacets !== undefined) {
                const summary = Object.entries(typeFacets)
                    .map(([name, count]) => `${name} (${count})`)
                    .join(" · ");
                if (summary !== "") {
                    lines.push(terminal.style("dim", summary));
                }
            }
        }

        return lines.join("\n");
    },
};

/** Parse comma-separated type names from `--type`. */
function parseTypeNames(raw: string | undefined): Set<string> | undefined {
    if (raw === undefined) {
        return undefined;
    }
    const names = raw
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "");

    return names.length === 0 ? undefined : new Set(names);
}
