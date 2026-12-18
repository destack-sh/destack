import type { Hue } from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import { type JSX, Match, Show, Switch } from "@destack/view";
import { ObjectTitle } from "../avatar/index.ts";
import { Badge } from "../badge/index.ts";
import { RelativeTime } from "../relative-time/index.ts";

/** How an accessory writes a date past a month ago: the month and day. */
const DATE: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };

/** A detail at the end of a row: text, a tag, an object's title or a time. */
export type Accessory =
    | {
          /** The text. */
          readonly text: string;
          /** The swatch a tag tints itself in, plain text when absent. */
          readonly color?: Hue;
      }
    | {
          /** The object whose title it shows. */
          readonly object: ObjectReference;
      }
    | {
          /** The moment it shows relative to now, in milliseconds since the epoch. */
          readonly time: number;
      };

/** Render an accessory. */
export function Accessory(properties: {
    /** The accessory. */
    readonly accessory: Accessory;
}): JSX.Element {
    return (
        <Switch>
            {/* Object title */}
            <Match when={"object" in properties.accessory && properties.accessory.object}>
                {(object) => <ObjectTitle reference={object()} />}
            </Match>

            {/* Time relative to now */}
            <Match when={"time" in properties.accessory && properties.accessory.time}>
                {(time) => <RelativeTime value={time()} length="narrow" format={DATE} />}
            </Match>

            {/* Text, in its tint when it has one */}
            <Match when={"text" in properties.accessory && properties.accessory}>
                {(tag) => (
                    <Show when={tag().color} fallback={<span>{tag().text}</span>}>
                        {(color) => (
                            <Badge variant="soft" color={color()}>
                                {tag().text}
                            </Badge>
                        )}
                    </Show>
                )}
            </Match>
        </Switch>
    );
}
