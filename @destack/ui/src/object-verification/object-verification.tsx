import { argument, type Localization, type Message, t } from "@destack/locale";
import {
    type ObjectRow,
    type ObjectType,
    Place,
    Verifiable,
    type VerificationRow,
    type VerificationState,
} from "@destack/object";
import type { IconName } from "@destack/icon";
import * as style from "@destack/style";
import type { Hue } from "@destack/style";
import { swatches } from "@destack/theme/swatch";
import {
    createSignal,
    For,
    type JSX,
    place,
    Show,
    useActions,
    useEnvironment,
    useLocale,
    useNow,
} from "@destack/view";
import { Button } from "../button/index.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import { Icon } from "../icon/index.ts";
import { ObjectListItemEnd, ObjectListItemLabel } from "../object-list/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";

/** The days a person verifies an object for from its menu: a month and a quarter. */
const VERIFY_DAYS = [30, 90] as const;

/** The milliseconds of a day. */
const DAY = 24 * 60 * 60 * 1000;

/** The states with a mark. */
type ShownState = Exclude<VerificationState, "unverified">;

/** The color of each state. */
const STATE_HUES: { readonly [State in ShownState]: Hue } = {
    verified: "green",
    expired: "orange",
    flagged: "red",
};

/** The icon of each state. */
const STATE_ICONS: { readonly [State in ShownState]: IconName } = {
    verified: "badge-check",
    expired: "timer-off",
    flagged: "flag",
};

/** The styles of a verification. */
const styles = style.create({
    state: (hue: string) => ({
        color: hue,
    }),
});

/** The words each state shows, the verified one apart since it may run until a date. */
const STATE_TITLES: { readonly [State in Exclude<ShownState, "verified">]: Message } = {
    expired: t.context("label")`Verification expired`,
    flagged: t.context("label")`Flagged as outdated`,
};

/** The label of each state in a row. */
const STATE_WORDS: { readonly [State in ShownState]: Message } = {
    verified: t.context("label")`Verified`,
    expired: t.context("label")`Expired`,
    flagged: t.context("label")`Outdated`,
};

/** The properties of an object's verification. */
export interface ObjectVerificationProperties {
    /** The object's type, which takes the verifiable trait. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow & VerificationRow;
}

/** Render an object's verification as a header button, which opens a menu to change it. */
export function ObjectVerification(properties: ObjectVerificationProperties): JSX.Element {
    // read the state and the methods
    const locale = useLocale();
    const actions = useActions();
    const { clock } = useEnvironment();
    const now = useNow();
    const [trigger, setTrigger] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const current = place(() =>
        Place.current(properties.object.reference(properties.row.scope, properties.row.id)),
    );
    const state = () => Verifiable.state(properties.row, now());
    const shown = () => shownState(state());
    const anchor = (element: HTMLElement) => {
        current(element);
        setTrigger(element);
    };
    const run = (method: string, given: Readonly<Record<string, number | null>> = {}) =>
        actions.start(properties.object.action(method), trigger() ?? null, given);
    const methodTitle = (method: string) =>
        locale().render(properties.object.message(method, "title", properties.object.amount(1)));

    return (
        <Show when={shown()}>
            {(each) => (
                <DropdownMenu>
                    {/* State */}
                    <DropdownMenuTrigger
                        render={(attributes) => (
                            <Button {...attributes} ref={anchor} variant="ghost" size="sm">
                                <Icon
                                    icon={STATE_ICONS[each()]}
                                    xstyle={styles.state(swatches[STATE_HUES[each()]].text)}
                                />
                                {titleOf(each(), properties.row, locale())}
                            </Button>
                        )}
                    />

                    {/* Verify for a time or for good, unverify, or flag */}
                    <DropdownMenuContent align="start">
                        <For each={VERIFY_DAYS}>
                            {(days) => (
                                <DropdownMenuItem
                                    onSelect={() =>
                                        run("verify", { until: clock.now() + days * DAY })
                                    }
                                >
                                    {locale().render(
                                        t.context("action")`Verify for ${argument("days")} days`,
                                        { days },
                                    )}
                                </DropdownMenuItem>
                            )}
                        </For>
                        <DropdownMenuItem onSelect={() => run("verify", { until: null })}>
                            {locale().render(t.context("action")`Verify for good`)}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <Show when={state() === "verified" || state() === "expired"}>
                            <DropdownMenuItem onSelect={() => run("unverify")}>
                                {methodTitle("unverify")}
                            </DropdownMenuItem>
                        </Show>
                        <Show when={state() !== "flagged"}>
                            <DropdownMenuItem onSelect={() => run("flag")}>
                                {methodTitle("flag")}
                            </DropdownMenuItem>
                        </Show>
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
        </Show>
    );
}

/** The properties of a verification in a row. */
export interface ObjectVerificationValueProperties {
    /** The object's verification and flag. */
    readonly row: VerificationRow;
}

/** Render a verification in a row. */
export function ObjectVerificationValue(
    properties: ObjectVerificationValueProperties,
): JSX.Element {
    // read the state once the time is known
    const locale = useLocale();
    const now = useNow();
    const state = () => shownState(Verifiable.state(properties.row, now()));

    // show a state that tells something, none for an unverified object
    return (
        <Show when={state()}>
            {(each) => {
                // show the full text in a tooltip
                const said = () => titleOf(each(), properties.row, locale());

                return (
                    <Tooltip>
                        <TooltipTrigger
                            render={(attributes) => (
                                <ObjectListItemEnd
                                    {...attributes}
                                    role="img"
                                    aria-label={said()}
                                    xstyle={styles.state(swatches[STATE_HUES[each()]].text)}
                                >
                                    <Icon icon={STATE_ICONS[each()]} />
                                    <ObjectListItemLabel>
                                        {locale().render(STATE_WORDS[each()])}
                                    </ObjectListItemLabel>
                                </ObjectListItemEnd>
                            )}
                        />
                        <TooltipContent>{said()}</TooltipContent>
                    </Tooltip>
                );
            }}
        </Show>
    );
}

/** Read the state to mark, absent for an unverified object. */
function shownState(state: VerificationState): ShownState | undefined {
    return state === "unverified" ? undefined : state;
}

/** Write a verification's state, a verification's end date where it has one. */
function titleOf(state: ShownState, row: VerificationRow, locale: Localization): string {
    // expired or flagged
    if (state !== "verified") {
        return locale.render(STATE_TITLES[state]);
    }
    // verified for good
    else if (row.verifiedUntil === null) {
        return locale.render(t.context("label")`Verified`);
    }
    // verified until a date
    else {
        const date = locale.date(row.verifiedUntil, { dateStyle: "medium" });

        return locale.render(t.context("label")`Verified until ${argument("date")}`, { date });
    }
}
