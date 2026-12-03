import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import { StatusBar, StatusBarButton, StatusBarGroup, StatusBarItem } from "./index.ts";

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
