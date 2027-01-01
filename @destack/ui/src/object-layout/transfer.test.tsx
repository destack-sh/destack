import { none, principal } from "@destack/access";
import { present } from "@destack/schema";
import { expect, test, vi } from "@destack/test";
import { ActionRegistry } from "@destack/view";
import { attachTo } from "@destack/view/frame";
import { render } from "@destack/view/test";
import { defineObject, field, file } from "@destack/object";
import { argument, plural, t } from "@destack/locale";
import { useObjectLayoutTransfer } from "./transfer.ts";

/** A report with files. */
const report = defineObject({
    name: "report",
    plural: "reports",
    title: t`${plural(argument("count"), { one: "report", other: "reports" })}`,
    scope: [principal.space],
    fields: { title: field.string().labeled(t`title`) },
    attachments: [file.attach({ by: "write" })],
    access: { permissions: { read: none(), write: none() } },
});

/** The report shown. */
const ROW = {
    id: "report-01996ab0-0000-7000-8000-000000000001",
    scope: "space-01996ab0-0000-7000-8000-000000000001",
    title: "Budget",
};

/** Show the report in a row. */
function Reports() {
    useObjectLayoutTransfer({
        object: report,
        rows: () => new Map([[ROW.id, ROW]]),
        selected: () => [],
        reference: (id) => report.reference(ROW.scope, id),
    });

    return <p data-item={ROW.id}>{ROW.title}</p>;
}

test("attach files beside a refused one", async () => {
    // refuse the second file
    const actions = new ActionRegistry();
    const names: string[] = [];
    actions.handle(attachTo, {
        run: ({ values }) => {
            if (values.transfer.name === "b.txt") {
                throw new TypeError("'b.txt' is refused");
            }
            names.push(values.transfer.name ?? "none");
        },
    });
    const failures: unknown[] = [];
    vi.spyOn(globalThis, "reportError").mockImplementation((error) => void failures.push(error));
    const { container } = render(() => <Reports />, { actions });

    // drop three files on the row
    const files = ["a.txt", "b.txt", "c.txt"].map(
        (name) => new File(["Candles"], name, { type: "text/plain" }),
    );
    const event = new Event("drop", { bubbles: true, cancelable: true });
    const dataTransfer = { files, types: ["Files"], getData: () => "" };
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    present(container.querySelector("[data-item]"), "the row").dispatchEvent(event);
    await expect.poll(() => [names.length, failures.length]).toEqual([2, 1]);

    expect({
        names: names.toSorted((one, other) => one.localeCompare(other)),
        failures: failures.map(String),
    }).toEqual({
        names: ["a.txt", "c.txt"],
        failures: ["TypeError: 'b.txt' is refused"],
    });
});
