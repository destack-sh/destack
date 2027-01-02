import type { CollectionRecord, SourceType } from "@destack/bridge/declare";
import { source } from "@destack/bridge/object";
import { principal } from "@destack/access";
import { argument, t } from "@destack/locale";
import type { CallInput, MethodMessage, ObjectType } from "@destack/object";
import type { DeclarationReference } from "@destack/package/declare";
import { type JsonObject, JsonValue, schema } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, space } from "@destack/theme/tokens.stylex";
import { ObjectReference } from "@destack/sync";
import {
    createContext,
    createMemo,
    createSignal,
    type JSX,
    onCleanup,
    onSettled,
    Show,
    untrack,
    useActions,
    useClient,
    useContext,
    useEnvironment,
    useLocale,
    useLookup,
} from "@destack/view";
import { AsyncBoundary } from "../boundary/index.ts";
import { Button } from "../button/index.ts";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../dialog/index.ts";
import { ConnectionReturn } from "./request.ts";

/** The styles of the dialog. */
const styles = style.create({
    // scroll the accounts inside the dialog's height, leaving room for focus rings
    body: {
        display: "flex",
        flexDirection: "column",
        gap: space[4],
        minHeight: 0,
        overflowY: "auto",
        marginInline: `calc(-1 * ${space[1]})`,
        paddingInline: space[1],
        marginBlock: `calc(-1 * ${space[1]})`,
        paddingBlock: space[1],
    },
    note: { margin: 0, color: color.mutedForeground },
});

/** What a person can follow at an account. */
export interface ConnectionChoice {
    /** The collection of its records. */
    readonly collection: DeclarationReference;
    /** The loan of the account, absent for a public address. */
    readonly loan?: ObjectReference;
    /** The address of its records. */
    readonly address: string;
    /** The values that the object starts with. */
    readonly values: CollectionRecord["values"];
}

/** The choices of an open dialog. */
interface ConnectionDialogState {
    /** The app's source declaration. */
    readonly definition: SourceType;
    /** Report whether a choice is ticked. */
    readonly isChosen: (choice: ConnectionChoice) => boolean;
    /** Tick a choice, or take the tick away. */
    readonly choose: (choice: ConnectionChoice, isChosen: boolean) => void;
    /** Read the values that an object of a record starts with. */
    readonly valuesOf: (record: Pick<CollectionRecord, "key" | "values">) => JsonObject;
    /** Follow a choice at once, and close the dialog. */
    readonly add: (choice: ConnectionChoice) => Promise<void>;
    /** Whether the person comes from a sign-in that left the page. */
    readonly isBack: boolean;
    /** Report whether the dialog adds something. */
    readonly isAdding: () => boolean;
    /** Report an error that the person cannot solve. */
    readonly report: (error: unknown) => void;
}

/** The nearest open dialog, null outside one. */
const ConnectionDialogContext = createContext<ConnectionDialogState | null>(null);

/** Read the nearest dialog, failing outside one. */
export function useConnectionDialog(): ConnectionDialogState {
    const dialog = useContext(ConnectionDialogContext);
    if (dialog === null) {
        throw new TypeError("source parts need a source dialog around them");
    }

    return dialog;
}

/** Render the dialog that follows objects at a provider, opened by the action of its source. */
export function ConnectionDialog<Object extends ObjectType>(properties: {
    /** The app's source declaration. */
    readonly definition: SourceType<Object>;
    /** Read the values that the record leaves out, such as a name. */
    readonly values?: (
        record: Pick<CollectionRecord, "key" | "values">,
    ) => Partial<CallInput<Object, "create">>;
    /** The parts, the accounts for example. */
    readonly children: JSX.Element;
}): JSX.Element {
    // open it by its action, and again after a sign-in in this page
    const locale = useLocale();
    const actions = useActions();
    const { storage } = useEnvironment();
    const definition = untrack(() => properties.definition);
    const { action, object } = definition;
    const isShareable = object.fields["access"] !== undefined;
    const [isOpen, setOpen] = createSignal(false);
    const [chosen, setChosen] = createSignal<ReadonlyMap<string, ConnectionChoice>>(new Map());
    const [isAdding, setAdding] = createSignal(false);
    let isBack = false;
    const open = () => {
        setChosen(new Map());
        setOpen(true);
    };
    const start = () => {
        isBack = false;
        open();
    };
    const prompt = async () => {
        start();

        return await Promise.resolve(undefined);
    };
    onCleanup(
        action.call === undefined
            ? actions.handle(action, { run: start })
            : actions.prompt(prompt, action),
    );
    onSettled(() => {
        if (ConnectionReturn.take(storage.session, definition.reference)) {
            isBack = true;
            open();
        }
    });

    // tell of a failed change in the words of the action
    const report = (error: unknown) => actions.fail({ key: action.name, message }, error);
    const message = (which: MethodMessage) =>
        object.message("create", which, object.amount(Math.max(1, untrack(chosen).size)));

    // tick and untick what is followed
    const choose = (choice: ConnectionChoice, isChosen: boolean) =>
        setChosen((before) => {
            const next = new Map(before);
            if (isChosen) {
                next.set(keyOf(choice), choice);
            } else {
                next.delete(keyOf(choice));
            }

            return next;
        });

    // fill a private object from the source and the app
    const valuesOf = ({ key, values }: Pick<CollectionRecord, "key" | "values">) =>
        schema.jsonObject().parse(
            JsonValue.of({
                ...mapped(definition, values),
                ...(isShareable ? { access: "private" } : {}),
                ...properties.values?.({ key, values }),
            }),
        );

    // follow each choice in its object
    const client = useClient({ source });
    const add = async (choices: readonly ConnectionChoice[]) => {
        setAdding(true);
        try {
            await client.$mutation({ key: action.name, message }, async (mutation) => {
                for (const { collection, loan, address, values } of choices) {
                    await mutation.collection(source).add({
                        definition: definition.reference,
                        collection,
                        address,
                        ...(loan === undefined ? {} : { loan }),
                        values: valuesOf({ key: address, values }),
                    });
                }
            });
            setOpen(false);
        } catch (error) {
            report(error);
        } finally {
            setAdding(false);
        }
    };

    return (
        <Dialog open={isOpen()} onOpenChange={(isNext) => isAdding() || setOpen(isNext)}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{locale().render(action.title)}</DialogTitle>
                </DialogHeader>
                <div {...style.attrs(styles.body)}>
                    <ConnectionDialogContext
                        value={{
                            definition,
                            isChosen: (choice) => chosen().has(keyOf(choice)),
                            choose,
                            valuesOf,
                            add: async (choice) => await add([choice]),
                            get isBack() {
                                return isBack;
                            },
                            isAdding,
                            report,
                        }}
                    >
                        {properties.children}
                    </ConnectionDialogContext>
                    <Show when={isShareable && chosen().size > 0}>
                        <AsyncBoundary fallback={null}>
                            <ConnectionAudience />
                        </AsyncBoundary>
                    </Show>
                </div>
                <DialogFooter>
                    <Button
                        type="button"
                        variant="outline"
                        disabled={isAdding()}
                        onClick={() => setOpen(false)}
                    >
                        {locale().render(t.context("action")`Cancel`)}
                    </Button>
                    <Show when={chosen().size > 0}>
                        <Button
                            type="button"
                            loading={isAdding()}
                            onClick={() => void add([...chosen().values()])}
                        >
                            {locale().render(t.context("action")`Add ${argument("type")}`, {
                                type: object.amount(chosen().size),
                            })}
                        </Button>
                    </Show>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** Say who sees what a person adds from their own account, in a space with others. */
function ConnectionAudience(): JSX.Element {
    // count the people of the space
    const locale = useLocale();
    const lookup = useLookup();
    const people = createMemo(async () => {
        const choices = await lookup.principals(locale());

        return choices.filter((each) => {
            const { data } = ObjectReference.safeParse(each.value);

            return data !== undefined && principal.user.is(data);
        }).length;
    });

    return (
        <Show when={people() > 1}>
            <p {...style.attrs(text.sm, styles.note)}>
                {locale().render(t`Only you and managers of this space can open it.`)}
            </p>
        </Show>
    );
}

/** Key a choice by its account and address. */
function keyOf({ loan, address }: ConnectionChoice): string {
    return JSON.stringify([loan?.id ?? null, address]);
}

/** Pick the values that the source fills. */
function mapped({ description }: SourceType, values: JsonObject): JsonObject {
    return Object.fromEntries(
        Object.entries(values).filter(
            ([name, value]) => description.fields[name] === "same" && value !== undefined,
        ),
    );
}
