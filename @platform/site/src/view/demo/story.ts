import { PlainDate, PlainTime, TimeZone } from "@destack/schema";
import { type Accessor, createContext, useContext } from "@destack/view";

/** The time the story stands at on its Monday, after the morning's mail and messages. */
const NOW = PlainTime.parse("10:36");

/** The week the home page's demo plays in, from its Monday morning. */
export class Story {
    /** The Monday the story plays on. */
    readonly monday: PlainDate;
    /** The time zone the story's times run in. */
    readonly zone: string;
    /** The instant the story stands at: the Monday at 10:36. */
    readonly now: number;

    /** Tell the story in the week of a Monday, its times in a time zone. */
    constructor(monday: PlainDate, zone: string) {
        this.monday = monday;
        this.zone = zone;
        this.now = this.at(0, NOW);
    }

    /** Tell the story in the week of a day: its own week, or the next one on a weekend. */
    static of(today: PlainDate, zone: string): Story {
        // step back to Monday on a weekday, and on to the coming Monday at the weekend
        const weekday = PlainDate.dayOfWeek(today);
        const days = weekday >= 6 ? 8 - weekday : 1 - weekday;

        return new Story(PlainDate.add(today, { days }), zone);
    }

    /** Read a day of the story, counted from its Monday, such as -3 for the Friday before. */
    date(day: number): PlainDate {
        return PlainDate.add(this.monday, { days: day });
    }

    /** Read the instant of a wall time on a day of the story. */
    at(day: number, time: PlainTime): number {
        return this.on(this.date(day), time);
    }

    /** Read the instant of a wall time on a date. */
    on(date: PlainDate, time: PlainTime): number {
        return TimeZone.instant(this.zone, date, time);
    }
}

/** The story the home page tells, which moves to the reader's week once the page loads. */
export const StoryContext = createContext<Accessor<Story> | null>(null);

/** Read the story the home page tells, refusing a figure outside the home page. */
export function useStory(): Accessor<Story> {
    const story = useContext(StoryContext);
    if (story === null) {
        throw new TypeError("a home figure needs the home page's story around it");
    }

    return story;
}

/** Read an hour of the day as a wall time, such as 9.5 as 09:30. */
export function wallTimeOf(hour: number): PlainTime {
    const hours = String(Math.floor(hour)).padStart(2, "0");
    const minutes = String(Math.round((hour % 1) * 60)).padStart(2, "0");

    return PlainTime.parse(`${hours}:${minutes}`);
}
