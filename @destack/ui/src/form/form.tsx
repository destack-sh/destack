import { t } from "@destack/locale";
import * as style from "@destack/style";
import { color, swatch } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    createContext,
    onSettled,
    submit,
    useActions,
    flush,
    type FormControl,
    type JSX,
    omit,
    Show,
    useContext,
    useLocale,
} from "@destack/view";
import { media } from "@destack/style/media.stylex";
import { KbdShortcut } from "../kbd/index.ts";
import { Button, type ButtonProperties } from "../button/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** What a form and its inputs ask of its draft. */
type Draft = Pick<
    FormControl<never>,
    "status" | "error" | "isEdited" | "isWaiting" | "check" | "submit" | "reset" | "wait"
>;

/** The draft of the nearest form, which inputs hold submits by, null outside one. */
export const FormContext = createContext<Draft | null>(null);

/** The styles of a form's parts. */
const styles = style.create({
    error: {
        color: swatch.destructiveText,
    },
    status: {
        color: color.mutedForeground,
    },
    // leave the keys out under a finger
    keys: {
        display: { default: null, [media.pointerCoarse]: "none" },
    },
});

/** The properties of a form, the native element's attributes included. */
export type FormProperties = Omit<JSX.FormHTMLAttributes<HTMLFormElement>, "class"> &
    ElementProperties & {
        /** What it edits, from `useForm`. */
        readonly form: Draft;
    };

/** Render a form that submits its draft, focusing the first control that is refused. */
export function Form(properties: FormProperties): JSX.Element {
    // submit what neither the browser nor the draft refuses, once at a time
    const rest = omit(properties, "form");
    const send = (event: SubmitEvent & { readonly currentTarget: HTMLFormElement }): void => {
        // leave a submission under way
        event.preventDefault();
        const { currentTarget } = event;
        if (properties.form.status() === "pending") {
            return;
        }

        // show what the controls and the draft refuse at once, and submit without a refusal
        const isValid = currentTarget.reportValidity();
        const isAccepted = properties.form.check();
        if (isValid && isAccepted && properties.form.submit()) {
            return;
        }

        // focus the first refused control
        flush();
        currentTarget
            .querySelector<HTMLElement>(
                "[data-slot=field][data-invalid] :is(input:not([type=hidden], [aria-hidden]), select, textarea, button, [tabindex='0'])",
            )
            ?.focus();
    };

    // submit by the action's keys from any field inside
    const actions = useActions();
    let element: HTMLFormElement | undefined;
    onSettled(() =>
        element === undefined
            ? undefined
            : actions.handle(
                  submit,
                  {
                      isEnabled: () => element?.querySelector("[type=submit]:disabled") === null,
                      run: async () => element?.requestSubmit(),
                  },
                  element,
              ),
    );

    return (
        <FormContext value={properties.form}>
            {renderElement("form", "form", rest, [], {
                novalidate: true,
                get "data-status"() {
                    return properties.form.status();
                },
                ref: (created: HTMLFormElement) => (element = created),
                onSubmit: send,
                onReset: () => properties.form.reset(),
            })}
        </FormContext>
    );
}

/** The properties of the error of a form, the native element's attributes included. */
export type FormErrorProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "children"> &
    ElementProperties & {
        /** Tell why a submission failed, in general by default. */
        readonly children?: (error: unknown) => JSX.Element;
    };

/** Render why the nearest form's last submission failed, nothing while it has not. */
export function FormError(properties: FormErrorProperties): JSX.Element {
    // read the failure
    const form = useDraft();
    const locale = useLocale();
    const rest = omit(properties, "children");

    return (
        <Show when={form.status() === "failed"}>
            {renderElement("div", "form-error", rest, [text.sm, styles.error], {
                role: "alert" as const,
                get children() {
                    return (
                        properties.children?.(form.error()) ??
                        locale().render(t`Could not save this. Try again.`)
                    );
                },
            })}
        </Show>
    );
}

/** Render the button that submits the nearest form, with its keys, busy while work runs. */
export function FormSubmit(properties: ButtonProperties): JSX.Element {
    // read the form and the keys that submit it
    const form = useDraft();
    const actions = useActions();
    const keys = () => actions.shortcut(submit);

    return (
        <Button
            data-slot="form-submit"
            type="submit"
            loading={form.status() === "pending" || form.isWaiting()}
            aria-keyshortcuts={
                keys() === undefined ? undefined : actions.keyboard().aria(keys() ?? "")
            }
            {...properties}
        >
            {properties.children}
            <Show when={properties.isIconOnly === true ? undefined : keys()}>
                {(shortcut) => (
                    <KbdShortcut keys={shortcut()} aria-hidden="true" xstyle={styles.keys} />
                )}
            </Show>
        </Button>
    );
}

/** Render the button that drops the nearest form's edits, of no use without any. */
export function FormReset(properties: ButtonProperties): JSX.Element {
    const form = useDraft();

    return (
        <Button
            data-slot="form-reset"
            type="reset"
            variant="ghost"
            disabled={!form.isEdited()}
            {...properties}
        />
    );
}

/** The properties of what a form says of its draft, the native element's attributes included. */
export type FormStatusProperties = Omit<JSX.HTMLAttributes<HTMLSpanElement>, "class" | "children"> &
    ElementProperties & {
        /** Say where the draft stands, in words by default. */
        readonly children?: (standing: FormStanding) => JSX.Element;
    };

/** Where a form's draft stands: as it was, edited, or as its last submission went. */
export type FormStanding = "clean" | "edited" | "pending" | "saved" | "failed";

/** Render where the nearest form's draft stands, in a line a screen reader hears. */
export function FormStatus(properties: FormStatusProperties): JSX.Element {
    // say what matters most: what runs, then what is not saved yet
    const form = useDraft();
    const locale = useLocale();
    const rest = omit(properties, "children");
    const standing = (): FormStanding => {
        const status = form.status();

        return status === "pending" || status === "failed"
            ? status
            : form.isEdited()
              ? "edited"
              : status === "saved"
                ? "saved"
                : "clean";
    };
    const words = (): string => {
        switch (standing()) {
            case "pending":
                return locale().render(t.context("option")`Saving…`);
            case "failed":
                return locale().render(t.context("option")`Not saved`);
            case "edited":
                return locale().render(t.context("option")`Unsaved changes`);
            case "saved":
                return locale().render(t.context("option")`Saved`);
            case "clean":
                return "";
        }
    };

    return renderElement("span", "form-status", rest, [text.sm, styles.status], {
        role: "status" as const,
        get "data-standing"() {
            return standing();
        },
        get children() {
            return properties.children?.(standing()) ?? words();
        },
    });
}

/** Read the draft of the nearest form, refusing a part outside one. */
function useDraft(): Draft {
    const form = useContext(FormContext);
    if (form === null) {
        throw new TypeError("a part of a form needs a form around it");
    }

    return form;
}
