import type { Message } from "@destack/locale";
import { IconName } from "@destack/icon";
import { ModuleMetadata, type PackageVersion } from "@destack/package";
import {
    type Declaration,
    type DeclarationKey,
    DeclarationReference,
} from "@destack/package/declare";
import { type JsonObject, present, schema } from "@destack/schema";
import { useLocale } from "../page/locale.ts";
import { createContext, useContext } from "../solid/context.ts";
import { type Accessor, createEffect, createSignal, onCleanup } from "../solid/reactive.ts";
import type { JSX } from "@solidjs/web";

/** How far a status's work has come: a share from 0 to 1, or indeterminate as a spinner shows. */
export const StatusProgress = schema.union([
    schema.number().min(0).max(1),
    schema.literal("indeterminate"),
]);
/** How far a status's work has come. */
export type StatusProgress = schema.Infer<typeof StatusProgress>;

/** How much a status asks for attention: default, success, warning or danger. */
export const StatusTone = schema.enum(["default", "success", "warning", "danger"]);
/** How much a status asks for attention. */
export type StatusTone = schema.Infer<typeof StatusTone>;

/** A button of a status's row: its text, and the action it runs. */
export const StatusAction = schema.object({
    /** The button's text, in the person's language. */
    title: schema.string().min(1),
    /** The action. */
    action: DeclarationReference,
    /** The input values it runs with, none for an action that asks for none. */
    input: schema.jsonObject().exactOptional(),
    /** Whether it removes something, which marks its button. */
    isDestructive: schema.boolean().exactOptional(),
});
/** A button of a status's row. */
export type StatusAction = schema.Infer<typeof StatusAction>;

/** One row of a status's panel, such as one running workflow. */
export const StatusRow = schema.object({
    /** What it shows, in the person's language. */
    text: schema.string().min(1),
    /** Its icon from the icon set, none without one. */
    icon: IconName.exactOptional(),
    /** One muted line below its text, such as how many items are done, none without one. */
    detail: schema.string().min(1).exactOptional(),
    /** A short value at its end, such as the time it ran, else its share where it has one. */
    meta: schema.string().min(1).exactOptional(),
    /** How far its work has come, none for work without progress. */
    progress: StatusProgress.exactOptional(),
    /** How much it asks for attention, the default without one. */
    tone: StatusTone.exactOptional(),
    /** The action that dismisses it, none for a row that stays. */
    dismiss: DeclarationReference.exactOptional(),
    /** The input values that action runs with, none for an action that asks for none. */
    input: schema.jsonObject().exactOptional(),
    /** What a person can do about it, each a button, none for a row that only tells. */
    actions: schema.array(StatusAction).min(1).exactOptional(),
});
/** One row of a status's panel. */
export type StatusRow = schema.Infer<typeof StatusRow>;

/** What a status shows now: its text, icon, tone and progress, and what a click does. */
export const StatusContent = schema.object({
    /** What it shows, in the person's language. */
    text: schema.string().min(1),
    /** Its icon from the icon set, none without one. */
    icon: IconName.exactOptional(),
    /** How much it asks for attention, the default without one. */
    tone: StatusTone.exactOptional(),
    /** How far its work has come, none for a status without work. */
    progress: StatusProgress.exactOptional(),
    /** The action a click runs, or the panel's open button where it has rows, none for none. */
    action: DeclarationReference.exactOptional(),
    /** The rows a click opens in a panel, none for a status without a panel. */
    rows: schema.array(StatusRow).min(1).exactOptional(),
});
/** What a status shows now. */
export type StatusContent = schema.Infer<typeof StatusContent>;

/** A status as its place shows it: its declaration, its title and its content. */
export const StatusEntry = schema.object({
    /** The status's declaration. */
    status: DeclarationReference,
    /** The status's title in the person's language, as its panel heads it. */
    title: schema.string().min(1),
    /** What the status shows now. */
    content: StatusContent,
});
/** A status as its place shows it. */
export type StatusEntry = schema.Infer<typeof StatusEntry>;

/** What a package declares of a status: its name and its title. */
export interface StatusDefinition {
    /** The name, unique among the package's declarations. */
    readonly name: string;
    /** The title, as its panel heads it. */
    readonly title: Message;
}

/** A status a package declares: one kind of state its place shows, such as its rail tile. */
export class Status implements Declaration {
    /** The declaring package. */
    readonly package: PackageVersion;
    /** The name, unique among the package's declarations. */
    readonly name: string;
    /** The title, as its panel heads it. */
    readonly title: Message;

    /** Create a status of a package. */
    constructor(owner: PackageVersion, definition: StatusDefinition) {
        // take the declaring package and the definition's fields
        this.package = owner;
        this.name = definition.name;
        this.title = definition.title;
    }

    /** Build the status's entry with its content, its title rendered in the person's language. */
    entry(content: StatusContent, render: (message: Message) => string): StatusEntry {
        return StatusEntry.parse({
            status: DeclarationReference.of(this),
            title: render(this.title),
            content,
        });
    }
}

/** Declare a status: one kind of state a package shows on its place, such as its rail tile. */
export function defineStatus(definition: StatusDefinition, module?: ModuleMetadata): Status {
    return new Status(ModuleMetadata.require(module, "defineStatus").package, definition);
}

/** Run a status's action with its input values. */
export type StatusRun = (action: DeclarationReference, input: JsonObject) => void;

/** The statuses a view shows, by declaration, in the order they first showed. */
export class StatusRegistry {
    /** Run an entry's action with its input values in the view that shows it. */
    readonly run: StatusRun;
    /** The entries, by their status's key. */
    readonly #entries = new Map<DeclarationKey, StatusEntry>();
    /** The entries as components follow them, published on each change. */
    readonly #shown: Accessor<readonly StatusEntry[]>;
    /** Publish the entries. */
    readonly #publish: () => void;

    /** Create a registry without entries, running their actions in their view. */
    constructor(run: StatusRun) {
        // run the entries' actions in their view, and publish a copy of the entries on each change
        this.run = run;
        const [shown, setShown] = createSignal<readonly StatusEntry[]>([], {
            ownedWrite: true,
            name: "statuses",
        });
        this.#shown = shown;
        this.#publish = () => void setShown([...this.#entries.values()]);
    }

    /** Follow the entries. */
    entries(): readonly StatusEntry[] {
        return this.#shown();
    }

    /** Show an entry, in the place of its status's last one. */
    show(entry: StatusEntry): void {
        this.#entries.set(DeclarationReference.key(entry.status), entry);
        this.#publish();
    }

    /** Stop showing a status. */
    hide(status: DeclarationReference): void {
        this.#entries.delete(DeclarationReference.key(status));
        this.#publish();
    }

    /** Stop showing every status. */
    clear(): void {
        this.#entries.clear();
        this.#publish();
    }
}

/** The statuses of the nearest mounted view, null outside one. */
export const StatusContext = createContext<StatusRegistry | null>(null);

/** Read the statuses of the nearest mounted view. */
export function useStatuses(): StatusRegistry {
    return present(useContext(StatusContext), "the statuses of a mounted view");
}

/** The properties of a status item: its status and what it shows now. */
export interface StatusItemProperties {
    /** The status. */
    readonly status: Status;
    /** What it shows now. */
    readonly content: StatusContent;
}

/** Show a status on the view's place while mounted, rendering nothing in place. */
export function StatusItem(properties: StatusItemProperties): JSX.Element {
    // show each change in the person's language, and hide it on cleanup
    const registry = useStatuses();
    const locale = useLocale();
    createEffect(
        () => properties.status.entry(properties.content, (message) => locale().render(message)),
        (entry) => registry.show(entry),
    );
    onCleanup(() => registry.hide(DeclarationReference.of(properties.status)));

    return null;
}
