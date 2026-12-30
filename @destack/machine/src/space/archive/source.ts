import { Placement, type PlacementStatus } from "@destack/account/object";
import { schema } from "@destack/schema";
import { MachineError } from "../../error/index.ts";

/** Owner epoch and committed sequence of a space's database. */
export const SpacePosition = Object.assign(
    schema.object({
        /** Placement epoch of the owner that wrote this state (0 for a pre-position database). */
        epoch: schema.number().int().min(0),
        /** Sequence incremented in the space's database before each upload. */
        sequence: schema.number().int().min(0),
    }),
    {
        /** Compare two positions by owner epoch, then sequence (`-1`, `0`, `1`). */
        compare(left: SpacePosition, right: SpacePosition): -1 | 0 | 1 {
            if (left.epoch !== right.epoch) {
                return left.epoch < right.epoch ? -1 : 1;
            }
            if (left.sequence !== right.sequence) {
                return left.sequence < right.sequence ? -1 : 1;
            }

            return 0;
        },
    },
);
/** Owner epoch and committed sequence of a space's database. */
export type SpacePosition = schema.Infer<typeof SpacePosition>;

/** One compressed database base file recorded inside a `SpaceArchiveEntry`. */
export const SpaceArchiveDatabase = schema.object({
    /** Relative storage name (`""` for main, relative path for extras). */
    name: schema.string(),
    /** Base object identifier inside the space's bucket prefix. */
    base: schema.string().min(1),
    /** Uncompressed byte size of the database file when snapshotted. */
    bytes: schema.number().int().min(0),
    /** SHA-256 hex digest of the compressed base object. */
    sha256: schema.string().min(1),
});
/** One compressed database base file recorded inside a `SpaceArchiveEntry`. */
export type SpaceArchiveDatabase = schema.Infer<typeof SpaceArchiveDatabase>;

/** One base generation of a space and all its databases. */
export const SpaceArchiveEntry = schema.object({
    /** Highest position reached by this base and its contiguous segments. */
    position: SpacePosition,
    /** Sequence at which the base files themselves were snapshotted. */
    baseSequence: schema.number().int().min(0),
    /** UTC epoch milliseconds when this base was created. */
    createdAt: schema.number().int().min(0),
    /** UTC epoch milliseconds when a newer base replaced this entry in history. */
    replacedAt: schema.number().int().min(0).exactOptional(),
    /** Optional lifecycle tag marking a deleted or moved space archive. */
    tag: schema.enum(["deleted", "moved"]).exactOptional(),
    /** UTC epoch milliseconds when a regional purge started deleting this archive. */
    purgeAt: schema.number().int().min(0).exactOptional(),
    /** All databases belonging to this space (main first, then extras). */
    databases: schema.array(SpaceArchiveDatabase),
});
/** One base generation of a space and all its databases. */
export type SpaceArchiveEntry = schema.Infer<typeof SpaceArchiveEntry>;

/** Archive index format version range. */
export const ARCHIVE_FORMAT = { current: 1, oldest: 1 } as const;

/** Bucket index for a space with current entry, staged transfer, and 24 h history. */
export const SpaceArchiveIndex = schema.object({
    /** Index format version. */
    format: schema.literal(ARCHIVE_FORMAT.current),
    /** Active archive entry for this space, absent before first archive. */
    current: SpaceArchiveEntry.nullable(),
    /** Staged transfer entry at `N+1`, active only when placement reaches its exact epoch. */
    staged: SpaceArchiveEntry.nullable(),
    /** Prior base entries retained for 24 h rollback/cleanup. */
    history: schema.array(SpaceArchiveEntry).default([]),
});
/** Bucket index for a space. */
export type SpaceArchiveIndex = schema.Infer<typeof SpaceArchiveIndex>;

/** Where a space's data comes from when it opens. */
export type SpaceSource =
    | { readonly kind: "file" }
    | {
          readonly kind: "archive";
          readonly entry: SpaceArchiveEntry;
          readonly isStaged: boolean;
          /** Present when an older-epoch local file was ahead of the archive. */
          readonly discardedLocal?: SpacePosition;
      }
    | { readonly kind: "new" };

/** Decide where a space's data comes from before creating or modifying any local file. */
export const SpaceSource = {
    /** Decide `file`, `archive`, `new`, or refuse from `(placement, file, index)`. */
    of(input: {
        readonly spaceId?: string;
        readonly placement: {
            readonly epoch: number;
            readonly isPrimary: boolean;
            readonly isTarget?: boolean;
            readonly status: PlacementStatus;
            readonly servedAt: number | null;
        } | null;
        readonly file: SpacePosition | null;
        readonly index: SpaceArchiveIndex | null;
    }): SpaceSource {
        // unpack open inputs
        const { spaceId, placement, file, index } = input;

        // no placement: open an existing local file so role() can clean up a deleted space, else unavailable
        if (placement === null) {
            if (file !== null) {
                return { kind: "file" };
            }
            throw MachineError.of(
                "PLACEMENT_UNAVAILABLE",
                spaceId === undefined
                    ? "space is unavailable: not placed on this machine"
                    : `space '${spaceId}' is unavailable: not placed on this machine`,
            );
        }

        // non-primary: only open an existing local file (or create a fresh local target during a transfer)
        if (!placement.isPrimary) {
            if (file !== null) {
                return { kind: "file" };
            }
            if (placement.isTarget === true) {
                return { kind: "new" };
            }
            throw MachineError.of(
                "PLACEMENT_UNAVAILABLE",
                spaceId === undefined
                    ? "space is unavailable: not primary on this machine"
                    : `space '${spaceId}' is unavailable: not primary on this machine`,
            );
        }

        // choose the active bucket entry: staged only when its epoch matches placement exactly
        const staged =
            index?.staged !== null &&
            index?.staged !== undefined &&
            index.staged.position.epoch === placement.epoch
                ? index.staged
                : null;
        const activeEntry = staged ?? index?.current ?? null;
        const isStaged = staged !== null;

        // refuse a bucket entry marked deleted or mid-purge
        if (activeEntry?.purgeAt !== undefined) {
            throw MachineError.of(
                "ARCHIVE_CONFLICT",
                "cannot open space: bucket archive is being purged",
            );
        }

        // bucket entry exists: refuse if it is ahead of placement, else pick newer of file vs bucket
        if (activeEntry !== null) {
            if (activeEntry.position.epoch > placement.epoch) {
                throw MachineError.of(
                    "ARCHIVE_BROKEN",
                    `cannot open space: bucket epoch ${activeEntry.position.epoch} is ahead of placement epoch ${placement.epoch}`,
                );
            }
            if (file !== null && SpacePosition.compare(file, activeEntry.position) >= 0) {
                if (file.epoch === placement.epoch) {
                    return { kind: "file" };
                }
            }
            const discardedLocal =
                file !== null && SpacePosition.compare(file, activeEntry.position) > 0
                    ? file
                    : undefined;

            return {
                kind: "archive",
                entry: activeEntry,
                isStaged,
                ...(discardedLocal === undefined ? {} : { discardedLocal }),
            };
        }

        // no bucket entry: accept an existing local file at the current epoch (or pre-position epoch 0)
        if (file !== null) {
            if (file.epoch === placement.epoch || file.epoch === 0) {
                return { kind: "file" };
            }
            throw MachineError.of(
                "ARCHIVE_BROKEN",
                "cannot open space: local files are older than placement and no archive exists",
            );
        }

        // no local file and no bucket entry: allow brand-new space only when never served before
        if (Placement.isUnserved(placement)) {
            return { kind: "new" };
        }

        // refuse opening a served space whose local files and bucket archive are both missing
        throw MachineError.of(
            "ARCHIVE_BROKEN",
            "cannot open space: local files are missing and no archive exists",
        );
    },
};
