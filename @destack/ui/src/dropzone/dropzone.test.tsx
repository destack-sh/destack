import de from "../../locale/de.json" with { type: "json" };
import { CatalogSource, Localization } from "@destack/locale";
import { present } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { ActionRegistry, createSignal, flush, LocaleContext } from "@destack/view";
import { render } from "@destack/view/test";
import { Field, FieldLabel } from "../field/index.ts";
import {
    Dropzone,
    DropzoneHint,
    DropzoneOpen,
    DropzoneRefusal,
    DropzoneTitle,
    DropzoneTrigger,
} from "./index.ts";

/** The marks a locale isolates a value's direction with. */
const ISOLATES = /[\u2066-\u2069]/gu;

/** Make a file of a name, a type and a size. */
function file(name: string, type: string, size = 1): File {
    return new File([new Uint8Array(size)], name, { type });
}

/** Hand a file to an element as a drop or a paste. */
function hand(target: EventTarget, type: string, key: string, name: string): void {
    const event = new Event(type, { bubbles: true, cancelable: true });
    const value = { files: [file(name, "text/plain")], types: ["Files"] };
    Object.defineProperty(event, key, { value });
    target.dispatchEvent(event);
    flush();
}

/** Render a zone, and read what it takes and shows. */
function open(properties: Omit<Parameters<typeof Dropzone>[0], "onFiles">) {
    const taken: string[][] = [];
    const { container } = render(() => (
        <Dropzone
            {...properties}
            onFiles={(files) => void taken.push(files.map(({ name }) => name))}
        />
    ));
    flush();
    const zone = present(container.querySelector("[data-slot=dropzone]"), "the zone");
    const give = (type: "drop" | "paste" | "choose", files: readonly File[]) => {
        // hand over files as the browser does
        const input = present(zone.querySelector("input"), "the picker's input");
        const target = type === "choose" ? input : zone;
        const event = new Event(type === "choose" ? "change" : type, {
            bubbles: true,
            cancelable: true,
        });
        Object.defineProperty(
            type === "choose" ? input : event,
            type === "paste" ? "clipboardData" : type === "drop" ? "dataTransfer" : "files",
            {
                configurable: true,
                value: type === "choose" ? files : { files, types: ["Files"] },
            },
        );
        target.dispatchEvent(event);
        flush();

        return zone
            .querySelector("[data-slot=dropzone-refusal]")
            ?.textContent.replace(ISOLATES, "");
    };

    return { taken, zone, give };
}

test("take dropped pasted and chosen files", () => {
    const { taken, give } = open({
        multiple: true,
        limits: { accept: ["image/*", "application/pdf"], size: 1000 },
    });
    const refusals = [
        give("drop", [file("a.png", "image/png"), file("b.zip", "application/zip")]),
        give("paste", [file("c.pdf", "application/pdf")]),
        give("choose", [file("d.png", "image/png", 1001)]),
        give("drop", []),
    ];

    expect({ taken, refusals }).toEqual({
        taken: [["a.png"], ["c.pdf"]],
        refusals: [
            "b.zip is the wrong kind of file.",
            "",
            "d.png is too large. Choose a file under 1 kB.",
            "d.png is too large. Choose a file under 1 kB.",
        ],
    });
});

test("limit files by mode", () => {
    const one = open({});
    const two = one.give("drop", [file("a.txt", "text/plain"), file("b.txt", "text/plain")]);
    one.give("drop", [file("c.txt", "text/plain")]);
    const none = open({ disabled: true });
    none.give("drop", [file("a.txt", "text/plain")]);

    expect({
        two,
        taken: [one.taken, none.taken],
        isDisabled: none.zone.querySelector("button")?.disabled,
    }).toEqual({ two: "Choose one file", taken: [[["c.txt"]], []], isDisabled: true });
});

test("describe limits", () => {
    const asked = [
        { limits: { accept: ["image/*"], size: 20_000_000 } },
        { limits: { accept: ["application/pdf", "image/*", "image/svg+xml"] } },
        { limits: { size: 5000 }, multiple: true },
        {},
    ].map((properties) => {
        const { zone } = open(properties);

        return [
            zone.querySelector("button")?.getAttribute("aria-label")?.replace(ISOLATES, ""),
            zone.querySelector("input")?.accept,
        ];
    });

    expect(asked).toEqual([
        ["Drop a file here, or choose. Images, up to 20 MB", "image/*"],
        [
            "Drop a file here, or choose. PDF, images, or SVG",
            "application/pdf,image/*,image/svg+xml",
        ],
        ["Drop files here, or choose. Up to 5 kB", ""],
        ["Drop a file here, or choose", ""],
    ]);
});

test("take caller parts", () => {
    // build a zone of its parts, as a form's section
    const refused: string[][] = [];
    const { zone, give } = open({
        limits: { accept: ["image/*"] },
        onRefuse: (refusals) =>
            void refused.push(refusals.map(({ file: { name }, reason }) => `${name} ${reason}`)),
        render: (attributes) => <section {...attributes} />,
        get children() {
            return (
                <>
                    <DropzoneOpen aria-label="Add photos" />
                    <DropzoneTitle>Photos</DropzoneTitle>
                    <DropzoneHint>JPEG or PNG</DropzoneHint>
                    <DropzoneRefusal>
                        {(refusals) => <b>{refusals.map(({ file: { name } }) => name).join()}</b>}
                    </DropzoneRefusal>
                    <DropzoneTrigger>Browse</DropzoneTrigger>
                </>
            );
        },
    });
    give("drop", [file("a.txt", "text/plain")]);

    expect({
        element: zone.localName,
        text: zone.textContent,
        labels: [...zone.querySelectorAll("[aria-label]")].map((each) =>
            each.getAttribute("aria-label"),
        ),
        refused,
    }).toEqual({
        element: "section",
        text: "PhotosJPEG or PNGa.txtBrowse",
        labels: ["Add photos"],
        refused: [["a.txt type"]],
    });
});

test("localize requests and refusals", () => {
    const german = Localization.of("de", [CatalogSource.compile(CatalogSource.parse(de))], {
        timeZone: "UTC",
    });
    const { container } = render(() => (
        <LocaleContext value={() => german}>
            <Dropzone
                limits={{ accept: ["application/pdf", "image/*"], size: 5_000_000 }}
                onFiles={() => {}}
            />
        </LocaleContext>
    ));
    flush();
    const zone = present(container.querySelector("[data-slot=dropzone]"), "the zone");
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
        value: { files: [file("a.txt", "text/plain")], types: ["Files"] },
    });
    zone.dispatchEvent(event);
    flush();

    expect(
        ["title", "hint", "refusal"].map((part) =>
            zone.querySelector(`[data-slot=dropzone-${part}]`)?.textContent.replace(ISOLATES, ""),
        ),
    ).toEqual([
        "Datei hierher ziehen oder auswählen",
        "PDF oder Bilder, bis zu 5 MB",
        "a.txt hat den falschen Dateityp.",
    ]);
});

test("limit count size and type", () => {
    const held = [file("a.txt", "text/plain")];
    const { taken, give } = open({
        multiple: true,
        files: held,
        limits: { count: 3, minimum: 2 },
        validate: ({ name }) => (name.startsWith("~") ? "No drafts" : undefined),
    });
    const refusals = [
        give("drop", [file("b.txt", "text/plain", 1)]),
        give("drop", [file("~c.txt", "text/plain", 2)]),
        give(
            "drop",
            ["d", "e", "f", "g"].map((name) => file(`${name}.txt`, "text/plain", 2)),
        ),
    ];

    expect({ taken, refusals }).toEqual({
        taken: [["d.txt", "e.txt"]],
        refusals: [
            "b.txt is too small. Choose a file over 2 bytes.",
            "No drafts",
            "Choose up to 3 files",
        ],
    });
});

test("show fit while dragging", () => {
    const { zone } = open({ multiple: true, limits: { accept: ["image/*"], count: 2 } });
    const drags = [
        ["image/png"],
        ["text/plain"],
        [""],
        ["image/png", "image/png", "image/png"],
    ].map((types) => {
        const items = types.map((type) => ({ kind: "file", type }));
        const fire = (type: string) => {
            const event = new Event(type, { bubbles: true });
            Object.defineProperty(event, "dataTransfer", { value: { items, types: ["Files"] } });
            zone.dispatchEvent(event);
            flush();
        };
        fire("dragenter");
        const drag = zone.getAttribute("data-drag");
        fire("dragleave");

        return [drag, zone.getAttribute("data-drag")];
    });

    expect(drags).toEqual([
        ["accept", null],
        ["reject", null],
        ["accept", null],
        ["reject", null],
    ]);
});

test("take page-wide drops", () => {
    const page: string[] = [];
    const inner: string[] = [];
    const { container } = render(() => (
        <Dropzone
            target="page"
            variant="plain"
            onFiles={(files) => void page.push(...files.map(({ name }) => name))}
        >
            <Dropzone onFiles={(files) => void inner.push(...files.map(({ name }) => name))} />
        </Dropzone>
    ));
    flush();
    const zone = present(container.querySelector("[data-slot=dropzone-open]"), "the inner zone");
    hand(document.body, "drop", "dataTransfer", "a.txt");
    hand(document.body, "paste", "clipboardData", "b.txt");
    hand(zone, "drop", "dataTransfer", "c.txt");
    hand(zone, "paste", "clipboardData", "d.txt");

    expect({ page, inner }).toEqual({ page: ["a.txt", "b.txt"], inner: ["c.txt", "d.txt"] });
});

test("take drops and pastes of the zone's own view", () => {
    // adopt two views beside each other, the first with a page-wide zone
    const taken: string[] = [];
    const actions = new ActionRegistry();
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    const own = document.createElement("div");
    const other = document.createElement("div");
    actions.adopt(own, {}, closing.signal);
    actions.adopt(other, {}, closing.signal);
    const take = (files: readonly File[]) => void taken.push(...files.map(({ name }) => name));
    render(() => <Dropzone target="page" variant="plain" onFiles={take} />, {
        actions,
        container: own,
    });
    render(() => <p>Tasks</p>, { actions, container: other });
    flush();

    // hand files to both views, then paste with nothing focused
    for (const [name, element] of Object.entries({ own, other })) {
        hand(element, "drop", "dataTransfer", `${name}-drop.txt`);
        hand(element, "paste", "clipboardData", `${name}-paste.txt`);
    }
    hand(document.body, "paste", "clipboardData", "unfocused.txt");

    expect(taken).toEqual(["own-drop.txt", "own-paste.txt", "unfocused.txt"]);
});

test("track and reset files", () => {
    const [files, setFiles] = createSignal<readonly File[]>([]);
    let resets = 0;
    const { File: PageFile } = present(document.defaultView, "the page");
    const added = ["a.txt", "b.txt"].map((name) => new PageFile([name], name));
    const { container } = render(() => (
        <form>
            <Dropzone
                multiple
                name="photos"
                required
                files={files()}
                onFiles={() => {}}
                onReset={() => void resets++}
            />
        </form>
    ));
    flush();
    const input = present(container.querySelector("input"), "the picker's input");
    const told = [added, [], []].map((next) => {
        setFiles(next);
        flush();

        return container.querySelector("[role=status]")?.textContent.replace(ISOLATES, "");
    });
    container.querySelector("form")?.reset();

    expect({ told, resets, input: [input.name, input.required, input.tabIndex] }).toEqual({
        told: ["Added a.txt and b.txt", "Removed a.txt and b.txt", ""],
        resets: 1,
        input: ["photos", true, -1],
    });
});

test("refuse folders", () => {
    const { taken, zone } = open({ multiple: true });
    const files = [file("trip", ""), file("a.txt", "text/plain")];
    const items = files.map(({ name }) => ({
        kind: "file",
        type: "",
        webkitGetAsEntry: () => ({ isDirectory: name === "trip", isFile: name !== "trip" }),
    }));
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { files, items, types: ["Files"] } });
    zone.dispatchEvent(event);
    flush();

    expect({
        taken,
        refusal: zone
            .querySelector("[data-slot=dropzone-refusal]")
            ?.textContent.replace(ISOLATES, ""),
    }).toEqual({ taken: [["a.txt"]], refusal: "trip is a folder. Choose a file." });
});

test("ignore a disabled field", () => {
    const files = [file("a.txt", "text/plain")];
    const { container } = render(() => (
        <Field disabled>
            <FieldLabel>Photos</FieldLabel>
            <Dropzone files={files} onFiles={() => {}} />
        </Field>
    ));
    flush();

    expect({
        isDisabled: [
            container.querySelector("button")?.disabled,
            container.querySelector("input")?.disabled,
        ],
        told: container.querySelector("[role=status]")?.textContent,
    }).toEqual({ isDisabled: [true, true], told: "" });
});
