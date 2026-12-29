import { JsonValue, schema } from "@destack/schema";
import { PAGE_BYTES } from "@destack/sync";
import { ObjectError } from "../error/error.ts";

/** The rows a page returns unless a list asks for another number. */
export const DEFAULT_PAGE_LIMIT = 50;

/** The most rows one page returns. */
export const MAX_PAGE_LIMIT = 1000;

/** A list method's page: its rows and the cursor of the next page, null after the last. */
export interface ListPage<Item> {
    /** The page's rows. */
    readonly items: readonly Item[];
    /** The cursor continuing after the page, null after the last page. */
    readonly cursor: string | null;
}

/** The pages of list methods. */
export const ListPage = {
    /** Describe a page of some rows. */
    schema<Item extends schema.Schema>(item: Item) {
        return schema.object({
            /** The page's rows. */
            items: schema.array(item),
            /** The cursor continuing after the page, null after the last page. */
            cursor: schema.string().min(1).nullable(),
        });
    },

    /** Read every row of a list, following its cursors page by page. */
    async *all<Item, Input extends { readonly cursor?: string }>(
        list: (input: Input) => Promise<ListPage<Item>>,
        input: Input,
    ): AsyncGenerator<Item> {
        let cursor: string | null | undefined;
        do {
            // read the next page after the cursor
            const page = await list(
                cursor === undefined || cursor === null ? input : { ...input, cursor },
            );
            yield* page.items;
            cursor = page.cursor;
        } while (cursor !== null);
    },
};

/** A page position within a collection scope. */
export class Page<Position extends schema.Schema> {
    /** The most records the page returns. */
    readonly limit: number;
    /** The exclusive position after the preceding page. */
    readonly after?: schema.Infer<Position>;
    /** The collection and parent identifiers every cursor has. */
    readonly scope: readonly string[];

    /** Create the page from a request. */
    constructor(
        input: { cursor?: string; limit?: number },
        scope: readonly string[],
        position: Position,
    ) {
        // bind the scope and validate the limit
        this.scope = scope;
        this.limit = input.limit ?? DEFAULT_PAGE_LIMIT;
        if (!Number.isInteger(this.limit) || this.limit < 1 || this.limit > MAX_PAGE_LIMIT) {
            throw ObjectError.of(
                "PAGE_LIMIT_INVALID",
                `page limit is invalid: must be between 1 and ${MAX_PAGE_LIMIT}`,
            );
        }

        // read the cursor
        if (input.cursor !== undefined) {
            let cursor;
            try {
                cursor = schema
                    .object({ scope: schema.array(schema.string()), after: schema.json() })
                    .parse(JSON.parse(input.cursor));
                this.after = position.parse(cursor.after);
            } catch {
                throw ObjectError.of(
                    "CURSOR_INVALID",
                    "collection cursor is invalid: unknown to this collection",
                );
            }

            // reject a cursor of another scope
            if (JSON.stringify(cursor.scope) !== JSON.stringify(scope)) {
                throw ObjectError.of(
                    "CURSOR_INVALID",
                    "cursor is invalid: belongs to another collection",
                );
            }
        }
    }

    /** Return the records that fit the page, a larger one alone, and a cursor when more exist. */
    result<Item>(rows: readonly Item[], position: (item: Item) => schema.Infer<Position>) {
        // take records up to the limit while they fit one message
        const items: Item[] = [];
        let bytes = 0;
        for (const row of rows.slice(0, this.limit)) {
            bytes += JsonValue.bytes(row);
            if (items.length > 0 && bytes > PAGE_BYTES) {
                break;
            }
            items.push(row);
        }

        // continue after the last one when more exist
        const last = items.at(-1);
        const cursor =
            rows.length > items.length && last !== undefined
                ? JSON.stringify({ scope: this.scope, after: position(last) })
                : null;

        return { items, cursor };
    }
}
