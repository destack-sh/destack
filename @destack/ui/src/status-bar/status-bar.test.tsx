import { expect, test } from "@destack/test";
import { render, stubPopovers, wait } from "@destack/view/test";
import { TooltipProvider } from "../tooltip/index.ts";
import type { JsonObject } from "@destack/schema";
import { DeclarationReference } from "@destack/package/declare";
import {
    StatusBar,
    StatusBarButton,
    StatusBarEntry,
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

test("hint an icon status", async () => {
    stubPopovers();
    const status = DeclarationReference.ofKey(
        "package-01996ab0-0000-7000-8000-000000000009/sync.status",
    );
    const { container } = render(() => (
        <TooltipProvider delay={0}>
            <StatusBar aria-label="Status">
                <StatusBarEntry
                    entry={{
                        status,
                        title: "Sync",
                        priority: 1,
                        content: { text: "Synced", display: "icon" },
                    }}
                    onRun={() => undefined}
                />
                <StatusBarEntry
                    entry={{ status, title: "Sync", priority: 1, content: { text: "2 failed" } }}
                    onRun={() => undefined}
                />
            </StatusBar>
        </TooltipProvider>
    ));

    // hover each status, reading the tooltip it points at
    const hints: (string | undefined)[] = [];
    for (const item of container.querySelectorAll("footer > div > *")) {
        item.dispatchEvent(new Event("pointerenter"));
        await wait(1);
        const described = item.getAttribute("aria-describedby");
        hints.push(
            described === null ? undefined : document.getElementById(described)?.textContent,
        );
        item.dispatchEvent(new Event("pointerleave"));
        await wait(1);
    }

    expect(hints).toEqual(["Synced", undefined]);
});
