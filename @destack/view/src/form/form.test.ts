import { Locale, Localization } from "@destack/locale";
import { ObjectError } from "@destack/object";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { createSignal, flush } from "../solid/reactive.ts";
import { wait } from "../test/index.ts";
import { FormControl, FormDraft, type FormOptions } from "./form.ts";

/** The first strong isolate MessageFormat 2 places around a placeholder's value. */
const OPEN = String.fromCodePoint(0x2068);

/** The pop directional isolate closing a placeholder's value. */
const CLOSE = String.fromCodePoint(0x2069);

/** The language problems are written in. */
const ENGLISH = Localization.of(Locale.parse("en"), [], { timeZone: "UTC" });

/** A shopping list. */
const Shopping = schema.object({
    title: schema.string().min(1).max(20),
    count: schema.int().min(1),
    items: schema.array(schema.object({ name: schema.string().min(1) })),
});

/** A shopping list's values. */
type Shopping = schema.Infer<typeof Shopping>;

/** Edit a shopping list, settling each submission as the test says. */
function open(options: Partial<FormOptions<Shopping>> = {}) {
    const [start, setStart] = createSignal<Shopping>({
        title: "Groceries",
        count: 2,
        items: [{ name: "Milk" }, { name: "Bread" }],
    });
    const submitted: [Shopping, Partial<Shopping>][] = [];
    const answers: PromiseWithResolvers<void>[] = [];
    const form = new FormControl<Shopping>(
        {
            values: start,
            schema: Shopping,
            submit: (values, edits) => {
                submitted.push([values, edits]);
                const answer = Promise.withResolvers<void>();
                answers.push(answer);

                return answer.promise;
            },
            draft: FormDraft.memory<Shopping>(
                schema.object({
                    title: schema.string().exactOptional(),
                    count: schema.int().exactOptional(),
                    items: schema.array(schema.object({ name: schema.string() })).exactOptional(),
                }),
            ),
            ...options,
        },
        () => ENGLISH,
    );
    const change = (values: Partial<Shopping>) => {
        setStart((current) => ({ ...current, ...values }));
        flush();
    };
    const settle = async (run: (answer: PromiseWithResolvers<void>) => void) => {
        const answer = answers.at(-1);
        if (answer !== undefined) {
            run(answer);
        }
        await wait(0);
        flush();
    };

    return { form, submitted, change, settle, title: form.field("title") };
}

test("submit kept edits", async () => {
    const { form, title, submitted, change, settle } = open();
    title.set("Market");
    flush();
    const kept = [submitted.length, form.isEdited(), title.isEdited(), title.value()];
    form.submit();
    flush();
    const pending = form.status();
    change({ title: "Market" });
    await settle((answer) => answer.resolve());

    expect([kept, submitted, pending, form.status(), form.isEdited(), title.value()]).toEqual([
        [0, true, true, "Market"],
        [
            [
                { title: "Market", count: 2, items: [{ name: "Milk" }, { name: "Bread" }] },
                { title: "Market" },
            ],
        ],
        "pending",
        "saved",
        false,
        "Market",
    ]);
});

test("keep edits while saving", async () => {
    const { form, title, settle } = open();
    title.set("Market");
    form.submit();
    title.set("Market on Friday");
    form.field("count").set(3);
    await settle((answer) => answer.resolve());

    expect([form.isEdited(), title.value(), form.field("count").value()]).toEqual([
        true,
        "Market on Friday",
        3,
    ]);
});

test("hold submits while work runs", async () => {
    const { form, title, submitted } = open();
    title.set("Market");
    const upload = Promise.withResolvers<void>();
    const failed = Promise.withResolvers<void>();
    form.wait(upload.promise);
    form.wait(failed.promise);
    flush();
    const held = [form.isWaiting(), form.submit(), submitted.length];

    // release the form once work fails as once it finishes
    upload.resolve();
    failed.reject(new Error("offline"));
    await wait(0);
    flush();
    const released = [form.isWaiting(), form.submit(), submitted.length];

    expect([held, released]).toEqual([
        [true, false, 0],
        [false, true, 1],
    ]);
});

test("show refusals once settled", () => {
    const { form, title } = open();
    const problems: (string | undefined)[] = [];
    const read = () => {
        flush();
        problems.push(title.problem());
    };
    title.set("");
    read();
    title.settle();
    read();
    title.set("Market");
    read();
    title.set("a market with a very long name");
    read();
    form.reset();
    read();

    expect(problems).toEqual([
        undefined,
        "Enter a value",
        undefined,
        `Enter at most ${OPEN}20${CLOSE} characters`,
        undefined,
    ]);
});

test("submit on change or settle", () => {
    const changing = open({ mode: "change" });
    changing.title.set("A");
    changing.title.set("AB");
    const settling = open({ mode: "settle" });
    settling.title.set("A");
    settling.title.set("AB");
    settling.title.settle();
    settling.form.field("count").settle();
    const edits = (each: typeof changing) => each.submitted.map(([, edit]) => edit);

    expect([edits(changing), edits(settling)]).toEqual([
        [{ title: "A" }, { title: "AB" }],
        [{ title: "AB" }, { title: "AB" }],
    ]);
});

test("show refusals after submit", () => {
    const { form, submitted } = open();
    form.field("title").set("");
    form.field("items").item(1).set({ name: "" });
    const isSent = form.submit();
    flush();

    expect([isSent, submitted, [...form.problems()], form.field("items").problem()]).toEqual([
        false,
        [],
        [
            ["/title", "Enter a value"],
            ["/items/1/name", "Enter a value"],
        ],
        "Enter a value",
    ]);
});

test("report failed submissions", async () => {
    const { form, title, settle } = open();
    title.set("Market");
    form.submit();
    const refusal = ObjectError.of("INPUT_INVALID", "input 'title' is invalid: must be free", {
        data: { issues: [{ message: "taken", path: ["title"] }] },
    });
    await settle((answer) => answer.reject(refusal));
    const failed = [form.status(), form.error() === refusal, title.problem(), form.isEdited()];
    title.set("Fair");
    flush();
    const edited = title.problem();
    form.refuse({ title: "That title is taken." });
    flush();
    const refused = title.problem();

    // refuse in the owner's words first
    title.set("Bazaar");
    form.submit();
    form.refuse({ title: "Choose a free title." });
    await settle((answer) => answer.reject(refusal));

    expect([failed, edited, refused, title.problem()]).toEqual([
        ["failed", true, "Enter a valid value", true],
        undefined,
        "That title is taken.",
        "Choose a free title.",
    ]);
});

test("resolve concurrent edits", async () => {
    const { form, title, change, settle } = open();
    const read = () => [title.value(), title.conflict()];
    change({ title: "Fair" });
    const unedited = read();
    title.set("Market");
    change({ title: "Bazaar" });
    const conflicted = read();
    title.keep();
    flush();
    const kept = read();
    change({ title: "Stall" });
    title.take();
    flush();
    const taken = [...read(), form.isEdited()];
    title.set("Market");
    form.submit();
    change({ title: "Market" });
    title.set("Market hall");
    flush();
    const own = read();
    await settle((answer) => answer.resolve());

    expect({ unedited, conflicted, kept, taken, own }).toEqual({
        unedited: ["Fair", undefined],
        conflicted: ["Market", { value: "Bazaar" }],
        kept: ["Market", undefined],
        taken: ["Stall", undefined, false],
        own: ["Market hall", undefined],
    });
});

test("edit list items", () => {
    const { form } = open();
    const items = form.field("items");
    items.insert({ name: "Eggs" });
    items.move(2, 0);
    items.remove(1);
    items.item(1).set({ name: "Rye" });
    flush();

    expect([items.value(), items.item(0).field("name").value()]).toEqual([
        [{ name: "Eggs" }, { name: "Rye" }],
        "Eggs",
    ]);
});

test("submit cleared optionals as absent", () => {
    const submitted: unknown[] = [];
    const form = new FormControl<{ readonly title: string; readonly count?: number | undefined }>(
        {
            values: () => ({ title: "Milk", count: 2 }),
            schema: schema.object({
                title: schema.string(),
                count: schema.int().exactOptional(),
            }),
            draft: FormDraft.memory<{
                readonly title: string;
                readonly count?: number | undefined;
            }>(
                schema.object({
                    title: schema.string().exactOptional(),
                    count: schema.int().exactOptional(),
                }),
            ),
            submit: (values) => {
                submitted.push(values);

                return undefined;
            },
        },
        () => ENGLISH,
    );
    form.field("count").set(undefined);
    form.submit();
    form.field("title").set("Bread");
    form.field("title").set("Milk");
    flush();

    expect([submitted, form.status(), form.isEdited()]).toEqual([
        [{ title: "Milk" }],
        "saved",
        false,
    ]);
});

test("keep a cleared field through a JSON draft", () => {
    // keep the draft as JSON, as a synced draft writes it
    type Order = { readonly title: string; readonly count?: number | undefined };
    let kept: unknown;
    const draft: FormDraft<Order> = {
        schema: schema.object({
            title: schema.string().exactOptional(),
            count: schema.int().exactOptional(),
        }),
        kept: () => kept,
        keep: (next) => {
            kept = JSON.parse(JSON.stringify(next ?? null));
        },
    };
    const edit = () =>
        new FormControl<Order>(
            { values: () => ({ title: "Milk", count: 2 }), submit: () => undefined, draft },
            () => ENGLISH,
        );

    // clear the count, then read the draft back in another form
    edit().field("count").set(undefined);
    const restored = edit();
    restored.restore();
    flush();

    expect([restored.isEdited(), restored.field("count").value()]).toEqual([true, undefined]);
});

test("refuse unions by closest member", () => {
    const form = new FormControl<{ readonly shape: unknown }>(
        {
            values: () => ({ shape: undefined }),
            schema: schema.object({
                shape: schema.union([
                    schema.object({ kind: schema.literal("circle"), radius: schema.number() }),
                    schema.object({ kind: schema.literal("square"), side: schema.number() }),
                ]),
            }),
            draft: FormDraft.memory<{ readonly shape: unknown }>(
                schema.object({ shape: schema.unknown() }),
            ),
            submit: () => undefined,
        },
        () => ENGLISH,
    );
    form.field("shape").set({ kind: "square", side: "two" });
    form.submit();
    flush();

    expect([...form.problems()]).toEqual([["/shape/side", "Enter a number"]]);
});

test("keep drafts across pages", async () => {
    // keep the edits as a draft's owner does
    let kept: unknown;
    const draft = {
        schema: schema.object({ title: schema.string().exactOptional() }),
        kept: () => kept,
        keep: (next: unknown) => void (kept = next),
    };
    const first = open({ draft });
    first.title.set("Market");
    const edited = kept;
    const second = open({ draft });
    second.form.restore();
    flush();
    const restored = [second.title.value(), second.form.isEdited()];
    second.form.submit();
    await second.settle((answer) => answer.resolve());
    const saved = kept;
    kept = { edits: { title: 4 }, base: {} };
    const third = open({ draft });
    third.form.restore();

    expect([edited, restored, saved, third.title.value()]).toEqual([
        {
            edits: { title: "Market" },
            base: { title: "Groceries" },
            absent: { edits: [], base: [] },
        },
        ["Market", true],
        undefined,
        "Groceries",
    ]);
});

test("explain by the schema", () => {
    const form = new FormControl<{ readonly title: string; readonly count: number }>(
        {
            values: () => ({ title: "", count: 0 }),
            schema: schema.object({
                title: schema.string().min(1, "Give the trip a title"),
                count: schema.int().min(1),
            }),
            draft: FormDraft.memory<{ readonly title: string; readonly count: number }>(
                schema.object({
                    title: schema.string().exactOptional(),
                    count: schema.int().exactOptional(),
                }),
            ),
            submit: () => undefined,
        },
        () => ENGLISH,
    );
    form.submit();
    flush();

    expect([...form.problems().values()]).toEqual([
        "Give the trip a title",
        `Enter ${OPEN}1${CLOSE} or more`,
    ]);
});

test("skip earlier submissions in conflicts", () => {
    const { form, title, change } = open({ mode: "change" });
    title.set("A");
    title.set("AB");
    change({ title: "A" });
    title.set("ABC");
    flush();

    expect([title.value(), title.conflict(), form.status()]).toEqual(["ABC", undefined, "pending"]);
});

test("show changes under a draft", () => {
    let kept: unknown;
    const draft = {
        schema: schema.object({ title: schema.string().exactOptional() }),
        kept: () => kept,
        keep: (next: unknown) => void (kept = next),
    };
    open({ draft }).title.set("Market");
    const { form, title, change } = open({ draft });
    change({ title: "Fair" });
    form.restore();
    flush();

    expect([title.value(), title.conflict()]).toEqual(["Market", { value: "Fair" }]);
});

test("fail a submission that throws", () => {
    const failure = new Error("offline");
    const { form, title } = open({
        submit: () => {
            throw failure;
        },
    });
    title.set("Market");
    form.submit();
    flush();

    expect([form.status(), form.error() === failure, title.value()]).toEqual([
        "failed",
        true,
        "Market",
    ]);
});
