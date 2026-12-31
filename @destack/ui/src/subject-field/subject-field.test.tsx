import { expect, test, vi } from "@destack/test";
import { createSignal, flush } from "@destack/view";
import {
    frameShell,
    MountRoot,
    render,
    ShellContext,
    stubPopovers,
    testMount,
} from "@destack/view/test";
import {
    type NamedSubject,
    SubjectField,
    SubjectFieldContent,
    SubjectFieldInput,
    SubjectFieldList,
    type SubjectFieldProperties,
} from "./index.ts";

/** Render an empty field, and type, press Enter and leave in it. */
async function field({ submitMode = "confirm" }: Pick<SubjectFieldProperties, "submitMode">) {
    // render it in a page without people to suggest
    stubPopovers();
    const [value, setValue] = createSignal<readonly NamedSubject[]>([]);
    const { shell } = await frameShell("/");
    const { container } = render(() => (
        <ShellContext value={shell}>
            <MountRoot mount={testMount(null)}>
                <SubjectField value={value()} onValueChange={setValue} submitMode={submitMode}>
                    <SubjectFieldList />
                    <SubjectFieldInput aria-label="To" />
                    <SubjectFieldContent />
                </SubjectField>
            </MountRoot>
        </ShellContext>
    ));
    const input = await vi.waitFor(() => {
        const found = container.querySelector("input");
        if (found === null) {
            throw new TypeError("the field shows no input");
        }

        return found;
    });

    // read the people and the text left in the input
    const read = () => ({
        people: value().map(({ subject, name }) => [subject.id, name]),
        text: input.value,
    });
    const type = (text: string) => {
        input.focus();
        input.value = text;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        flush();
    };
    const enter = () => {
        input.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        );
        flush();
    };
    const leave = () => {
        input.blur();
        flush();
    };

    return { read, type, enter, leave };
}

test("add people of a pasted list", async () => {
    // paste two people, one with a comma in the name
    const { read, type } = await field({ submitMode: "immediate" });
    type('"Vogt, Lena" <Lena@printworks.example>, ben@printworks.example');

    expect(read()).toEqual({
        people: [
            ["email:lena@printworks.example", "Vogt, Lena"],
            ["email:ben@printworks.example", ""],
        ],
        text: "",
    });
});

test("leave text with an invalid address", async () => {
    const { read, type } = await field({ submitMode: "immediate" });
    type("ben@printworks.example, Lena");

    expect(read()).toEqual({ people: [], text: "ben@printworks.example, Lena" });
});

test("add an address on leaving", async () => {
    const { read, type, leave } = await field({ submitMode: "immediate" });
    type("ben@printworks.example");
    leave();

    expect(read()).toEqual({ people: [["email:ben@printworks.example", ""]], text: "" });
});

test("add an address by Enter alone", async () => {
    // leave a typed address
    const { read, type, enter, leave } = await field({ submitMode: "confirm" });
    type("ben@printworks.example,");
    leave();
    expect(read().people).toEqual([]);

    // press Enter
    type("ben@printworks.example");
    enter();
    expect(read()).toEqual({ people: [["email:ben@printworks.example", ""]], text: "" });
});
