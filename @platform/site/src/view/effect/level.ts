/** The milliseconds a full move of a level takes. */
export const TRAVEL = 450;

/** Ease a level from one value to the next on a clock. */
export class Level {
    /** The level the current move starts at, in CSS pixels. */
    from: number;
    /** The level the current move ends at. */
    to: number;
    /** The time the current move started at, in milliseconds. */
    movedAt: number;
    /** Read the clock the moves run on, in milliseconds. */
    readonly now: () => number;

    /** Rest at a level, moving on a clock. */
    constructor(level: number, now: () => number) {
        // start and end at the level, with no move under way
        this.from = level;
        this.to = level;
        this.now = now;
        this.movedAt = now() - TRAVEL;
    }

    /** Return how far the current move has come, from 0 to 1. */
    progress(): number {
        return Math.min(1, Math.max(0, (this.now() - this.movedAt) / TRAVEL));
    }

    /** Return the level now, eased out. */
    level(): number {
        const eased = 1 - (1 - this.progress()) ** 3;

        return this.from + (this.to - this.from) * eased;
    }

    /** Start a move from the current level toward another. */
    moveTo(level: number): void {
        this.from = this.level();
        this.to = level;
        this.movedAt = this.now();
    }

    /** Place the level at once. */
    place(level: number): void {
        this.from = level;
        this.to = level;
        this.movedAt = this.now() - TRAVEL;
    }
}
