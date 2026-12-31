import { defineScenario } from "@destack/scenario";
import { type JSX, PageWindow, PageWindowContext } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { Dialog, DialogContent, DialogTitle } from "../dialog/index.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuMedia,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import { Icon } from "../icon/index.ts";
import { Input } from "../input/index.ts";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "../popover/index.ts";

/** A popover on a phone, a sheet over the whole width at the bottom edge until an Escape. */
export const popoverSheet = defineScenario({
    of: Popover,
    interaction: viewInteraction,
    name: "sheet",
    globals: { device: "phone" },
    render: () => (
        <Popover>
            <PopoverTrigger>Share</PopoverTrigger>
            <PopoverContent width="fit">
                <PopoverTitle>Share the page</PopoverTitle>
                <Input aria-label="Person" />
            </PopoverContent>
        </Popover>
    ),
    when: [
        {
            click: { role: "button", name: "Share" },
            then: [
                { visible: { role: "dialog", name: "Share the page" }, is: true },
                { style: "width", of: { css: "[data-slot=popover-content]" }, is: "393px" },
                { style: "bottom", of: { css: "[data-slot=popover-content]" }, is: "0px" },
            ],
        },
        {
            press: "Escape",
            then: [
                { count: { css: "[data-slot=popover-content]:popover-open" }, is: 0 },
                { focused: {}, is: "Share" },
            ],
        },
    ],
});

/** A menu on a phone, a sheet at the bottom edge, its submenu a sheet over it. */
export const menuSheet = defineScenario({
    of: DropdownMenu,
    interaction: viewInteraction,
    name: "sheet",
    globals: { device: "phone" },
    render: () => (
        <DropdownMenu>
            <DropdownMenuTrigger>Task</DropdownMenuTrigger>
            <DropdownMenuContent>
                <DropdownMenuItem>
                    <DropdownMenuMedia>
                        <Icon icon="pencil" />
                    </DropdownMenuMedia>
                    Rename
                </DropdownMenuItem>
                <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                        <DropdownMenuMedia>
                            <Icon icon="circle-check" />
                        </DropdownMenuMedia>
                        Status
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                        <DropdownMenuItem>To do</DropdownMenuItem>
                        <DropdownMenuItem>Done</DropdownMenuItem>
                    </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuItem>
                    <DropdownMenuMedia>
                        <Icon icon="trash" />
                    </DropdownMenuMedia>
                    Delete
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    ),
    when: [
        {
            click: { role: "button", name: "Task" },
            then: [{ count: { css: "[role=menu][data-sheet]:popover-open" }, is: 1 }],
        },
        {
            click: { role: "menuitem", name: "Status" },
            then: [{ count: { css: "[role=menu][data-sheet]:popover-open" }, is: 2 }],
        },
        {
            click: { role: "menuitem", name: "Back" },
            then: [{ count: { css: "[role=menu][data-sheet]:popover-open" }, is: 1 }],
        },
    ],
});

/** Render a window of 300 by 500 pixels inside the page, with an open popover. */
function FramedPopover(): JSX.Element {
    const pageWindow = new PageWindow(
        () => "compact",
        () => 0,
        { anchor: "--frame", radius: "20px" },
    );

    return (
        <div style={{ width: "300px", height: "500px", "anchor-name": "--frame" }}>
            <PageWindowContext value={pageWindow}>
                <Popover defaultOpen>
                    <PopoverContent>
                        <PopoverTitle>Share the page</PopoverTitle>
                    </PopoverContent>
                </Popover>
            </PageWindowContext>
        </div>
    );
}

/** A popover of a window inside the page, a sheet at the bottom of that window. */
export const popoverSheetInFrame = defineScenario({
    of: Popover,
    interaction: viewInteraction,
    name: "sheetInFrame",
    layout: "fullscreen",
    render: () => <FramedPopover />,
    when: [
        {
            wait: 0,
            then: [
                { style: "width", of: { css: "[data-slot=popover-content]" }, is: "300px" },
                { style: "max-height", of: { css: "[data-slot=popover-content]" }, is: "400px" },
                {
                    style: "border-bottom-left-radius",
                    of: { css: "[data-slot=popover-content]" },
                    is: "20px",
                },
            ],
        },
    ],
});

/** A dialog to write in on a phone, over the whole window. */
export const dialogFull = defineScenario({
    of: Dialog,
    interaction: viewInteraction,
    name: "full",
    layout: "fullscreen",
    globals: { device: "phone" },
    render: () => (
        <Dialog defaultOpen>
            <DialogContent placement="full">
                <DialogTitle>New note</DialogTitle>
                <Input aria-label="Title" />
            </DialogContent>
        </Dialog>
    ),
    when: [
        {
            wait: 0,
            then: [
                { style: "width", of: { role: "dialog" }, is: "393px" },
                { style: "height", of: { role: "dialog" }, is: "852px" },
                { style: "border-top-left-radius", of: { role: "dialog" }, is: "0px" },
            ],
        },
        {
            click: { role: "button", name: "Close" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
});
