import { Condition, type JsonCondition } from "@destack/db";
import { Markdown } from "@destack/object/markdown";
import type { SearchRequest, SearchResult } from "@destack/object/client";
import { present } from "@destack/schema";
import type { CommandBody } from "../command/command.ts";
import type { Subject } from "@destack/sync";
import { Cell } from "../terminal/cell.ts";
import { GAP, INDENT, type Terminal } from "../terminal/index.ts";
import { CliError } from "../error/index.ts";
import { References } from "../terminal/frame.ts";
import { PlacementEndpoint } from "@destack/account/object";
import objectPackage from "@destack/object/package";

/** Default maximum hits shown by `destack search`. */
const DEFAULT_LIMIT = 20;

/** The References column for excerpt mentions. */
const EXCERPT = "excerpt";

/** Search objects across the active space. */
export const searchCommand: CommandBody = {
    isJson: true,
    arguments: [{ name: "query", default: "" }],
    options: {
        type: {
            type: "string",
            example: "task",
        },
        app: {
            type: "string",
            example: "@destack/tasks",
        },
        since: {
            type: "string",
            description: "First day",
            example: "2026-12-01",
        },
        until: {
            type: "string",
            description: "Day after the last",
            example: "2026-12-18",
        },
        creator: {
            type: "string",
            example: "@nora",
        },
        parent: {
            type: "string",
            example: "TASK-38",
        },
        where: { type: "string", description: "Filter", example: '{"status":"todo"}' },
        limit: {
            type: "string",
            description: "Number of results",
            example: "20",
        },
        facets: {
            type: "boolean",
            description: "Show counts",
        },
        archived: {
            type: "boolean",
            description: "Include archived objects",
        },
        deleted: {
            type: "boolean",
            description: "Include the trash",
        },
    },
    async run({ arguments: { query: text }, options, isJson: json }, context) {
        // locate the active space and open the person's session in parallel
        const [location, session] = await Promise.all([context.locate(), context.session()]);
        const connection = session.connection(
            objectPackage,
            location.placement.space,
            async () => PlacementEndpoint.host(location),
            context.consent(),
        );
        context.defer(() => connection.close("the command finished"));

        // resolve type and app filters only when asked, skipping the types round trip otherwise
        const typeOption = options["type"];
        const typeNames = parseNames(typeof typeOption === "string" ? typeOption : undefined);
        const appOption = options["app"];
        const appNames = parseNames(typeof appOption === "string" ? appOption : undefined);
        const described =
            typeNames === undefined && appNames === undefined
                ? []
                : await connection.types(location.placement.space);
        const types =
            typeNames === undefined
                ? undefined
                : described
                      .filter((entry) => typeNames.has(entry.name))
                      .map((entry) => ({ packageId: entry.package.id, type: entry.name }));
        const packages =
            appNames === undefined
                ? undefined
                : [...appNames].map((name) => {
                      // refuse an app that serves no objects here
                      const entry = described.find((each) => each.package.name === name);
                      if (entry === undefined) {
                          throw CliError.of(
                              "USAGE_INVALID",
                              `usage is invalid: app '${name}' serves no objects in this space`,
                          );
                      }

                      return entry.package.id;
                  });

        // parse numeric and string option values
        const limitOption = options["limit"];
        const parsedLimit =
            typeof limitOption === "string" ? Number.parseInt(limitOption, 10) : DEFAULT_LIMIT;
        const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : DEFAULT_LIMIT;
        const creatorOption = options["creator"];
        const parentOption = options["parent"];
        const whereOption = options["where"];
        const sinceOption = options["since"];
        const untilOption = options["until"];

        // read the filter flags as one condition
        const conditions: JsonCondition[] = [
            ...(packages === undefined ? [] : [{ packageId: { in: packages } }]),
            ...(typeof creatorOption === "string" ? [{ createdBy: { id: creatorOption } }] : []),
            ...(typeof parentOption === "string" ? [{ parent: { id: parentOption } }] : []),
            ...(typeof whereOption === "string"
                ? [Condition.schema.parse(JSON.parse(whereOption))]
                : []),
            ...(typeof sinceOption === "string"
                ? [{ updatedAt: { gte: dateOf(sinceOption) } }]
                : []),
            ...(typeof untilOption === "string"
                ? [{ updatedAt: { lt: dateOf(untilOption) } }]
                : []),
        ];

        // build the search query from CLI arguments and flags
        const query: SearchRequest = {
            scope: location.placement.space,
            text: present(text, "the query, which defaults to empty"),
            limit,
            typos: "correct",
            ...(types === undefined ? {} : { types }),
            ...(conditions.length === 0 ? {} : { where: { AND: conditions } }),
            ...(options["archived"] === true ? { includeArchived: true } : {}),
            ...(options["deleted"] === true ? { includeDeleted: true } : {}),
            ...(options["facets"] === true ? { facets: true } : {}),
        };

        // run the search
        const result = await connection.search(query);
        const excerpts = result.hits.flatMap((hit) => hit.excerpt ?? []);
        const mentioned =
            json || !context.terminal.isTerminal
                ? new Map()
                : await References.read(context, References.spans(EXCERPT, excerpts));

        // print the result with mention labels
        const references = new References(context.terminal, mentioned);
        await context.terminal.print(
            json ? JSON.stringify(result) : render(result, context.terminal, references),
        );
    },
};

/** Render a search result as concise terminal lines. */
export function render(
    result: SearchResult,
    terminal: Pick<Terminal, "style" | "isTerminal">,
    references: References,
): string {
    // tell when typos were corrected, and when nothing matches
    const { isTerminal } = terminal;
    const margin = isTerminal ? INDENT : "";
    const lines: string[] = [];
    if (result.isCorrected) {
        const corrected = isTerminal ? `“${result.text}”` : `"${result.text}"`;
        lines.push(`${margin}${terminal.style("dim", `Showing results for ${corrected}`)}`);
    }
    if (result.hits.length === 0) {
        lines.push(isTerminal ? `${margin}No results for “${result.text}”` : "No matches.");

        return lines.join("\n");
    }

    // title each hit
    const titled = result.hits.map((hit) => {
        // read its title and its number
        const { title, name, identifier: key } = hit.row;
        const written = [title, name].find((each) => typeof each === "string");
        const short = typeof key === "string" ? key : undefined;
        const text = typeof written === "string" ? written : (short ?? hit.reference.id);

        return { hit, short, title: text };
    });
    const width = Math.max(...titled.map((each) => Cell.width(each.title)));

    // write each hit by its title for a person, by its type for a program
    for (const { hit, short, title } of titled) {
        const { type, id } = hit.reference;
        const detail = [type, ...(short === undefined ? [] : [short])].join(GAP);
        const padding = " ".repeat(width - Cell.width(title));
        lines.push(
            isTerminal
                ? `${margin}${terminal.style("bold", title)}${padding}${GAP}${terminal.style("dim", detail)}`
                : `${type}  ${title}  ${id}`,
        );
        if (hit.excerpt !== undefined) {
            const mention = (subject: Subject) => references.mention(EXCERPT, subject);
            const excerpt = Markdown.inline(hit.excerpt, mention, "text");
            lines.push(`${isTerminal ? margin : "  "}${terminal.style("dim", excerpt)}`);
        }
    }

    // append each facet's counts
    for (const [dimension, counts] of Object.entries(result.facets ?? {})) {
        const summary = Object.entries(counts)
            .map(([value, count]) => `${value} (${count})`)
            .join(" · ");
        lines.push(`${margin}${terminal.style("dim", `${dimension}: ${summary}`)}`);
    }

    return lines.join("\n");
}

/** Parse the comma-separated names of a flag, such as `--type` or `--app`. */
function parseNames(raw: string | undefined): Set<string> | undefined {
    if (raw === undefined) {
        return undefined;
    }
    const names = raw
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "");

    return names.length === 0 ? undefined : new Set(names);
}

/** Read a date as milliseconds. */
function dateOf(text: string): number {
    const time = Date.parse(text);
    if (Number.isNaN(time)) {
        throw CliError.of("USAGE_INVALID", `usage is invalid: date '${text}' is invalid`);
    }

    return time;
}
