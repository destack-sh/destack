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
import { Badge } from "../badge/index.ts";
import { Button } from "../button/index.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import { Icon } from "../icon/index.ts";

/** The days a person verifies an object for from its menu: a month and a quarter. */
const VERIFY_DAYS = [30, 90] as const;

/** The milliseconds of a day. */
const DAY = 24 * 60 * 60 * 1000;

/** The states a badge shows, as an unverified object has nothing to tell. */
type BadgeState = Exclude<VerificationState, "unverified">;

/** The hue each badge state shows in. */
const STATE_HUES: { readonly [State in BadgeState]: Hue } = {
    verified: "green",
    expired: "orange",
    flagged: "red",
};

/** The icon each badge state shows by its words in a header. */
const STATE_ICONS: { readonly [State in BadgeState]: IconName } = {
    verified: "badge-check",
    expired: "timer-off",
    flagged: "flag",
};

/** The styles of a verification: its icon in its state's hue. */
const styles = style.create({
    icon: (hue: string) => ({
        color: hue,
    }),
});

/** The words each state shows, the verified one apart since it may run until a date. */
const STATE_TITLES: { readonly [State in Exclude<BadgeState, "verified">]: Message } = {
    expired: t.context("label")`Verification expired`,
    flagged: t.context("label")`Flagged as outdated`,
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
    // read the state once the time is known, and run each method where the badge is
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
    const badge = () => badgeState(state());
    const anchor = (element: HTMLElement) => {
        current(element);
        setTrigger(element);
    };
    const run = (method: string, given: Readonly<Record<string, number | null>> = {}) =>
        actions.start(properties.object.action(method), trigger() ?? null, given);
    const methodTitle = (method: string) =>
        locale().render(properties.object.message(method, "title", properties.object.amount(1)));

    return (
        <Show when={badge()}>
            {(each) => (
                <DropdownMenu>
                    {/* State */}
                    <DropdownMenuTrigger
                        render={(attributes) => (
                            <Button {...attributes} ref={anchor} variant="ghost" size="sm">
                                <Icon
                                    icon={STATE_ICONS[each()]}
                                    xstyle={styles.icon(swatches[STATE_HUES[each()]].text)}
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

/** The properties of an object's verification as it stands. */
export interface ObjectVerificationBadgeProperties {
    /** The object's verification and flag. */
    readonly row: VerificationRow;
}

/** Render where an object's verification stands as a badge, such as in a row of a list. */
export function ObjectVerificationBadge(
    properties: ObjectVerificationBadgeProperties,
): JSX.Element {
    // read the state once the time is known
    const locale = useLocale();
    const now = useNow();
    const badge = () => badgeState(Verifiable.state(properties.row, now()));

    // show a state that tells something, none for an unverified object
    return (
        <Show when={badge()}>
            {(each) => (
                <Badge variant="soft" color={STATE_HUES[each()]}>
                    {titleOf(each(), properties.row, locale())}
                </Badge>
            )}
        </Show>
    );
}

/** Read the state a badge shows, none for an unverified object. */
function badgeState(state: VerificationState): BadgeState | undefined {
    return state === "unverified" ? undefined : state;
}

/** Write a verification's state, a verification's end date where it has one. */
function titleOf(state: BadgeState, row: VerificationRow, locale: Localization): string {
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
