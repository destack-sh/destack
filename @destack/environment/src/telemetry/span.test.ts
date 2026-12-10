import { ROOT_CONTEXT } from "@opentelemetry/api";
import { expect, test } from "@destack/test";
import { SpanPath } from "./span.ts";

test("count keys in the span that ran them, most counted first", () => {
    // count statements in an outer span and in the span nested in it
    const outer = SpanPath.enter(ROOT_CONTEXT, "load");
    const inner = SpanPath.enter(outer, "read");
    SpanPath.count(outer, "tables", "INSERT note");
    SpanPath.count(inner, "tables", "SELECT note");
    SpanPath.count(inner, "tables", "SELECT note");
    SpanPath.count(inner, "tables", "SELECT tag");

    // list each span's own counts, the outer span without the nested ones
    expect([SpanPath.totals(outer), SpanPath.totals(inner)]).toEqual([
        { tables: "1 INSERT note" },
        { tables: "2 SELECT note, 1 SELECT tag" },
    ]);
});
