import { t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { defineView } from "@destack/view/declare";
import { FramePart } from "./frame.tsx";

/** A view a shell opens in its tabs alone. */
const NOTES = defineView({
    name: "notes",
    title: t.context("title")`Notes`,
    categories: ["main"],
    component: async () => ({ default: () => null }),
});

/** A view a shell also opens as navigation beside its tabs. */
const TASKS = defineView({
    name: "tasks",
    title: t.context("title")`Tasks`,
    categories: ["main", "navigation"],
    component: async () => ({ default: () => null }),
});

test("show the part of a view its shell opens it as", () => {
    // read each view outside a shell, then opened as main, then as navigation
    const parts = [NOTES, TASKS].map((view) => [
        view.name,
        FramePart.of(view, null),
        FramePart.of(view, "main"),
        FramePart.of(view, "navigation"),
    ]);

    expect(parts).toEqual([
        ["notes", "whole", "whole", "navigation"],
        ["tasks", "whole", "main", "navigation"],
    ]);
});
