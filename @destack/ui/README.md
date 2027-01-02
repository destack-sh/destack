# @destack/ui

Build views from accessible Solid components styled with StyleX and themed by the person's theme.

## Overview

`@destack/ui` is Destack's component library, like shadcn/ui for Solid with layouts after Every Layout.
You build views from accessible parts that read the theme of the person, so an app looks right without styling.

1. **Entries**: import each component from its entry, such as `@destack/ui/dialog`.
2. **Parts**: build a component from parts, each one element with `data-slot`, `xstyle` and `render`.
3. **Actions**: show the page's actions with `ActionButton`, `ActionMenu`, `ActionBar` and `ActionPalette`.

For example, this is how you style a button and show a toast.

```tsx
import * as style from "@destack/style";
import { Button } from "@destack/ui/button";
import { useToast } from "@destack/ui/toast";

// a full-width style
const styles = style.create({ wide: { width: "100%" } });

// save, then confirm with a toast of the `Toaster` around the page
export const Save = () => {
    const toast = useToast();

    return (
        <Button variant="outline" xstyle={styles.wide} onClick={() => toast.success("Saved")}>
            Save
        </Button>
    );
};
```

## Reference

### Entries

Each entry is `@destack/ui/<entry>`.

| Group                  | Entries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Forms                  | `autocomplete`, `button`, `button-group`, `calendar`, `checkbox`, `color-picker`, `color-swatch-picker`, `combobox`, `copy-button`, `date-field`, `date-picker`, `date-time-field`, `dimension-field`, `motion-field`, `cropper`, `dropzone`, `editable`, `emoji-picker`, `field`, `form`, `icon-picker`, `input`, `input-group`, `label`, `number-field`, `otp-field`, `paint-picker`, `password-field`, `radio-group`, `search-field`, `select`, `slider`, `subject-field`, `switch`, `tag-field`, `textarea`, `text-editor`, `code-editor`, `time-field`, `toggle`, `toggle-group`, `value-field` |
| Overlays               | `alert-dialog`, `context-menu`, `dialog`, `drawer`, `dropdown-menu`, `floating-panel`, `hover-card`, `menubar`, `popover`, `sheet`, `toast`, `tooltip`                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Navigation             | `breadcrumb`, `command`, `navigation-menu`, `overflow`, `pagination`, `palette`, `sidebar`, `tabs`, `toolbar`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Data                   | `avatar`, `badge`, `card`, `carousel`, `chart`, `code-block`, `data-list`, `diff`, `feed`, `file-item`, `filter`, `gallery`, `grid-list`, `highlight`, `item`, `kbd`, `list-box`, `load-more`, `player`, `sort`, `table`, `tree`, `viewer`, `virtual-list`                                                                                                                                                                                                                                                                                                                                           |
| Conversations          | `activity`, `bubble`, `composer`, `email`, `markdown`, `marker`, `message`, `message-scroller`, `quote`, `reaction`, `text`                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Views                  | `board`, `event-calendar`, `object-display`, `object-group`, `object-list`, `object-properties`, `timeline`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Feedback and structure | `accordion`, `alert`, `collapsible`, `emblem`, `empty`, `header`, `meter`, `page`, `pane`, `progress`, `prose`, `relative-time`, `resizable`, `scroll-area`, `separator`, `skeleton`, `spinner`, `status-bar`, `timestamp`, `visually-hidden`                                                                                                                                                                                                                                                                                                                                                        |
| Layout                 | `stack`, `cluster`, `grid`, `center`, `switcher`, `cover`, `content`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Building blocks        | `action`, `render`, `collection`, `focus`, `layer`, `position`, `selection`, `interaction`, `drag`, `sortable`, `toggle-state`, `virtualizer`, `glyph`                                                                                                                                                                                                                                                                                                                                                                                                                                               |

### Parts

A part renders one element, and every part takes the same four properties.

| Property    | What it does                                  |
| ----------- | --------------------------------------------- |
| `data-slot` | identifies the part, such as `dialog-trigger` |
| `data-*`    | marks its state, such as `data-open`          |
| `xstyle`    | adds styles after the part's own              |
| `render`    | swaps the element for another                 |

`Prose`, `Stack` and `Switcher` style their descendants through a stylesheet.

| Component  | Stylesheet                 |
| ---------- | -------------------------- |
| `Prose`    | `@destack/ui/prose.css`    |
| `Stack`    | `@destack/ui/stack.css`    |
| `Switcher` | `@destack/ui/switcher.css` |

### Actions

The action parts read the actions of the page, and menus, keys and the palette show the same ones.
Collections give their rows to actions by `reference(key)`.

| Part                             | What it shows                                                    |
| -------------------------------- | ---------------------------------------------------------------- |
| `ActionButton`, `ActionSelect`   | one action, or the value it sets                                 |
| `ActionMenu`                     | the actions on what a right click, long press or Shift+F10 is on |
| `ActionBar`                      | the actions on the selected rows                                 |
| `ActionPalette`                  | the actions where the person is, and the objects they search     |
| `ActionDialog`                   | what an action asks for                                          |
| `ShortcutDialog`, `ShortcutHint` | the keys there, and what can follow a typed one                  |

## Examples

### Rename in a dialog

A dialog's parts follow shadcn/ui, with a field inside and close buttons that submit or cancel.

```tsx
import { Button } from "@destack/ui/button";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from "@destack/ui/dialog";
import { Field, FieldLabel } from "@destack/ui/field";
import { Input } from "@destack/ui/input";

/** Ask for a note's new title in a dialog. */
export const RenameDialog = () => (
    <Dialog>
        <DialogTrigger render={(attributes) => <Button {...attributes} variant="outline" />}>
            Rename
        </DialogTrigger>
        <DialogContent>
            {/* Header */}
            <DialogHeader>
                <DialogTitle>Rename note</DialogTitle>
                <DialogDescription>
                    The new title shows everywhere the note is shared.
                </DialogDescription>
            </DialogHeader>

            {/* Title */}
            <Field>
                <FieldLabel>Title</FieldLabel>
                <Input name="title" value="Groceries" />
            </Field>

            {/* Actions */}
            <DialogFooter>
                <DialogClose render={(attributes) => <Button {...attributes} variant="outline" />}>
                    Cancel
                </DialogClose>
                <DialogClose render={(attributes) => <Button {...attributes} type="submit" />}>
                    Save
                </DialogClose>
            </DialogFooter>
        </DialogContent>
    </Dialog>
);
```

### Pick from a select

A select groups its items, with a label per group.

```tsx
import {
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectLabel,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
} from "@destack/ui/select";

/** Choose how notes sort. */
export const SortSelect = () => (
    <Select name="sort" aria-label="Sort by">
        <SelectTrigger>
            <SelectValue />
        </SelectTrigger>
        <SelectContent>
            {/* Dates */}
            <SelectGroup>
                <SelectLabel>Date</SelectLabel>
                <SelectItem value="updated">Last edited</SelectItem>
                <SelectItem value="created">Created</SelectItem>
            </SelectGroup>

            {/* Title */}
            <SelectSeparator />
            <SelectItem value="title">Title</SelectItem>
        </SelectContent>
    </Select>
);
```

### Build a part

`renderElement` takes an element, its slot, the caller's properties and its styles.

```ts
import * as style from "@destack/style";
import { renderElement } from "@destack/ui/render";

// a footer's own styles
const styles = style.create({ footer: { display: "flex", gap: "0.5rem" } });

export function CardFooter(properties: { readonly children?: string }) {
    return renderElement("div", "card-footer", properties, styles.footer);
}
```

### Press and move an element

Spread a gesture's attributes on its element.

```tsx
import { Move, Press } from "@destack/ui/interaction";
import { mergeProperties } from "@destack/ui/render";
import { useEnvironment } from "@destack/view";

/** Show a pin that opens on a press and follows a pointer that stays down. */
export function Pin(properties: {
    readonly onOpen: () => void;
    readonly onMove: (x: number, y: number) => void;
}) {
    const { clock } = useEnvironment();
    const press = new Press({ onPress: () => properties.onOpen() });
    const move = new Move(
        { onMove: (event) => properties.onMove(event.offsetX, event.offsetY) },
        clock,
    );

    return <button {...mergeProperties(press.attributes(), move.attributes())}>Pin</button>;
}
```

### Reorder a list

`Sortable` reports where an item was dropped.

```tsx
import { Sortable, SortableContainer, SortableHandle, SortableItem } from "@destack/ui/sortable";
import { createSignal, For } from "@destack/view";

/** Show steps in the order people leave them. */
export function Steps() {
    const [steps, setSteps] = createSignal(["Pack", "Check in", "Board"]);
    const place = (id: string, next: string | undefined) =>
        setSteps((current) => {
            const rest = current.filter((step) => step !== id);
            const at = next === undefined ? rest.length : rest.indexOf(next);

            return [...rest.slice(0, at), id, ...rest.slice(at)];
        });

    return (
        <Sortable onMove={(move) => place(move.id, move.next)}>
            <SortableContainer id="steps" label="Steps">
                <For each={steps()}>
                    {(step) => (
                        <SortableItem id={step}>
                            <SortableHandle /> {step}
                        </SortableItem>
                    )}
                </For>
            </SortableContainer>
        </Sortable>
    );
}
```

### Show an empty page

`Empty` draws its emblem in the color of the page's app, and its gesture plays once.

```tsx
import { Emblem } from "@destack/ui/emblem";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "@destack/ui/empty";
import type { JSX } from "@destack/view";

// show that there are no notes yet
export const NoNotes = (): JSX.Element => (
    <Empty status="complete">
        <EmptyHeader>
            <EmptyMedia>
                <Emblem icon="notebook" look="bare" />
            </EmptyMedia>
            <EmptyTitle>No notes yet</EmptyTitle>
        </EmptyHeader>
    </Empty>
);
```

### Show a long list

Give `VirtualListItems` every item and a function that renders one, inside the `VirtualList` that scrolls them.
Put a `VirtualListLoader` at the edge the list loads more at.

```tsx
import { VirtualList, VirtualListItems } from "@destack/ui/virtual-list";

/** Show a log's lines, only the ones in view in the document. */
export function Log(properties: { readonly lines: readonly string[] }) {
    return (
        <VirtualList style={{ height: "20rem" }}>
            <VirtualListItems each={properties.lines} estimateSize={() => 32}>
                {(line) => <div>{line}</div>}
            </VirtualListItems>
        </VirtualList>
    );
}
```

### Follow a conversation

Anchor a `Feed` to its end and load older items at its start.

```tsx
import { Feed, FeedItems } from "@destack/ui/feed";
import { LoadMore } from "@destack/ui/load-more";
import { Spinner } from "@destack/ui/spinner";
import { VirtualListLoader } from "@destack/ui/virtual-list";
import type { InfiniteQueryAccessor } from "@destack/view";

/** A message of a conversation. */
interface Message {
    /** The message's id. */
    readonly id: string;
    /** The message's text. */
    readonly text: string;
}

/** Show a conversation from its newest message, following new ones. */
export function Conversation(properties: {
    /** The messages, newest first. */
    readonly query: InfiniteQueryAccessor<Message>;
}) {
    return (
        <Feed
            anchorTo="end"
            followOnAppend
            query={properties.query}
            aria-label="Conversation"
            style={{ height: "24rem" }}
        >
            <VirtualListLoader>
                <LoadMore query={properties.query}>
                    <Spinner />
                </LoadMore>
            </VirtualListLoader>
            <FeedItems
                each={properties.query().toReversed()}
                label={(message) => message.text}
                itemKey={(message) => message.id}
                estimateSize={() => 48}
            >
                {(message) => <p>{message.text}</p>}
            </FeedItems>
        </Feed>
    );
}
```

### Compose a chat

Put messages in a `MessageScroller`, and write the next one in a `Composer`.
For many thousands of messages, put one `Virtualizer` over `useMessageScroller().viewport`.

```tsx
import { Bubble, BubbleContent } from "@destack/ui/bubble";
import {
    Composer,
    ComposerFooter,
    ComposerFrame,
    ComposerInput,
    ComposerSubmit,
} from "@destack/ui/composer";
import { Message, MessageContent } from "@destack/ui/message";
import {
    MessageScroller,
    MessageScrollerButton,
    MessageScrollerContent,
    MessageScrollerItem,
    MessageScrollerViewport,
} from "@destack/ui/message-scroller";
import { For } from "@destack/view";

/** A message of a chat. */
interface Line {
    /** The message's id. */
    readonly id: string;
    /** The message's text. */
    readonly text: string;
    /** Whether the reader wrote it. */
    readonly isOwn: boolean;
}

/** Show a chat that brings each question near the top and follows its answer. */
export function Chat(properties: {
    readonly lines: readonly Line[];
    readonly isAnswering: boolean;
    readonly onSend: (form: HTMLFormElement) => void;
    readonly onStop: () => void;
}) {
    return (
        <>
            <MessageScroller autoScroll defaultScrollPosition="last-anchor">
                <MessageScrollerViewport>
                    <MessageScrollerContent aria-busy={properties.isAnswering ? "true" : undefined}>
                        <For each={properties.lines} keyed={(line) => line.id}>
                            {(line) => (
                                <MessageScrollerItem
                                    messageId={line().id}
                                    scrollAnchor={line().isOwn}
                                >
                                    <Message align={line().isOwn ? "end" : "start"}>
                                        <MessageContent>
                                            <Bubble
                                                variant={line().isOwn ? "soft" : "ghost"}
                                                color={line().isOwn ? "gray" : undefined}
                                            >
                                                <BubbleContent>{line().text}</BubbleContent>
                                            </Bubble>
                                        </MessageContent>
                                    </Message>
                                </MessageScrollerItem>
                            )}
                        </For>
                    </MessageScrollerContent>
                </MessageScrollerViewport>
                <MessageScrollerButton />
            </MessageScroller>
            <Composer
                busy={properties.isAnswering}
                onStop={properties.onStop}
                onSubmit={(event) => {
                    if (event.currentTarget instanceof HTMLFormElement) {
                        properties.onSend(event.currentTarget);
                    }
                }}
            >
                <ComposerFrame>
                    <ComposerInput name="text" placeholder="Ask anything" />
                    <ComposerFooter>
                        <ComposerSubmit />
                    </ComposerFooter>
                </ComposerFrame>
            </Composer>
        </>
    );
}
```

### Hide what does not fit

An `Overflow` hides what does not fit and lists it in its menu, whose place decides what hides first.

```tsx
import { Overflow, OverflowMenu } from "@destack/ui/overflow";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@destack/ui/tabs";

/** Draw a project's views, the ones that do not fit in a menu. */
export function Views() {
    return (
        <Tabs defaultValue="overview">
            <Overflow>
                <TabsList aria-label="Views" variant="line">
                    <TabsTrigger value="overview">Overview</TabsTrigger>
                    <TabsTrigger value="roadmap">Roadmap</TabsTrigger>
                    <TabsTrigger value="settings">Settings</TabsTrigger>
                </TabsList>
                <OverflowMenu />
            </Overflow>
            <TabsContent value="overview">What changed</TabsContent>
            <TabsContent value="roadmap">What comes next</TabsContent>
            <TabsContent value="settings">How it is set up</TabsContent>
        </Tabs>
    );
}
```

### Arrange panes

A `PaneGroup` draws a `PaneLayout`, which the person splits, merges and resizes, and its contents stay alive as they move.
Panes also float, open in windows of their own by `href`, move to other windows by `onDetach`, and take files from the desktop by `accepts`.

```tsx
import { PaneGroup } from "@destack/ui/pane";
import { createSignal } from "@destack/view";
import { PaneLayout } from "@destack/view/frame/pane";

/** Draw files side by side. */
export function Files() {
    const [layout, setLayout] = createSignal(PaneLayout.of(["plan.md", "notes.md"], ["todo.md"]));
    const open = (path: string) => setLayout((all) => PaneLayout.open(all, path));

    return (
        <>
            <button type="button" onClick={() => open("ideas.md")}>
                Open
            </button>
            <PaneGroup
                layout={layout()}
                onLayoutChange={(change) => setLayout((all) => PaneLayout.apply(all, change))}
                content={(item) => <textarea aria-label={item().value} />}
            />
        </>
    );
}
```

### Compose a timeline

A `Timeline` draws its items without children, and each part's children replace its standard ones.

```tsx
import {
    Timeline,
    TimelineAxis,
    TimelineBar,
    TimelineBarCard,
    TimelineBarList,
    TimelineBody,
    TimelineCorner,
    TimelineGrid,
    TimelineHeader,
    type TimelineItem,
    TimelineMarker,
    TimelineRow,
    TimelineRowGuide,
    TimelineRowLabel,
    TimelineRowList,
    TimelineRowToggle,
    TimelineTrack,
} from "@destack/ui/timeline";

/** Draw a request's spans. */
export function Request(properties: { readonly spans: readonly TimelineItem[] }) {
    return <Timeline items={properties.spans} axis="offset" />;
}

/** Draw a request's spans as lines, with a card of one's own and a place to seek. */
export function Trace(properties: {
    /** The spans. */
    readonly spans: readonly TimelineItem[];
    /** The place sought. */
    readonly at: number;
    /** Handle the person seeking another place. */
    readonly onSeek: (at: number) => void;
}) {
    return (
        <Timeline items={properties.spans} axis="offset">
            <TimelineHeader>
                <TimelineCorner>Span</TimelineCorner>
                <TimelineAxis />
            </TimelineHeader>
            <TimelineBody>
                <TimelineGrid />
                <TimelineRowList>
                    {(node) => (
                        <TimelineRow>
                            <TimelineRowLabel>
                                <TimelineRowGuide />
                                <TimelineRowToggle />
                                {node().item.label}
                            </TimelineRowLabel>
                            <TimelineTrack>
                                <TimelineBarList>
                                    {(span) => (
                                        <TimelineBar variant="line">
                                            <TimelineBarCard>{span().label}</TimelineBarCard>
                                        </TimelineBar>
                                    )}
                                </TimelineBarList>
                            </TimelineTrack>
                        </TimelineRow>
                    )}
                </TimelineRowList>
                <TimelineMarker
                    aria-label="Playhead"
                    at={properties.at}
                    onAtChange={properties.onSeek}
                />
            </TimelineBody>
        </Timeline>
    );
}
```

### Count an axis in frames

An `axis` takes its own `TimelineScale`: `ticks` places the marks, `label` writes them, and `snap` moves a drag to the nearest place.

```tsx
import type { TimelineScale } from "@destack/ui/timeline";

/** The frames of a second. */
const RATE = 25;

/** The frames of a film, marked each second. */
export const frames: TimelineScale = {
    ticks: ({ range }) => {
        const first = Math.ceil(range.start / RATE);
        const count = Math.floor(range.end / RATE) - first + 1;

        return Array.from({ length: count }, (_, index) => ({ at: (first + index) * RATE }));
    },
    label: (frame) => `${String(Math.floor(frame / RATE))}s`,
    snap: Math.round,
};
```

### Compose a calendar

Give an `EventCalendar` the views it offers; each shows while chosen, and the views toggle lists them.

```tsx
import {
    type CalendarEvent,
    EventCalendar,
    EventCalendarAgenda,
    EventCalendarBody,
    EventCalendarHeader,
    EventCalendarMonth,
    EventCalendarTime,
    EventCalendarYear,
} from "@destack/ui/event-calendar";

/** Show a team's calendar by day, four days, week, month, year and agenda, nine to five shaded. */
export function TeamCalendar(properties: { readonly events: readonly CalendarEvent[] }) {
    const hours = [{ start: "09:00", end: "17:00" }] as const;

    return (
        <EventCalendar
            status="complete"
            events={properties.events}
            defaultView="week"
            dayCount={4}
            weekNumbers
            workWeek={{ 1: hours, 2: hours, 3: hours, 4: hours, 5: hours }}
        >
            <EventCalendarHeader />
            <EventCalendarBody>
                <EventCalendarTime />
                <EventCalendarMonth />
                <EventCalendarYear />
                <EventCalendarAgenda />
            </EventCalendarBody>
        </EventCalendar>
    );
}
```

Arrange a view from its parts to replace any day, column or date yourself.

```tsx
import {
    EventCalendarColumn,
    EventCalendarColumnContent,
    EventCalendarDayColumnList,
    EventCalendarDayHeader,
    EventCalendarTimeAxis,
    EventCalendarHourGrid,
    EventCalendarTimeGrid,
    EventCalendarLanding,
    useEventCalendarDay,
} from "@destack/ui/event-calendar";

/** Show a week without the now line, its headings showing the date alone. */
export function Schedule(properties: {
    readonly events: readonly CalendarEvent[];
    readonly onEventChange: (event: CalendarEvent) => void;
}) {
    return (
        <EventCalendar
            status="complete"
            events={properties.events}
            defaultView="week"
            onEventChange={properties.onEventChange}
        >
            <EventCalendarHeader />
            <EventCalendarTime>
                <EventCalendarDayHeader>{() => <DateHeading />}</EventCalendarDayHeader>
                <EventCalendarTimeGrid>
                    <EventCalendarTimeAxis />
                    <EventCalendarDayColumnList>
                        {() => (
                            <EventCalendarColumn>
                                <EventCalendarHourGrid />
                                <EventCalendarColumnContent />
                                <EventCalendarLanding />
                            </EventCalendarColumn>
                        )}
                    </EventCalendarDayColumnList>
                </EventCalendarTimeGrid>
            </EventCalendarTime>
        </EventCalendar>
    );
}

/** Show a day's date alone. */
function DateHeading() {
    const { day } = useEventCalendarDay();

    return <strong>{day}</strong>;
}
```

### Play a film and a sound

A player is built from parts, which an app arranges, drops or replaces.

```tsx
import {
    AudioPlayer,
    Player,
    PlayerAudio,
    PlayerBar,
    PlayerCaptions,
    PlayerPlayButton,
    PlayerSeekBar,
    PlayerState,
    PlayerTitle,
    usePlayer,
    VideoPlayer,
} from "@destack/ui/player";

/** Show a film with fewer parts over it, which a button outside moves. */
export function Film(properties: { readonly source: string; readonly captions: string }) {
    const player = new PlayerState();

    return (
        <>
            <VideoPlayer
                source={properties.source}
                title="The pass"
                captions={[{ source: properties.captions, language: "en", label: "English" }]}
                state={player}
            >
                <PlayerCaptions />
                <PlayerBar>
                    <PlayerSeekBar />
                    <PlayerPlayButton />
                </PlayerBar>
            </VideoPlayer>
            <button type="button" onClick={() => player.seek(80)}>
                Go to 1:20
            </button>
        </>
    );
}

/** Show how much of a sound is left, as a part of its own. */
function Left() {
    const player = usePlayer();
    const left = () => Math.ceil((player.length() ?? 0) - player.time());

    return <small>{left()} s left</small>;
}

/** Show a song with the usual parts, then with a part of its own. */
export function Song(properties: { readonly source: string; readonly onNext: () => void }) {
    return (
        <>
            <AudioPlayer
                source={properties.source}
                title="First Tram"
                artist="The Hill"
                onNext={properties.onNext}
                onEnded={properties.onNext}
            />
            <Player source={properties.source} title="First Tram">
                <PlayerAudio />
                <PlayerTitle />
                <PlayerSeekBar />
                <PlayerPlayButton />
                <Left />
            </Player>
        </>
    );
}
```

### List a page's actions

`Actions` at the root of a page lists what runs where the person is.

```tsx
import { ActionDialog, ActionMenu, ActionPalette, ShortcutDialog } from "@destack/ui/action";
import { useSetting } from "@destack/view";
import { recents } from "@destack/view/setting";

/** Render what lists the page's actions, the ones the person ran first. */
export function Actions() {
    const [kept, keep] = useSetting(recents);

    return (
        <>
            <ActionMenu />
            <ActionDialog />
            <ActionPalette
                title="Tasks"
                uses={kept()?.["tasks"] ?? []}
                onUsesChange={(uses) => keep({ ...kept(), tasks: [...uses] })}
            />
            <ShortcutDialog />
        </>
    );
}
```

### Search a page's objects

`ActionPalette` finds the objects of some types on the device at once, and at the store as a person pauses.
`ActionPalette` opens a chosen object through the frame's `ObjectNavigation`.

```tsx
import type { ObjectType } from "@destack/object";
import { ActionPalette } from "@destack/ui/action";
import { createSignal } from "@destack/view";
import type { PaletteUse } from "@destack/view/setting";

/** Render the palette of a page's actions and its objects. */
export function Palette(properties: {
    /** The types of the objects. */
    readonly types: readonly ObjectType[];
}) {
    const [uses, setUses] = createSignal<readonly PaletteUse[]>([]);

    return (
        <ActionPalette
            title="Tasks"
            uses={uses()}
            onUsesChange={setUses}
            objects={{ types: properties.types }}
        />
    );
}
```

### Write an email

`Email` renders what an email says by its parts.
`Email.write` answers its subject, its HTML and its text in the language of the person who reads it, and a `Letterhead` of `@destack/email` puts them between the header and the footer of the sender.

```tsx
import type { Localization } from "@destack/locale";
import { Email, EmailLink, EmailText, EmailTitle } from "@destack/ui/email";

/** The email that a booking is ready. */
function BookingEmail(properties: { readonly page: URL }) {
    return (
        <Email subject="Your bike is ready">
            <EmailTitle>Your bike is ready</EmailTitle>
            <EmailText>
                <EmailLink href={properties.page}>Open the booking</EmailLink>
            </EmailText>
        </Email>
    );
}

/** Write the email of a booking for a person. */
export function write(page: URL, localization: Localization) {
    return Email.write(() => <BookingEmail page={page} />, localization);
}
```

### Render text and Markdown

`Text` renders the blocks of a field or of Markdown, and reveals streamed text line by line.

```tsx
import { useMarkdown } from "@destack/ui/markdown";
import { Text } from "@destack/ui/text";

/** Render an answer as an agent writes it. */
export function Answer(properties: {
    /** The Markdown so far. */
    readonly text: string;
    /** Whether it is still being written. */
    readonly isWriting: boolean;
}) {
    const blocks = useMarkdown(() => properties.text, { isStreaming: () => properties.isWriting });

    return <Text blocks={blocks()} isStreaming={properties.isWriting} />;
}
```

### Mark what a search matches

`Highlight` marks a search in a text, the search of the list around it by default.

```tsx
import { Search } from "@destack/db";
import { Highlight } from "@destack/ui/highlight";

/** Render a note's title with a search marked. */
export function Title(properties: {
    /** The title. */
    readonly title: string;
    /** What a person typed. */
    readonly text: string;
}) {
    return <Highlight text={properties.title} search={Search.of(properties.text)} />;
}
```

### Edit values with a form

`Form` shows a draft from `useForm`, and each `Field` edits one of its values.
Problems show as a person leaves a field and go as they fix it, and a submit focuses the first.

```tsx
import { schema } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { Field, FieldConflict, FieldError, FieldLabel } from "@destack/ui/field";
import { Form, FormError, FormStatus, FormSubmit } from "@destack/ui/form";
import { Input } from "@destack/ui/input";
import { NumberField } from "@destack/ui/number-field";
import { FormDraft, useDraft, useForm } from "@destack/view";

/** A trip. */
const Trip = schema.object({
    id: schema.string(),
    title: schema.string().min(1).max(40),
    guests: schema.int().min(1).max(8),
});

/** A trip. */
type Trip = schema.Infer<typeof Trip>;

/** A trip a person still edits. */
const TripEdits = schema.object({
    title: schema.string().exactOptional(),
    guests: schema.int().exactOptional(),
});

/** Edit a trip, keeping its edits on all the person's devices until they are saved. */
export function EditTrip(properties: {
    readonly object: ObjectReference;
    readonly trip: Trip;
    readonly save: (trip: Trip) => Promise<void>;
}) {
    const form = useForm({
        values: () => properties.trip,
        schema: Trip,
        submit: (trip) => properties.save(trip),
        draft: useDraft(
            () => ({ object: properties.object, field: "trip" }),
            FormDraft.schema<Trip>(TripEdits),
        ),
    });

    return (
        <Form form={form}>
            <Field field={form.field("title")}>
                <FieldLabel>Title</FieldLabel>
                <Input />
                <FieldConflict />
                <FieldError />
            </Field>
            <Field field={form.field("guests")}>
                <FieldLabel>Guests</FieldLabel>
                <NumberField min={1} max={8} />
                <FieldError />
            </Field>
            <FormError />
            <FormSubmit>Save trip</FormSubmit>
            <FormStatus />
        </Form>
    );
}
```

### Take a number and a value

Each field takes one kind of value.

| Field         | What it takes                                                           |
| ------------- | ----------------------------------------------------------------------- |
| `NumberField` | a number, as people of the language write it                            |
| `ValueField`  | any input, with its state, a reset, and mixed values shown in the input |
| `ValueInput`  | any kind an action asks for, such as `PaintInput` or `ShadowStackInput` |

A `NumberField` sets a zoom with its buttons, and a `ValueField` takes a rating by its stars.

```tsx
import { InputGroup, InputGroupAddon } from "@destack/ui/input-group";
import {
    NumberField,
    NumberFieldDecrement,
    NumberFieldIncrement,
    NumberFieldInput,
} from "@destack/ui/number-field";
import { RatingInput, ValueField } from "@destack/ui/value-field";
import { createSignal } from "@destack/view";

/** Set a zoom between its buttons. */
export function Zoom() {
    const [zoom, setZoom] = createSignal<number | undefined>(1);

    return (
        <NumberField
            value={zoom()}
            onValueChange={setZoom}
            min={0.1}
            max={4}
            step={0.1}
            format={{ style: "percent" }}
        >
            <InputGroup>
                <InputGroupAddon>
                    <NumberFieldDecrement>−</NumberFieldDecrement>
                </InputGroupAddon>
                <NumberFieldInput aria-label="Zoom" />
                <InputGroupAddon align="inline-end">
                    <NumberFieldIncrement>+</NumberFieldIncrement>
                </InputGroupAddon>
            </InputGroup>
        </NumberField>
    );
}

/** Take a rating by its stars. */
export function Priority(properties: {
    readonly value: number;
    readonly onValueChange: (value: number) => void;
}) {
    return (
        <ValueField
            label="Priority"
            value={properties.value}
            mixed={false}
            onValueChange={properties.onValueChange}
        >
            {(input) => <RatingInput {...input} most={5} />}
        </ValueField>
    );
}
```

### Inspect objects

`InspectorPanel` shows the selected objects, or the object or list of the page without a selection.
Its children replace the default sections.

```tsx
import { InspectorLinks, InspectorPanel, InspectorProperties } from "@destack/ui/inspector";
import type { JSX } from "@destack/view";

/** Render the properties and links of the objects. */
export default function Inspector(): JSX.Element {
    return (
        <InspectorPanel>
            {(objects) => (
                <>
                    <InspectorProperties objects={objects()} />
                    <InspectorLinks objects={objects()} />
                </>
            )}
        </InspectorPanel>
    );
}
```

### Edit a selection

A small `FieldGroup` lays out the fields densely.
Each `ValueField` shows its label, its inherited value while unset, a reset, and "Mixed" in its input where the selected objects differ.

```tsx
import { FieldGroup, FieldLegend, FieldSet, FieldSizeContext } from "@destack/ui/field";
import { CornersInput, OpacityInput, Shared, ValueField } from "@destack/ui/value-field";
import { Corners, Opacity } from "@destack/style";
import type { JsonObject, JsonValue, schema } from "@destack/schema";
import { createSignal } from "@destack/view";

/** Edit the corners and opacity of the shapes selected. */
export function Appearance(properties: { readonly shapes: readonly JsonObject[] }) {
    const [shapes, setShapes] = createSignal(properties.shapes);
    const isAlike = (name: string) => Shared.isAlike(shapes().map((shape) => shape[name]));
    const read = <Value,>(name: string, definition: schema.Schema<Value>) => {
        const value = shapes()[0]?.[name];

        return isAlike(name) && value !== undefined ? definition.parse(value) : undefined;
    };
    const give =
        (name: string) =>
        (value: JsonValue | undefined): void =>
            void setShapes((current) =>
                current.map(({ [name]: _dropped, ...rest }) =>
                    value === undefined ? rest : { ...rest, [name]: value },
                ),
            );

    return (
        <FieldSizeContext value="sm">
            <FieldGroup role="group" aria-label="Shapes">
                <FieldSet>
                    <FieldLegend>Appearance</FieldLegend>
                    <ValueField
                        label="Opacity"
                        layout="fieldset"
                        value={read("opacity", Opacity)}
                        mixed={!isAlike("opacity")}
                        inherited={Opacity.initial}
                        onValueChange={give("opacity")}
                        onReset={() => give("opacity")(undefined)}
                    >
                        {(input) => <OpacityInput {...input} />}
                    </ValueField>
                    <ValueField
                        label="Corners"
                        layout="fieldset"
                        value={read("corners", Corners)}
                        mixed={!isAlike("corners")}
                        inherited={Corners.initial}
                        onValueChange={give("corners")}
                        onReset={() => give("corners")(undefined)}
                    >
                        {(input) => <CornersInput {...input} />}
                    </ValueField>
                </FieldSet>
            </FieldGroup>
        </FieldSizeContext>
    );
}
```

### Import component stylesheets

A page imports each descendant stylesheet once.

```css
@import "@destack/ui/prose.css";
```

## Conventions

### Loading and failure

Each part of a page loads and fails by itself, so the rest stays readable.
Read the data inside the boundary; a read outside makes the whole page wait and fail.

| What reads the data                                      | What waits and fails   |
| -------------------------------------------------------- | ---------------------- |
| a route's main object or list                            | the route, by `Outlet` |
| a panel, a rail, a dialog, a popover, a menu, a combobox | the part itself        |
| anything else beside it, such as a task's subtasks       | an `AsyncBoundary`     |

`AsyncBoundary` shows two skeleton lines while its children load, and a retry button after they fail.
A large part, such as a text or a chart, takes `ViewErrored` as its `failure`.

```tsx
import { AsyncBoundary } from "@destack/ui/boundary";
import type { JSX } from "@destack/view";

/** Render a page's comments apart from the page. */
export function Comments(properties: { readonly children: JSX.Element }): JSX.Element {
    return <AsyncBoundary>{properties.children}</AsyncBoundary>;
}
```

### Loading indicators

An indicator fades in after 300 ms, and the content replaces it without a motion.
An overlay opens with its content, or after 300 ms with its indicator.

| While this loads                              | Show                                     |
| --------------------------------------------- | ---------------------------------------- |
| a page, a list, a panel or an overlay         | `Loader`, the default of `AsyncBoundary` |
| one line of text in a row that already shows  | `SkeletonText`                           |
| what an action does                           | the `Button`'s own spinner               |
| what may not be there at all, such as a badge | nothing: `fallback={null}`               |

### Properties and children

Every component splits properties and children by the same rules.

- Properties pass values, state, variants and callbacks, such as `value`, `open`, `size` and `onValueChange`.
- Children pass content in parts, such as `<PopoverTitle>`, and never a property such as `title={…}`.
- A part with standard children, such as `PopoverClose`'s icon, draws them unless its caller gives children.
- A component that draws its items itself takes a render function for each, such as `GridList` rows and `Board` cards.
- Such a component takes a `fallback` for an empty list, like Solid's `For`, and a component of parts takes an `*Empty` part.
- `render` swaps a part's element, and never adds content.
- A block, such as `ScrollArea`, composes exported parts, and takes only the properties of its parts.

`destack/no-content-properties` refuses a component's property typed `JSX.Element`.

Parts take their names from one vocabulary.

| Suffix  | What it is                                 | Example                           |
| ------- | ------------------------------------------ | --------------------------------- |
| Root    | the element a block's parts share          | `ScrollAreaRoot`                  |
| State   | the headless state the parts share         | `GridListState`                   |
| Header  | the top of a region                        | `DialogHeader`                    |
| Title   | the name of a region                       | `PopoverTitle`                    |
| Group   | a subset of items under a label            | `DropdownMenuGroup`               |
| Label   | the name of a group or a field             | `DropdownMenuLabel`, `FieldLabel` |
| Item    | one of the items                           | `MenuItem`                        |
| Trigger | what opens a popup                         | `PopoverTrigger`                  |
| Content | what a trigger opens, or a region's middle | `PopoverContent`, `CardContent`   |
| Input   | the element a person types into            | `NumberFieldInput`                |
| Bar     | a strip of controls                        | `ActionBar`, `ObjectFilterBar`    |
| Empty   | what shows without items                   | `GridListEmpty`                   |
| Loading | what shows while items load                | `ListBoxLoading`                  |

A part takes controlled state as `value` and `onValueChange`, and `render` as a function of the attributes.

```tsx
import { Button } from "@destack/ui/button";
import { Dialog, DialogTrigger } from "@destack/ui/dialog";
import { Tabs } from "@destack/ui/tabs";
import { TooltipProvider } from "@destack/ui/tooltip";
import { createSignal } from "@destack/view";

/** Show a dialog's trigger in tabs under a tooltip group. */
export const Note = () => {
    const [tab, setTab] = createSignal("preview");

    return (
        <TooltipProvider delay={500} closeDelay={100} timeout={300}>
            <Tabs value={tab()} onValueChange={setTab}>
                <Dialog>
                    <DialogTrigger
                        render={(attributes) => <Button {...attributes} variant="outline" />}
                    >
                        Rename
                    </DialogTrigger>
                </Dialog>
            </Tabs>
        </TooltipProvider>
    );
};
```

### State attributes

A part marks its state with `data-*` flags, so a stylesheet styles a part by its state.

```css
[data-slot="popover-content"][data-open] {
}
[data-slot="popover-trigger"][data-popup-open] {
}
[data-slot="checkbox"][data-indeterminate] {
}
[data-slot="sortable-container"][data-over] {
}
[data-slot="sortable-container"][data-refused] {
}
[data-slot="resizable-panel"][data-collapsed] {
}
[data-slot="carousel-play"][data-playing] {
}
```

### Panels

Put the navigation of an app in the `start` region, and its inspector in the `end` region.

| Page      | `start`                       | `end`                              |
| --------- | ----------------------------- | ---------------------------------- |
| a list    | the lists of the app          | `Facet`s and the display options   |
| an object | the objects around the object | its properties, links and activity |

### Chrome

Each chrome part takes its sizes from one theme token per measure, so rows line up across the rail, sidebars, tabs and menus; apps and Home compose the parts and set no sizes, weights or paddings.
Geometry scenarios such as `shellRows` assert the shared lines, so a part that drifts fails its scenario.

| Measure      | Token          | Value         | Parts                                                               |
| ------------ | -------------- | ------------- | ------------------------------------------------------------------- |
| text         | `text.sm`      | 14 px         | tabs, rows, menus, buttons, fields, tables, values and descriptions |
| small text   | `text.xs`      | 12 px         | badges, counts, shortcuts and group labels                          |
| reading text | `text.base`    | 16 px         | the text of a page, and all text on touch screens                   |
| row height   | `size.row`     | 28 px         | rail items, panel rows, tree rows, tabs, menu rows and options      |
| icon size    | `icon.base`    | 16 px         | icons in every chrome row                                           |
| page icon    | `icon.xl`      | 24 px         | an object page's icon, above its title                              |
| icon stroke  | `strokes.icon` | 1 px at 16 px | every icon: the sources' 1.5 on the 24 grid, scaled to its size     |

### Emblems

An `Emblem` shows the object of an app or of an empty page in one of its looks.
[`@destack/icon`](../icon#choosing-an-icon-or-an-emblem) lists where an emblem goes and where an icon goes.

| Look    | What it draws                                    | Where               |
| ------- | ------------------------------------------------ | ------------------- |
| `quiet` | thin lines with pixels on a tile, upright        | the rail, app tiles |
| `bare`  | thin lines with pixels and a shadow              | empty pages         |
| `bold`  | strong lines with pixels and a shadow, on a tile | large app icons     |
| `night` | the lines of `bold`, on deep space               | large dark icons    |

An emblem moves in answer to a person or an app, and rests otherwise.
It rests for a person who prefers less motion.

| When                               | What moves                      |
| ---------------------------------- | ------------------------------- |
| a pointer is over it               | the object rises off its shadow |
| a person presses it                | the object goes back down       |
| its app opens or has something new | its gesture, once               |
| it shows on an empty page          | its gesture, once               |
| its app works                      | its pixels                      |

### Insets

Text and icons align to one inset at each side of a pane or an overlay.
The highlight of a row or a button extends past the inset, so its text stays aligned.

| Place   | Inset                | What aligns to it                                                  |
| ------- | -------------------- | ------------------------------------------------------------------ |
| pane    | `bar.inset`          | header icons, titles, list rows, table cells, calendars and boards |
| overlay | `space.surfaceInset` | everything in a sheet or popover                                   |

### Window sizes

Parts adapt to the size of their window and pane, so an app leaves widths to them.

| Window     | Width         | What changes                                                      |
| ---------- | ------------- | ----------------------------------------------------------------- |
| `compact`  | below 768 px  | menus, pickers and dialogs open as sheets, and a month shows dots |
| `medium`   | below 1024 px | a pane's inspector opens over its content                         |
| `expanded` | from 1024 px  | the regions stand beside the content                              |

In a compact window, what a person does in an overlay decides how it opens.

| What the person does       | How it opens             | Which part                                                |
| -------------------------- | ------------------------ | --------------------------------------------------------- |
| chooses or confirms        | a sheet from the bottom  | `Popover`, `DropdownMenu`, `DialogContent`, `AlertDialog` |
| writes or searches         | the whole window         | `DialogContent` with `placement="full"`                   |
| types `/` or `@` in a text | a small menu at the text | `TextEditor`                                              |

A part reads the size of its window, the width of its pane, or the pointer.

| Source                   | What it describes                                            |
| ------------------------ | ------------------------------------------------------------ |
| `usePageWindow().size()` | the window's size, which a shell sends to the apps it frames |
| `@container`             | the width of the pane                                        |
| `media.pointerCoarse`    | touch, for which controls grow and shortcuts hide            |

### Shortcuts

Read keys from the action, so a part follows the keys the person chose.

| Keys                          | Where they come from                    |
| ----------------------------- | --------------------------------------- |
| an action's                   | `actions.shortcut(action)`              |
| another app's action's        | `actions.shortcutOf(description)`       |
| Enter, Escape, Tab and arrows | fixed, as the platform's own widgets do |

### Copy

The kit's texts follow the copy conventions of [`@destack/locale`](../locale#copy), and stay general so that apps rarely replace them.

| Text        | Shape                    | Write             |
| ----------- | ------------------------ | ----------------- |
| icon button | its action, as its label | "Clear search"    |
| field       | its name, as its label   | "Search settings" |
| empty list  | what found nothing       | "No results."     |

## Comparison

### shadcn/ui and Base UI

Components and parts follow shadcn/ui; parts, triggers, controlled state, delays and `data-*` flags follow Base UI.
Some components follow their own prior art, such as cmdk for `Command` and Sonner for `Toaster`.

| Prior art               | `@destack/ui`                 | Difference                        |
| ----------------------- | ----------------------------- | --------------------------------- |
| copied React components | Solid components in a package | styled with StyleX                |
| Radix Popper            | CSS anchor positioning        | native dialogs, popovers, drawers |
| English strings         | the reader's locale           | translated                        |
| Base UI `render`        | `render`                      | a function of the attributes      |
| Base UI `data-*` flags  | `data-*` flags                | also where Base UI has none       |

### Conversations

Chats follow shadcn/ui, and a list of changes follows Primer.

| Prior art                   | `@destack/ui`     | Difference                             |
| --------------------------- | ----------------- | -------------------------------------- |
| shadcn/ui `MessageScroller` | `MessageScroller` | without a provider, counts unseen      |
| shadcn/ui `Message`         | `Message`         | actions on hover, focus and long press |
| shadcn/ui `Bubble`          | `Bubble`          |                                        |
| shadcn/ui `Marker`          | `Marker`          | adds `status` and `MarkerDescription`  |
| shadcn/ui `Attachment`      | `FileItem`        | shows uploads                          |
| Primer `Timeline`           | `Activity`        |                                        |

### React Aria and dnd-kit

Gestures and verbs follow React Aria, and drags follow dnd-kit.

| Prior art                        | `@destack/ui`            | Difference                              |
| -------------------------------- | ------------------------ | --------------------------------------- |
| React Aria `usePress`            | `Press`                  | adds `keys`                             |
| React Aria `useLongPress`        | `LongPress`              | also a pen                              |
| React Aria `useHover`            | `Hover`                  |                                         |
| React Aria `useMove`             | `Move`                   | starts after a distance or a hold       |
| Vaul and Sonner swipes           | `Swipe`                  | to one side or two opposite             |
| use-gesture pinch                | `Zoom`                   |                                         |
| dnd-kit `DndContext` and sensors | `DragManager`            | targets a place in a list, cell or time |
| dnd-kit `DragOverlay`            | `DragPreview`            |                                         |
| dnd-kit drop animation           | `Droppable` `transition` | one view transition                     |
| TanStack Virtual `Virtualizer`   | `Virtualizer`            |                                         |
| React Aria load-more item        | `LoadMore`               |                                         |
