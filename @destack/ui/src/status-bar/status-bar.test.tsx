import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import type { JsonObject } from "@destack/schema";
import { DeclarationReference } from "@destack/package/declare";
import {
    StatusBar,
    StatusBarButton,
    StatusBarGroup,
    StatusBarItem,
    StatusBarPanelRow,
} from "./index.ts";

test("render items that tell as text, and items that act as buttons", () => {
    // show a word count, and a sort a click changes
    const clicked: string[] = [];
    const { container } = render(() => (
        <StatusBar aria-label="Status">
            <StatusBarGroup align="end">
                <StatusBarItem>12 words</StatusBarItem>
                <StatusBarButton onClick={() => void clicked.push("sort")}>
                    Priority
                </StatusBarButton>
            </StatusBarGroup>
        </StatusBar>
    ));
    const items = [...container.querySelectorAll<HTMLElement>("footer [data-slot^=status-bar-]")];
    for (const item of items) {
        item.click();
    }

    // the count stays text, and only the button's click acts
    expect({
        items: items.map((item) => [item.dataset["slot"], item.tagName, item.textContent]),
        clicked,
    }).toEqual({
        items: [
            ["status-bar-group", "DIV", "12 wordsPriority"],
            ["status-bar-item", "SPAN", "12 words"],
            ["status-bar-button", "BUTTON", "Priority"],
        ],
        clicked: ["sort"],
    });
});

test("run a panel row's action with its input values", () => {
    // show a refused change whose click dismisses it
    const ran: [string, JsonObject][] = [];
    const dismiss = DeclarationReference.ofKey(
        "package-01996ab0-0000-7000-8000-000000000009/sync.dismiss",
    );
    const { container } = render(() => (
        <StatusBarPanelRow
            row={{ text: "New task", action: dismiss, input: { id: "refusal-1" } }}
            onRun={(action, input) => void ran.push([DeclarationReference.key(action), input])}
        />
    ));
    container.querySelector("button")?.click();

    // expect the row's action to run with its input
    expect(ran).toEqual([[DeclarationReference.key(dismiss), { id: "refusal-1" }]]);
});
