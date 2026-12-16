import { expect, test } from "@destack/test";
import { createSignal, flush } from "@destack/view";
import { ScopeProfiler, render, stubPopovers } from "@destack/view/test";
import { commandNoteCommands } from "./command.scenario.tsx";
import {
    Command,
    CommandGroup,
    CommandGroupLabel,
    CommandInput,
    CommandItem,
    CommandList,
} from "./index.ts";
import { Popover, PopoverContent } from "../popover/index.ts";

/** Find the element of a container's first match, refusing none. */
function find<Target extends HTMLElement>(
    container: Element,
    selector: string,
    type: new () => Target,
): Target {
    const element = container.querySelector(selector);
    if (!(element instanceof type)) {
        throw new TypeError(`no ${type.name} matches '${selector}'`);
    }

    return element;
}

/** Type text into an input as a person does. */
function typeInto(input: HTMLInputElement, text: string): void {
    input.value = text;
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
}

/** List the text of the options shown, marking the highlighted one. */
function shown(container: Element): string[] {
    return [...container.querySelectorAll<HTMLElement>("[role=option]:not([hidden])")].map(
        (option) =>
            option.getAttribute("aria-selected") === "true"
                ? `[${option.textContent}]`
                : (option.textContent ?? ""),
    );
}

test("filter by search and keywords", () => {
    const { container } = render(commandNoteCommands);
    const input = find(container, "input", HTMLInputElement);
    const all = shown(container);
    typeInto(input, "TRASH");
    const matched = shown(container);
    const hidden = [...container.querySelectorAll("[role=group]")].map((group) =>
        group.hasAttribute("hidden"),
    );
    typeInto(input, "zebra");

    // the first enabled match is highlighted, and a search without matches shows only the note
    expect([
        all,
        matched,
        hidden,
        shown(container),
        container.textContent?.includes("No results"),
    ]).toEqual([
        ["[New note]", "Delete note", "Billing", "Appearance"],
        ["[Delete note]"],
        [false, true],
        ["No results"],
        true,
    ]);
});

/** Press a key in an input. */
function press(input: HTMLInputElement, key: string): void {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    flush();
}

test("follow a controlled search", () => {
    const [search, setSearch] = createSignal("cal");
    const { container } = render(() => (
        <Command filter={(value, typed) => value.toLowerCase().startsWith(typed.toLowerCase())}>
            <CommandInput value={search()} onValueChange={setSearch} />
            <CommandList>
                <CommandItem>Calendar</CommandItem>
                <CommandItem>Local time</CommandItem>
                <CommandItem forceMount>Help</CommandItem>
            </CommandList>
        </Command>
    ));
    const input = find(container, "input", HTMLInputElement);
    const owned = [input.value, shown(container)];
    typeInto(input, "loc");

    expect([owned, search(), shown(container)]).toEqual([
        ["cal", ["[Calendar]", "Help"]],
        "loc",
        ["[Local time]", "Help"],
    ]);
});

test("navigate the highlight", () => {
    const { container } = render(() => (
        <Command defaultValue="Two" loop>
            <CommandInput />
            <CommandList>
                <CommandGroup>
                    <CommandGroupLabel>Numbers</CommandGroupLabel>
                    <CommandItem>One</CommandItem>
                    <CommandItem>Two</CommandItem>
                    <CommandItem>Three</CommandItem>
                </CommandGroup>
            </CommandList>
        </Command>
    ));
    const input = find(container, "input", HTMLInputElement);
    const highlighted = () => container.querySelector("[aria-selected=true]")?.textContent ?? "";
    const first = highlighted();
    press(input, "End");
    const last = highlighted();
    press(input, "ArrowDown");
    const wrapped = highlighted();
    press(input, "Home");
    const group = container.querySelector("[role=group]");
    const heading = container.querySelector("[data-slot=command-group-label]");

    expect([first, last, wrapped, highlighted(), group?.getAttribute("aria-labelledby")]).toEqual([
        "Two",
        "Three",
        "One",
        "One",
        heading?.id,
    ]);
});

test("reset on reopen", () => {
    stubPopovers();
    const [isOpen, setOpen] = createSignal(true);
    const { container } = render(() => (
        <Popover open={isOpen()}>
            <PopoverContent>
                <Command>
                    <CommandInput />
                    <CommandList>
                        <CommandItem value="one">One</CommandItem>
                        <CommandItem value="two">Two</CommandItem>
                    </CommandList>
                </Command>
            </PopoverContent>
        </Popover>
    ));
    flush();
    typeInto(find(container, "input", HTMLInputElement), "tw");
    const before = shown(container);
    setOpen(false);
    flush();
    setOpen(true);
    flush();

    expect([before, shown(container), find(container, "input", HTMLInputElement).value]).toEqual([
        ["[Two]"],
        ["[One]", "Two"],
        "",
    ]);
});

test("mount many items with a few runs of each scope", () => {
    // record each scope's runs while a command list mounts a palette's worth of items
    using profiler = new ScopeProfiler();
    const titles = Array.from({ length: 450 }, (_, index) => `Command ${String(index)}`);
    render(() => (
        <Command aria-label="Commands">
            <CommandInput aria-label="Search" />
            <CommandList>
                <CommandGroup>
                    <CommandGroupLabel>Commands</CommandGroupLabel>
                    {titles.map((title) => (
                        <CommandItem value={title}>{title}</CommandItem>
                    ))}
                </CommandGroup>
            </CommandList>
        </Command>
    ));
    flush();

    // every scope runs a few times, not once per item
    expect(profiler.hot(3)).toEqual([]);
});
