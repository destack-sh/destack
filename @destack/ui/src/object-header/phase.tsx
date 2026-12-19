import { argument, type Message, t } from "@destack/locale";
import type { ObjectPhase, ObjectRow, ObjectType } from "@destack/object";
import { type IconName } from "@destack/icon/name";
import { For, type JSX, Show, untrack, useEnvironment, useLocale } from "@destack/view";
import { ActionButton } from "../action/index.ts";
import { Banner, BannerAction, BannerTitle } from "../banner/index.ts";
import { Icon } from "../icon/index.ts";

/** How a banner tells each phase an object leaves through its own actions. */
const PHASES: Readonly<
    Partial<
        Record<
            ObjectPhase,
            {
                readonly title: Message;
                readonly icon: IconName;
                readonly variant: "destructive" | "default";
            }
        >
    >
> = {
    trashed: {
        title: t`This ${argument("type")} is in the trash.`,
        icon: "trash",
        variant: "destructive",
    },
    archived: {
        title: t`This ${argument("type")} is archived.`,
        icon: "archive",
        variant: "default",
    },
    template: {
        title: t`This ${argument("type")} is a template.`,
        icon: "layout-template",
        variant: "default",
    },
};

/** The properties of an object's phase banner. */
export interface ObjectPhaseBannerProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object's row, with the marks of its phase. */
    readonly row: ObjectRow;
}

/** Tell that an object is in the trash, archived or a template, with the actions taking it out. */
export function ObjectPhaseBanner(properties: ObjectPhaseBannerProperties): JSX.Element {
    // read the type and the actions out of each phase, which stay for the banner's lifetime
    const object = untrack(() => properties.object);
    const { clock } = useEnvironment();
    const locale = useLocale();
    const exits = (phase: ObjectPhase) => {
        const kinds = new Set(object.lifecycle.exits(phase));

        return Object.entries(object.methods).flatMap(([name, method]) =>
            kinds.has(method.kind) ? [object.action(name)] : [],
        );
    };

    // tell the phase the row is in, nothing while live
    const shown = () => {
        const phase = object.lifecycle.phase(properties.row, clock.now());
        const told = PHASES[phase];

        return told === undefined ? undefined : { ...told, actions: exits(phase) };
    };
    const type = () => locale().render(object.declared.title, { count: 1 });

    return (
        <Show when={shown()}>
            {(told) => (
                <Banner variant={told().variant}>
                    <Icon icon={told().icon} />
                    <BannerTitle>{locale().render(told().title, { type: type() })}</BannerTitle>
                    <BannerAction>
                        <For each={told().actions}>
                            {(action) => (
                                <ActionButton action={action} variant="outline" size="sm" />
                            )}
                        </For>
                    </BannerAction>
                </Banner>
            )}
        </Show>
    );
}
