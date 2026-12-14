import {
    deserialize,
    field,
    option,
    serialize,
    variant,
    vec,
} from "@dao-xyz/borsh";
import {
    type PublicSignKey,
    PublicSignKey as PublicSignKeyType,
    SignatureWithKey,
    createSHA256,
    fromBase64,
    randomBytes,
    sha256Base64Sync,
    sha256Sync,
    toBase64,
    fromBase64URL,
    toBase64URL,
    verify,
} from "@peerbit/crypto";
import {
    Compare,
    Documents,
    IntegerCompare,
    NotFoundError,
    Or,
    StringMatch,
    type IndexIterator,
    type Query,
    type Shape,
} from "@peerbit/document";
import {
    UNKNOWN_BLOCK_STORE_SAFETY,
    type BlockStoreSafety,
} from "@peerbit/blocks-interface";
import {
    ClosedError,
    Program,
    type ProgramClient,
    type ProgramInitializationOptions,
} from "@peerbit/program";
import { RPC } from "@peerbit/rpc";
import {
    TrustedNetwork,
    getPathGenerator,
    getToByFromLocalOnly,
} from "@peerbit/trusted-network";
import { concat, fromString } from "uint8arrays";
import type { Peerbit } from "peerbit";
import {
    BootstrapManifest,
    CHANGESET_MANIFEST_FORMAT_VERSION,
    ChangesetManifest,
    ChangesetManifestPayload,
    FileChunk,
    FileVersion,
    IndexableSharedFsEntry,
    MAX_CAUSAL_DEPTH,
    MAX_FILE_CHUNK_SIZE,
    MAX_FILE_VERSION_CHUNKS,
    NamingEvent,
    SegmentRef,
    SHARED_FS_MODE,
    SharedFsEntry,
    type SharedFsEntryKind,
    type SharedFsFileMode,
    SnapshotCounts,
    SnapshotManifestPayload,
    SnapshotSegment,
} from "./model.js";
import {
    ROOT_NODE_ID,
    basename,
    dirname,
    fsNameError,
    fsNameErrorMessage,
    joinFsPath,
    normalizeFsPath,
    pathSegments,
} from "./path.js";
import { compileIgnoreRules } from "./ignore/patterns.js";
import { IgnorePolicyEngine, type IgnorePolicy } from "./ignore/policy.js";
import {
    WatchHub,
    type FsWatcher,
    type FsWatchOptions,
    type WatchHost,
} from "./watch.js";
import {
    ChangesetBarrierHub,
    type AwaitChangesetOptions,
    type ChangesetHost,
    type ChangesetStatus,
    type ChangesetWatcher,
} from "./changeset.js";
import { BoundedSlotPointCache } from "./slot-point-cache.js";
import {
    SHARED_FS_WRITE_FILE_PROFILE_TARGET,
    createSharedFsWriteFileChunkCounters,
    createSharedFsWriteFileProfiler,
    sharedFsMountProfileElapsedNs,
    type SharedFsWriteFileChunkCounters,
    type SharedFsWriteFileProfileHook,
    type SharedFsWriteFileProfiler,
} from "./mount-profile.js";
import {
    READINESS_TOPIC_SALT,
    REQUEST_TIMEOUT_MAX_MS,
    REQUEST_TIMEOUT_MS,
    type FreshnessStart,
} from "./readiness/constants.js";
import {
    describeReadiness,
    type FreshnessState,
    type FreshnessStatus,
    type PeerChange,
    type PeerReason,
    type PeerState,
    type ReadinessState,
    type ReadinessStatus,
    type TransportEvent,
} from "./readiness/coordinator.js";
import type { RejectionReason } from "./readiness/explain.js";
import { installTrustRejectionNotes } from "./readiness/ports.js";
import {
    formatHlc,
    hlcProvedOf,
    parseHlcProved,
    validateProof,
    type Proof,
} from "./readiness/proof.js";
import { PeerbitTransport } from "./readiness/reachability.js";
import type { ProvenanceState } from "./readiness/responder.js";
import {
    ReadinessRuntime,
    logIdOf,
    type ReadinessSessionRecord,
} from "./readiness/runtime.js";
import { SCOPE_NAMESPACE_V1 } from "./readiness/scopes.js";
import { ReadinessMessage } from "./readiness/wire.js";

export * from "./model.js";
export {
    describeReadiness,
    type FreshnessState,
    type FreshnessStatus,
    type ReadinessState,
    type ReadinessStatus,
    type PeerState as ReadinessPeerState,
    type PeerReason as ReadinessPeerReason,
} from "./readiness/coordinator.js";
export type { ReadinessSessionRecord } from "./readiness/runtime.js";
export {
    type FsWatcher,
    type FsWatchOptions,
    type FsWatchEvent,
    type FsWatchEventType,
    type FsWatchCause,
} from "./watch.js";
export {
    type AwaitChangesetOptions,
    type ChangesetEvent,
    type ChangesetManifestStatus,
    type ChangesetStatus,
    type ChangesetVerdict,
    type ChangesetWatcher,
} from "./changeset.js";
export * from "./ignore/patterns.js";
export * from "./ignore/policy.js";
// Value imported dynamically in openSharedFs: the wrapper extends
// SharedFsHandle, so an eager re-export would evaluate it before this
// module finishes defining the base class.
export type { IgnoreAwareFs } from "./ignore/ignore-fs.js";
export * from "./benchmark.js";
export * from "./ipc.js";
export * from "./mount-backend.js";
export {
    localOverlayDirectory,
    openMountLocalOverlay,
    type SharedFsLocalOverlayOptions,
    type SharedFsMountLocalOverlay,
} from "./mount-local-overlay.js";
export {
    SHARED_FS_MOUNT_PROFILE_SCHEMA,
    SHARED_FS_MOUNT_PROFILE_SCHEMA_VERSION,
    createSharedFsMountProfileWriter,
    openSharedFsMountProfileFile,
    type SharedFsMountProfileDetailValue,
    type SharedFsMountProfileEvent,
    type SharedFsMountProfilePhase,
    type SharedFsMountProfileSink,
    type SharedFsMountProfileSource,
    type SharedFsMountProfileWriter,
    type SharedFsMountProfileWriterOptions,
    type SharedFsMountProfileWriterStats,
    type SharedFsWriteFileProfilePhase,
} from "./mount-profile.js";
export * from "./merkle-v1.js";
export * from "./merkle-file-version-v1.js";
export * from "./merkle-read-session-v1.js";

const directorySyncUnsupported = (error: unknown) => {
    const code = (error as { code?: string })?.code ?? "";
    // Windows does not consistently permit opening/fsyncing directories.
    // On POSIX, every failure (including a backend reporting that directory
    // fsync is unsupported) means the requested durability barrier was not
    // established and must fail closed.
    return (
        process.platform === "win32" &&
        [
            "EINVAL",
            "ENOTSUP",
            "ENOSYS",
            "EPERM",
            "EACCES",
            "EISDIR",
            "EBADF",
        ].includes(code)
    );
};
export * from "./native-mount.js";
export * from "./path.js";

/**
 * Re-export the Peerbit client so embedders (including the CLI) construct the
 * client from the same physical module graph as the filesystem program.
 * Hoisted installs can otherwise give the client and the program separate
 * copies of the same @peerbit/* versions, whose message classes fail identity
 * checks — peers then connect but never exchange replication info.
 */
export { Peerbit } from "peerbit";

export const SHARED_FS_EXPERIMENTAL = true;
export const DEFAULT_FILE_CHUNK_SIZE = 512 * 1024;
/** Distinct chunks per version; see writeFile. */
const MAX_FILE_VERSION_UNIQUE_CHUNKS = 8000;
/**
 * Parent ids per version or naming event. The indexer puts a list in one
 * statement of 4 variables per id, under SQLite's 32,766 (8,191 ids), so a
 * longer row fails after its log append. Writers never list more.
 */
const MAX_CAUSAL_PARENTS = 8000;

export type SharedFsMountWriteOutcome = "unchanged" | "created";
export type SharedFsMountOpenDescendant = { path: string; nodeId: string };
export type SharedFsMountNamespaceMutation =
    | {
          type: "remove";
          path: string;
          expectedNodeId: string;
          expectedKind: "file" | "directory";
      }
    | {
          type: "rename";
          from: string;
          to: string;
          expectedSourceNodeId: string;
          expectedDestinationNodeId: string | null;
          expectedDestinationParentNodeId: string;
          expectedOpenDescendants?: SharedFsMountOpenDescendant[];
      };
export type SharedFsMountNamespaceMutationResult =
    | {
          type: "removed";
          removedNodeId: string;
          removeEventId: string;
      }
    | {
          type: "renamed";
          sourceNodeId: string;
          replacedNodeId: string | null;
          destinationParentNodeId: string;
          moveEventId: string;
          replacementDeleteEventId: string | null;
      };
export type SharedFsMountReadSnapshot = {
    /** Fresh, mutable bytes whose whole-file hash was verified by the target. */
    bytes: Uint8Array;
    versionId: string;
    nodeId: string;
    contentHash: string;
    size: bigint;
};

/**
 * How `readFileWithVersion` treats a visible head it cannot verify.
 * - `"available"` (default, the `readFile()` behavior): fall back to the
 *   newest complete, hash-verified ancestor.
 * - `"exact"`: read only the visible head and fail with
 *   `SharedFsVersionUnavailableError` (`EIO`) instead of substituting, like
 *   exact-version mount reads.
 */
export type SharedFsReadMode = "available" | "exact";

export type SharedFsReadResult = SharedFsMountReadSnapshot & {
    /** The visible content head when the read resolved the path. */
    visibleVersionId: string;
    /** Every content head at that point; more than one is a content conflict. */
    headVersionIds: string[];
    /** `versionId` is an ancestor returned in place of the visible head. */
    substituted: boolean;
};

/**
 * How many chunk documents are appended / fetched concurrently for one file.
 * Keeps large files from serializing hundreds of sequential round trips while
 * bounding memory and outbound queue pressure.
 */
const CHUNK_IO_CONCURRENCY = 4;

/**
 * Bounded wait for a chunk that is not available locally (for example a
 * version whose metadata replicated before its content, or a peer that does
 * not replicate content).
 */
const REMOTE_CHUNK_FETCH_TIMEOUT_MS = 10_000;

/** Number of node ids per batched history query. */
const HEAD_QUERY_BATCH = 64;

/**
 * Ids per batched W1/W2 index query: an Or of primary-key matches for
 * presence, or of chunkRefs matches for fresh witnesses. Far below the
 * indexer's bound-variable ceiling; one query covers a 64 MiB file at the
 * default chunk size. W1 also works in slices of this size, putting each
 * slice before probing the next.
 */
const CHUNK_QUERY_BATCH = 128;

/**
 * Version rows read per fresh-witness round. A round that cannot prove it
 * read every matching row narrows its Or to the chunks still unwitnessed.
 */
const CHUNK_WITNESS_PAGE = 16;

/**
 * The fields arrival-time bookkeeping reads from an index row: its id and
 * the Context fields GC uses (arrival time, head, size). Without a shape
 * each row also selects and resolves the chunkRefs and causalRefs arrays
 * and every payload column, several times the memory and work.
 */
const ARRIVAL_ROW_SHAPE: Shape = {
    id: true,
    __context: { modified: true, head: true, size: true },
};

/** Parent versions a write offers as W1 base-witness candidates. */
const BASE_WITNESS_LIMIT = 8;

/** Index-row fields W1 presence and witness decisions read. */
const WITNESS_ROW_SHAPE = {
    id: true,
    kind: true,
    createdAt: true,
    chunkRefs: true,
} as const satisfies Shape;

/**
 * Directory conflict merge is an explicit repair operation, not an
 * unbounded recursive rewrite. Moving a direct directory child carries its
 * whole subtree, so these limits bound metadata fanout without bounding
 * descendant count.
 */
const DIRECTORY_MERGE_MAX_CANDIDATE_NODES = 12_000;
const DIRECTORY_MERGE_MAX_LIVE_CHILDREN = 4_096;
const DIRECTORY_MERGE_MAX_PARENT_REFS = 12_000;
const DIRECTORY_MERGE_MAX_NAMING_EVENTS_PER_NODE = 1_024;
const DIRECTORY_MERGE_MAX_NAMING_ROWS_PER_SCAN = 64_000;
const DIRECTORY_MERGE_MAX_TOTAL_NAMING_ROWS = 256_000;
const DIRECTORY_MERGE_MAX_ANCESTOR_DEPTH = 1_024;
const EXPECTED_NAMING_CONFLICT_MAX_STRING_CODE_UNITS = 4_096;
const EXPECTED_NAMING_CONFLICT_MAX_TOTAL_STRING_CODE_UNITS = 1_048_576;

/**
 * Disposal receipts are streamed in bounded groups so a multi-gigabyte
 * filesystem never materializes every chunk entry in memory at once. The
 * protocol still applies `minAcks` independently to every entry hash.
 */
const DISPOSAL_METADATA_BATCH_SIZE = 256;
const DISPOSAL_CHUNK_BATCH_SIZE = 16;
/** persistLocalWrites: bytes per batch (chunks carry the bytes). */
const LOCAL_WRITE_BATCH_BYTES = 8 * 1024 * 1024;
/** Membership changes that may give a waiting persistLocalWrites a leader. */
const REPLICATION_EVENTS = [
    "replicator:join",
    "replicator:mature",
    "replication:change",
] as const;
/** Node's setTimeout limit: a longer delay runs after 1 ms instead. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Garbage-collection defaults. Every window has a floor of hours by design;
 * the dangerous clock-skew direction (a fast GC clock) is bounded by the
 * smallest of these windows.
 */
const GC_DEFAULTS = {
    keepVersions: 10,
    retentionMs: 30 * DAY_MS,
    graceMs: 3 * DAY_MS,
    chunkGraceMs: 1 * DAY_MS,
    namingGraceMs: 14 * DAY_MS,
    settleMs: 5_000,
    minOrphanSpanMs: 60 * 60 * 1000,
    namingHeadStabilityMs: 60 * 60 * 1000,
    namingCompactionBatchLimit: 500,
} as const;

/**
 * Scheduled-GC defaults. Interval ticks jitter both ways so a fleet never
 * herds onto the same GC minute; follow-up runs (the executing half of the
 * two-run chunk/purge barrier) are anchored to the recording run's start
 * with positive-only jitter, so they can never fire before candidates
 * mature.
 */
const GC_SCHEDULE_DEFAULTS = {
    intervalMs: 6 * 60 * 60 * 1000,
    initialDelayMs: 5 * 60 * 1000,
    jitterRatio: 0.2,
    followUpSlackMs: 60_000,
    backoffBaseMs: 60_000,
    maxFollowUpGateRetries: 10,
} as const;

const GC_SCHEDULE_INTERVAL_FLOOR_MS = 15 * 60 * 1000;
const GC_SCHEDULE_INITIAL_DELAY_FLOOR_MS = 30_000;

/**
 * GcOptions a schedule may forward to its runs. Deliberately absent:
 * `dryRun` (the scheduler would spin forever deleting nothing), `nowMs` (a
 * frozen clock never matures ledger candidates), and
 * `chunkSweep: "immediate"` (bypasses the two-run barrier on autopilot).
 * Manual `collectGarbage` calls keep all three.
 */
const GC_SCHEDULED_RUN_OPTION_ALLOWLIST = [
    "retentionMs",
    "graceMs",
    "chunkGraceMs",
    "namingGraceMs",
    "keepVersions",
    "settleMs",
    "minOrphanSpanMs",
    "scope",
    "namingHeadStabilityMs",
    "namingCompactionBatchLimit",
] as const;

/**
 * First scheduled run: uniform over [initialDelayMs, initialDelayMs +
 * intervalMs / 4] so a fleet restarting together spreads its first runs
 * (and, one interval later, its follow-ups) instead of herding.
 */
export const computeGcFirstDelay = (
    initialDelayMs: number,
    intervalMs: number,
    rng: () => number
): number => initialDelayMs + rng() * (intervalMs / 4);

/**
 * Follow-up delay for the executing half of the two-run barrier. The ledger
 * accepts a candidate only after minOrphanSpanMs of wall time from the
 * recording run's start, so the delay is anchored there with positive-only
 * slack jitter: a follow-up can land late, never before maturity.
 */
export const computeGcFollowUpDelay = (
    recordingRunStartedMs: number,
    minOrphanSpanMs: number,
    nowMs: number,
    followUpSlackMs: number,
    rng: () => number
): number =>
    Math.max(0, recordingRunStartedMs + minOrphanSpanMs - nowMs) +
    followUpSlackMs * (1 + rng());

/**
 * Writers may skip re-putting a chunk only when a version referencing it is
 * younger than this horizon: such a witness version cannot be retired by any
 * peer for at least retentionMs − skipHorizonMs, so the chunk's refcount
 * stays above zero everywhere while the new version propagates.
 */
const DEFAULT_SKIP_HORIZON_MS = GC_DEFAULTS.retentionMs / 2;

/** TTL for in-process version pins taken by reads and versions(). */
const GC_PIN_TTL_MS = 60_000;

export type GcOptions = {
    /** Newest versions always kept per node. Default 10. */
    keepVersions?: number;
    /** Versions younger than this are always kept. Default 30 days. */
    retentionMs?: number;
    /** Nothing is retired unless causally superseded for this long. Default 3 days. */
    graceMs?: number;
    /**
     * Unreferenced chunks must be at least this old, and HEAL waits as long
     * after a version arrived before treating its missing chunks as damage.
     * Default 1 day.
     */
    chunkGraceMs?: number;
    /** Naming events compact only when every head is older. Default 14 days. */
    namingGraceMs?: number;
    /** Settle wait before re-validating the plan. Default 5 s. */
    settleMs?: number;
    /** Minimum span between recording and executing chunk/purge candidates. Default 1 h. */
    minOrphanSpanMs?: number;
    /**
     * Naming compaction proceeds once every head has been visible on this
     * replica for this long (local arrival, not author stamp). Default 1 h.
     */
    namingHeadStabilityMs?: number;
    /**
     * Upper bound on naming events retired per node per run; backlogs
     * drain over successive runs. Default 500.
     */
    namingCompactionBatchLimit?: number;
    /**
     * "ledger" (default): chunks and purges are recorded on one run and
     * executed on a later run after minOrphanSpanMs — the barrier that makes
     * a freshly-bootstrapped or long-offline runner collect nothing until
     * replication has settled. "immediate" collapses the barrier (tests /
     * operators who know the replica is warm; Guard D still backstops it).
     */
    chunkSweep?: "ledger" | "immediate";
    /** Restrict version/naming retirement to paths under this prefix. */
    scope?: string;
    /** Plan and report without mutating anything. */
    dryRun?: boolean;
    /** Injected clock for tests. */
    nowMs?: number;
};

export type GcScheduleOptions = {
    /** Default true; `gc: false` on open also disables the schedule. */
    schedule?: boolean;
    /** Cadence of scheduled runs. Default 6 h, floor 15 min. */
    intervalMs?: number;
    /**
     * Lower bound of the first-run delay after open. Default 5 min, floor
     * 30 s; the actual first delay spreads up to intervalMs/4 beyond it.
     */
    initialDelayMs?: number;
    /** Interval jitter, clamped to [0, 0.5]. Default 0.2. */
    jitterRatio?: number;
    /**
     * Options forwarded to every scheduled run. Restricted to retention
     * and pacing knobs; `dryRun`, `nowMs`, and `chunkSweep: "immediate"`
     * are stripped with a warning. Note that a `scope` here means
     * everything outside the scope never GCs on this schedule.
     */
    run?: GcOptions;
};

export type GcStatus = {
    /** True when this open has an armed schedule (full replica, not disabled). */
    scheduled: boolean;
    /** Earliest pending timer's target wall time, if any timer is armed. */
    nextRunAtMs?: number;
    consecutiveFailures: number;
    lastRun?: {
        atMs: number;
        trigger: "interval" | "follow-up";
        report: GcReport;
    };
};

export type GcReport = {
    dryRun: boolean;
    healedChunks: number;
    damagedNodeIds: string[];
    retiredVersions: number;
    compactedNamingEvents: number;
    purgedNodes: number;
    deletedChunks: number;
    reclaimedChunkBytes: bigint;
    chunkCandidatesRecorded: number;
    purgeCandidatesRecorded: number;
    conflictedNodes: number;
    cutRecoveries: number;
    /** Changeset manifests retired by local arrival age. */
    manifestsRetired: number;
    /** Own superseded snapshot segment blocks reclaimed this run. */
    segmentBlocksDeleted: number;
    reclaimedSegmentBytes: bigint;
    warnings: string[];
};

type GcLedger = {
    chunkCandidates: Record<string, { firstSeenMs: number }>;
    purgeCandidates: Record<
        string,
        { firstSeenMs: number; winnerEventId: string }
    >;
    lastRunMs: number;
};

type OpenReplicateOptions =
    | false
    | {
          factor?: number;
          limits?: {
              storage?: number;
              cpu?: number | { max: number; monitor?: unknown };
          };
      };

/**
 * Opt-in cold-join milestones. `atMs` is elapsed time since this open began;
 * both it and bootstrap phase durations use the filesystem's injected
 * `clock`, when provided (`readiness-session` durations do not). The callback
 * is diagnostic only: exceptions and rejected returns are ignored. It is
 * invoked inline but never awaited, so keep it lightweight.
 */
export type BootstrapTelemetryEvent =
    | {
          type: "open:start";
          atMs: number;
          addressOpen: boolean;
          mode: "auto" | "require" | "off";
      }
    | { type: "documents-open:start"; atMs: number }
    | {
          type: "documents-open:end";
          atMs: number;
          durationMs: number;
      }
    | { type: "manifest-discovery:start"; atMs: number }
    | {
          type: "manifest-discovery:end";
          atMs: number;
          durationMs: number;
          candidates: number;
          usable: number;
          trusted: number;
          invalid: number;
          stale: number;
          /** Remote peers the manifest query was sent to. */
          targets: number;
          /**
           * Zero-document manifests found (a creator's genesis, published
           * before anything was written). They install nothing, so they are
           * not counted in `candidates`.
           */
          zeroDocument: number;
          /**
           * `readiness`: the bootstrap cut ended discovery or the trust wait
           * because readiness proved the view first (the bootstrap then
           * falls back to a plain join). Counts are of what was examined:
           * all zero when discovery itself was cut.
           */
          aborted?: "readiness";
      }
    | {
          type: "segments-fetch:start";
          atMs: number;
          segments: number;
          documents: number;
          /** Expected encoded bytes from the signed manifest. */
          bytes: number;
      }
    | {
          type: "segments-fetch:end";
          atMs: number;
          durationMs: number;
          segments: number;
          documents: number;
          /** Encoded bytes actually fetched and verified. */
          bytes: number;
      }
    | {
          type: "overlay-install:start";
          atMs: number;
          documents: number;
      }
    | {
          type: "overlay-ready";
          atMs: number;
          /** Time spent validating and installing fetched segment documents. */
          durationMs: number;
          documents: number;
          pendingDocuments: number;
      }
    | {
          type: "pending-drained";
          atMs: number;
          /** Time from overlay readiness until all snapshot ids were covered. */
          durationMs: number;
      }
    | {
          type: "overlay-retired";
          atMs: number;
          verified: boolean;
          /** Present when retirement followed a verified pending drain. */
          sincePendingDrainedMs?: number;
      }
    | {
          type: "write-ready";
          atMs: number;
          /** Time since this filesystem open began. */
          durationMs: number;
          source: WriteReadinessSource;
          /**
           * Ready at open from this directory's earlier proof (a warm
           * reopen).
           */
          warm: boolean;
          /**
           * Peers counted at the decision: for `reconciled`, the persisted
           * proof (distinct contained peers, excluded and gap records; at
           * most 32 per array, as the proof keeps); for `operator`, the
           * readiness status at the flip; 0 for a creator and a warm reopen,
           * except a warm reopen requireFreshOnReopen gated, which counts
           * its freshness check at the flip.
           */
          contained: number;
          excluded: number;
          gaps: number;
      }
    /**
     * A peer of a fresh full join changed state or reason (design 7): one
     * event per changed peer per readiness evaluation; intermediate states
     * inside one evaluation are not reported. None after write readiness.
     */
    | {
          type: "readiness-peer";
          atMs: number;
          peer: string;
          state: PeerState;
          reason: PeerReason;
          /**
           * `excluded` only: what the peer's answer contradicted (at most
           * 200 characters).
           */
          detail?: string;
      }
    /**
     * Access-controlled stores, once after a `reconciled` or `operator`
     * flip: trusted writer keys (this peer's own excluded, at most 1024
     * checked) with no row attributed to them (`authorKey`) in this
     * replica's index.
     */
    | {
          type: "writers-unheard";
          atMs: number;
          count: number;
          /** Trusted writer keys other than this peer's. */
          trusted: number;
          /** More trusted keys existed than were checked. */
          truncated?: true;
      }
    /**
     * An awaitWriteReady() wait of a fresh full join ended on the caller's
     * timeout (design D14 A): what it still waited for.
     */
    | {
          type: "write-ready-timeout";
          atMs: number;
          /** The caller's timeout. */
          timeoutMs: number;
          state: ReadinessState;
          required: number;
          /** `readiness.silent.length`. */
          silent: number;
          /** Silent peers reachable and neither refused nor parked. */
          reachable: number;
          busy: number;
      }
    /**
     * A readiness session of a fresh full address-open contained one scope
     * of a peer: one event per peer, scope and session (qualification
     * sessions included), never deduplicated.
     */
    | ({ type: "readiness-session"; atMs: number } & ReadinessSessionRecord)
    /**
     * A warm full-replica open's freshness check changed state (M2): one
     * event per change of `bootstrapStatus().freshness.state`, with the
     * peers counted at that moment. `ms` once fresh (from the end of the
     * open); `requests` the check's OPEN, cells and list requests so far.
     */
    | {
          type: "freshness";
          atMs: number;
          state: FreshnessState;
          contained: number;
          excluded: number;
          gaps: number;
          unconfirmed: number;
          ms?: number;
          requests: number;
      }
    | {
          type: "fallback";
          atMs: number;
          reason: string;
          posture: "plain-join" | "unverified";
      }
    | { type: "aborted"; atMs: number; reason: string };

/**
 * Advisory SharedLog diagnostics emitted while the filesystem's Documents
 * program opens. Shared FS forwards only `sharedLog.open.*` phase spans and
 * `sharedLog.blocks.resolveProviders` spans. The latter may occur more than
 * once during one open.
 */
export type SharedFsOpenProfileEvent = Readonly<{
    name: `sharedLog.open.${string}` | "sharedLog.blocks.resolveProviders";
    component?: string;
    durationMs?: number;
    count?: number;
    entries?: number;
    symbols?: number;
    messages?: number;
    bytes?: number;
    targets?: number;
    cacheHit?: boolean;
    peer?: string;
    traceId?: string;
    syncId?: string;
    details?: Readonly<Record<string, string | number | boolean | undefined>>;
}>;

type SharedFsSyncProfileEvent = Omit<SharedFsOpenProfileEvent, "name"> & {
    name: string;
};

const isSharedFsOpenProfileEvent = (
    event: SharedFsSyncProfileEvent
): event is SharedFsOpenProfileEvent =>
    event.name.startsWith("sharedLog.open.") ||
    event.name === "sharedLog.blocks.resolveProviders";

const emitSharedFsOpenProfile = (
    callback: ((event: SharedFsOpenProfileEvent) => void) | undefined,
    event: SharedFsOpenProfileEvent
) => {
    try {
        const result = callback?.(event) as unknown;
        if (
            result &&
            typeof (result as PromiseLike<unknown>).then === "function"
        ) {
            void Promise.resolve(result).catch(() => {});
        }
    } catch {
        // Diagnostics must never influence open, replication, or safety.
    }
};

/** Caller assertion paired with blocks-service safety metadata for reclamation. */
export type BlockStoreAccess = "store-exclusive" | "shared" | "unknown";

export type SharedFsOpenArgs = {
    /**
     * Names this machine on what it writes. With the signing key it is
     * "this replica" for unchanged saves: a save of bytes this replica
     * already wrote is free (see the README's Conflicts). Defaults to
     * "unknown-machine", so devices that share one Peerbit identity (a
     * copied store directory, a reused key) must each pass a distinct
     * label, or each one's save of the other's bytes is a no-op.
     */
    machineLabel?: string;
    /**
     * Replication policy for the filesystem entries. Defaults to a full
     * replica (`{ factor: 1 }`) because every mount must be able to serve the
     * whole namespace from its local index. Use `false` for read-mostly peers
     * that should not store content; chunk reads then fall back to remote
     * fetches.
     */
    replicate?: OpenReplicateOptions;
    /**
     * Allow chunk reads to fetch content from remote peers when it is not
     * available locally. Enabled by default.
     */
    remoteChunkFetch?: boolean | { timeoutMs?: number };
    /** Injected clock (ms). Tests use this to control GC windows. */
    clock?: () => number;
    /**
     * Scheduled garbage collection. Default on for full replicas: runs
     * `collectGarbage` every 6 h (jittered) and chains the executing half
     * of the two-run chunk/purge barrier automatically once candidates
     * mature. `false` (or `{ schedule: false }`) disables; observers never
     * schedule. Manual `collectGarbage` calls are unaffected either way.
     */
    gc?: false | GcScheduleOptions;
    /**
     * Dedup-skip witness horizon: a chunk put may be skipped only when a
     * version younger than this references it. Smaller horizons enable
     * shorter GC retention (retention is clamped to horizon + grace) at the
     * cost of more re-puts. All writers of a filesystem should use the same
     * value. Default 15 days; floor 5 minutes.
     */
    dedupSkipHorizonMs?: number;
    /**
     * Cold-start bootstrap behavior when opening an existing filesystem
     * with an empty local store. "auto" (default): fetch and verify the
     * newest trusted snapshot, serve reads from it immediately, and
     * converge to a normal full replica in the background — falling back
     * silently to a plain join on any failure. "require" throws instead of
     * falling back. "off" (or false) keeps today's plain join.
     */
    bootstrap?: false | "auto" | BootstrapOptions;
    /**
     * Explicitly permit mutations before a fresh address-open has proven its
     * view (the readiness join, or assumeComplete()). This can manufacture
     * duplicate paths or overwrite from stale state; intended only for
     * explicit recovery workflows. It never persists a write-readiness proof.
     */
    allowPartialWrites?: boolean;
    /**
     * Proof-based write readiness of a fresh full address-open (README
     * "Write readiness on joins"). `requestTimeoutMs` (default 5000, from
     * 100 to 25000) is how long the join waits for a peer's answer to its
     * first request attempt; the second and third attempts wait twice and
     * four times as long. It also bounds the wait for sync to deliver rows
     * before the join asks for them directly, a wait that has to end within
     * a peer's 30 s session idle (hence the cap). A shorter value never
     * releases an unanswered peer sooner: one that never answers still
     * blocks after its last attempt, and a replicator with no sign of life
     * is asked for at least 5000 ms. The exception is a peer that left
     * before answering: it stops blocking when its attempt in flight ends.
     *
     * `requireFreshOnReopen` (default false): a warm reopen of a full
     * replica stays write-gated, with the resurrection guard armed on its
     * proven view, until its freshness check (README "Warm freshness")
     * contained the peers it sees, then turns writable with the source it
     * persisted. Offline it stays gated; assumeComplete() releases it as
     * `operator`. It changes nothing for other opens, and is refused with
     * allowPartialWrites.
     */
    writeReadiness?: {
        requestTimeoutMs?: number;
        requireFreshOnReopen?: boolean;
    };
    /**
     * Caller assertion for the physical block store. Snapshot segment deletion
     * additionally requires the blocks service to report
     * `localStoreSafety.referenceDomain: "caller-exclusive"`; this option alone
     * never authorizes deletion. `shared` and the default `unknown` keep
     * snapshot publication available but disable physical reclamation.
     */
    blockStoreAccess?: BlockStoreAccess;
    /** Snapshot publication policy for trusted full replicas. */
    snapshot?: SnapshotPublishOptions;
};

/** Options passed only by openSharedFs; never part of the public wire format. */
type SharedFsInternalOpenArgs = SharedFsOpenArgs & {
    /** Distinguishes a new program from opening an existing address. */
    addressOpen?: boolean;
    /** openSharedFs-only callback; never serialized into the program. */
    bootstrapTelemetry?: (event: BootstrapTelemetryEvent) => void;
    /** openSharedFs-only callback; never serialized into the program. */
    openProfileTelemetry?: (event: SharedFsOpenProfileEvent) => void;
    /**
     * When a warm full-replica open starts its freshness check
     * (`FRESHNESS_START` by default). The CLI's one-shot commands pass
     * `on-demand` (M2 O15): a short run then checks only if a peer asks it.
     * No public option; `requireFreshOnReopen` always starts at once.
     */
    freshnessStart?: FreshnessStart;
};

export type BootstrapOptions = {
    mode?: "auto" | "require" | "off";
    /** Reject snapshots older than this (default 2h). */
    maxSnapshotAgeMs?: number;
    /**
     * How long to look for manifest candidates, and then how long to wait
     * for their signers to become trusted (default 5s each). Discovery ends
     * early once every peer asked has answered, or once a usable snapshot
     * has arrived and every peer visible as running the filesystem has
     * answered. Otherwise it waits this long, for example when nobody runs
     * the filesystem yet, or when a connected peer that does not run it
     * (such as a bootstrap relay) never answers. In mode "auto" a fresh
     * full join also stops looking once write readiness has contained every
     * peer it must (a snapshot can then add nothing) and falls back to a
     * plain join, unless an overlay is already installed.
     */
    discoveryTimeoutMs?: number;
    segmentFetchConcurrency?: number;
    /**
     * How long the read-through overlay may wait for per-document
     * convergence before retiring unverified (default 15min).
     */
    retirementTimeoutMs?: number;
};

export type SnapshotPublishOptions = {
    /** Periodic publication interval for trusted full replicas (default 30min). */
    publishIntervalMs?: number;
    /** Skip a scheduled publication when fewer documents changed (default 50). */
    minChangesBetween?: number;
    /**
     * Disable automatic publication (snapshotWrite() stays available),
     * including a creator's genesis manifest: bootstrap discovery of a
     * never-written filesystem then finds no manifest. Write readiness does
     * not depend on it.
     */
    disabled?: boolean;
    /**
     * Reclaim this author's own superseded snapshot segment blocks after a
     * grace period (default 3 h; floor bootstrap maxSnapshotAgeMs, since a
     * joiner may still be fetching a manifest up to that old — the cap must
     * be fleet-consistent or a joiner with a larger one can select a
     * manifest whose segments were already reaped and fall back to log
     * replication). Physical deletion additionally requires both
     * `blockStoreAccess: "store-exclusive"` and blocks-service metadata with
     * `referenceDomain: "caller-exclusive"`. Unsafe or absent metadata disables
     * implicit reclamation and makes an explicit reclaim object fail. `false`
     * disables reclamation entirely.
     */
    segmentReclaim?: false | { graceMs?: number };
};

export type BootstrapPhase =
    | "off"
    | "fetching"
    | "overlay-active"
    | "converged"
    | "unverified";

/**
 * What made a full replica writable, as the sidecar records it: a creating
 * open (`creator`), the readiness proof of a fresh join (`reconciled`,
 * persisted with the proof), or assumeComplete() (`operator`).
 */
type WriteReadinessSource = "creator" | "reconciled" | "operator";

/** The peers a `write-ready` telemetry event counts at the decision. */
type WriteReadyCounts = { contained: number; excluded: number; gaps: number };

/** Trusted keys `writers-unheard` checks at most. */
const WRITERS_UNHEARD_MAX = 1024;

export type BootstrapStatus = {
    phase: BootstrapPhase;
    /**
     * True only after the accepted snapshot's document ids were covered before
     * overlay retirement. This is not a global network-frontier proof. It stays
     * false for bootstrap-disabled/off views, for an unverified posture that a
     * readiness proof ended, and for a quiescence-based recovery from one.
     */
    snapshotCoverageVerified: boolean;
    /**
     * False on a fresh full address-open until its readiness join proved
     * its view (design 2.2), or until assumeComplete(). Mutations fail with
     * SharedFsWritePendingError while this is false.
     */
    writeReady?: boolean;
    /** True when writeReady comes from the explicit unsafe override. */
    partialWriteOverride?: boolean;
    /**
     * Durable provenance for a ready full replica, when recorded: `creator`
     * for a creating open, `reconciled` after the readiness proof (persisted
     * with it), `operator` after assumeComplete().
     */
    writeReadinessSource?: WriteReadinessSource;
    /**
     * Which peers a fresh full address-open waits for and why (design
     * section 7), while and after it joins. Undefined when this open runs
     * no join: a creator, a proven warm reopen, an observer or partial
     * replica, allowPartialWrites, and after close.
     */
    readiness?: ReadinessStatus;
    /**
     * A warm full-replica open's freshness check (README "Warm
     * freshness"): whether this reopen has contained the peers it sees
     * since its proof. `off` on a warm reopen under allowPartialWrites (no
     * check runs); undefined on every other open and after close.
     */
    freshness?: FreshnessStatus;
    manifest?: {
        authorKey: string;
        snapshotSeq: bigint;
        createdAtWallMs: bigint;
        ageMs: number;
        docs: bigint;
    };
    /** Snapshot documents not yet covered by arrival/removal/supersession. */
    pendingDocs: number;
    guardArmed: boolean;
    /** Why the last bootstrap fell back to a plain join, when it did. */
    lastFailure?: string;
};

export type AwaitWriteReadyOptions = {
    /**
     * Reject with ETIMEDOUT if readiness is not reached in this many ms:
     * more than 0 and at most 2147483647 (Node's timer limit), else EINVAL.
     */
    timeout?: number;
    /** Abort only this wait; it does not change filesystem state. */
    signal?: AbortSignal;
    /**
     * Called with the readiness snapshot (bootstrapStatus().readiness) when
     * the wait starts and on every `readiness:progress` event until the
     * wait settles, never after. Only while this open runs a readiness join
     * and is not writable yet; a creator, a warm reopen, an observer and
     * allowPartialWrites never call it. Diagnostic: a throw is ignored.
     */
    onProgress?: (readiness: ReadinessStatus) => void;
};

export type SnapshotWriteResult = {
    snapshotSeq: bigint;
    createdAtWallMs: bigint;
    nodes: bigint;
    docs: bigint;
    bytes: bigint;
    segments: number;
    manifestId: string;
};

export type PrepareForDisposalOptions = {
    /**
     * Distinct current capable remote leaders required for EVERY fenced
     * entry. This does not increase the filesystem's replication degree.
     */
    minAcks: number;
    /**
     * Optional overall deadline for the whole barrier. When omitted, each
     * bounded receipt group uses Peerbit's size-aware default deadline.
     */
    timeout?: number;
    signal?: AbortSignal;
};

export type PrepareForDisposalResult = {
    /** Each captured entry reached quorum. Verify offline recovery separately before deleting the source. */
    safeToDispose: true;
    guarantee: "persisted-per-entry";
    minAcksPerEntry: number;
    /** Empty is a vacuous success and does not prove any remote peer was present. */
    empty: boolean;
    entries: {
        chunks: number;
        versions: number;
        naming: number;
        /** Live grants and revocation tombstones from the trust log. */
        trust: number;
    };
    entryCount: number;
    receiptBatches: number;
};

type DisposalEntryRef = {
    id: string;
    hash: string;
};

type DisposalClosure = {
    chunks: DisposalEntryRef[];
    versions: DisposalEntryRef[];
    naming: DisposalEntryRef[];
    trust: DisposalEntryRef[];
};

/** Ownership token for work admitted during one open lifecycle. */
type MaintenanceContext = {
    generation: number;
    signal: AbortSignal;
};

/** Non-cancellable ownership for a public mutation admitted before close. */
type ForegroundMutationContext = {
    generation: number;
    owner: Set<Promise<unknown>>;
    criticalTail: Promise<void>;
    settleCriticalTail: () => void;
    criticalTailEntered: boolean;
};

/**
 * The disposal barrier did not complete. Retrying the BARRIER after fixing
 * connectivity/capacity is safe because it appends no logical filesystem
 * mutation; the source machine must remain available until a later attempt
 * returns `safeToDispose: true`.
 */
export class PrepareForDisposalError extends Error {
    readonly safeToDispose = false;
    readonly retrySafe = true;

    constructor(
        readonly cause: unknown,
        /**
         * Conservative lower bound: entries in receipt batches that fully
         * settled before the failing batch began.
         */
        readonly confirmedEntries: number
    ) {
        super(
            `Shared filesystem disposal barrier failed after confirming ${confirmedEntries} entr${
                confirmedEntries === 1 ? "y" : "ies"
            } in completed receipt batches; keep the source machine: ${
                cause instanceof Error ? cause.message : String(cause)
            }`
        );
        this.name = "PrepareForDisposalError";
    }
}

/** An entry written here with no remote receipt; its path when known. */
export type UnacknowledgedWrite = { id: string; path?: string };

/** persistLocalWrites gave up or failed; the writes stay committed here. */
export class PersistLocalWritesError extends Error {
    constructor(
        readonly cause: unknown,
        readonly unacknowledged: UnacknowledgedWrite[]
    ) {
        super(
            `${unacknowledged.length} local writes have no remote receipt: ${
                cause instanceof Error ? cause.message : String(cause)
            }`
        );
        this.name = "PersistLocalWritesError";
    }
}

/**
 * Thrown by whole-store conflict/changeset queries while a bootstrap
 * overlay is active: those scans bypass the overlay's read points and
 * would otherwise report a different world than the tree view. Pass
 * `{ allowPartial: true }` to accept partial-index results.
 */
export class BootstrapPendingError extends Error {
    constructor(operation: string) {
        super(
            `${operation} is unavailable while the cold-start bootstrap overlay is active; pass { allowPartial: true } for partial-index results or await bootstrap convergence`
        );
    }
}

export type OpenSharedFsOptions = SharedFsOpenArgs & {
    peerbit: Peerbit;
    address?: string | unknown;
    id?: Uint8Array;
    directory?: string;
    rootKey?: PublicSignKey;
    /**
     * Sealed ingest-tier artifact-ignore directory names for NEWLY
     * CREATED filesystems (immutable once created; ignored when opening
     * an existing address). Defaults to DEFAULT_SEALED_IGNORED_NAMES.
     */
    sealedIgnoredNames?: string[];
    /**
     * Tier 1 artifact-ignore policy for this open handle. When set, the
     * returned handle enforces writes (reject mode) and filters views;
     * the shared store itself never consults these rules.
     */
    ignore?: IgnorePolicy;
    /** Optional inline, non-awaited cold-join timing and phase diagnostics. */
    telemetry?: {
        bootstrap?: (event: BootstrapTelemetryEvent) => void;
        /**
         * SharedLog open spans and provider-resolution spans. The callback is
         * released when Documents.open settles and is never retained for
         * steady-state synchronization.
         */
        openProfile?: (event: SharedFsOpenProfileEvent) => void;
    };
};

export type SharedFsEntryInfo = {
    path: string;
    nodeId: string;
    /** Node id of the directory holding this entry; absent for the root. */
    parentId?: string;
    name: string;
    kind: "directory" | "file";
    size: bigint;
    updatedAt: bigint;
    authorKey: string;
    machineLabel: string;
    conflict: boolean;
    /** Visible head version id for files. */
    versionId?: string;
    /**
     * All current head version ids for files. Heads holding the same bytes
     * are not a conflict; see `conflict`.
     */
    headVersionIds?: string[];
    /** Content hash of the visible head version for files. */
    contentHash?: string;
    /**
     * SHARED_FS_MODE of the visible head version for files. A symlink keeps
     * kind "file"; its content bytes are the target. For files `updatedAt`
     * is the visible version's mtime.
     */
    mode?: number;
    /**
     * True when this node's naming has unresolved concurrent assertions
     * (multiple naming heads) or the path slot has shadowed claimants.
     */
    namingConflict?: boolean;
    /**
     * Set by the artifact-ignore layer: this entry exists in the SHARED
     * store although the effective local policy ignores its path (written
     * by a peer without the rule, or before the rule existed).
     */
    ignoredLeak?: boolean;
};

/** One naming event that entered or left this replica's local index. */
export type SharedFsNamespaceNamingChange = {
    /** Naming event id. */
    id: string;
    nodeId: string;
    parentId: string;
    name: string;
    deleted: boolean;
    /** The event left the local index (GC compaction or a replicated delete). */
    removed: boolean;
    /**
     * The event supersedes earlier naming events of its node: a move, rename
     * or delete rather than the node's first placement.
     */
    supersedes: boolean;
    /**
     * Whether the event is (for a removal: was) a naming head of its node.
     * Undefined when this replica had no warm naming rows for the node, so
     * the effect on the node's visible placement is unknown.
     */
    head?: boolean;
};

/** A slot a node's visible placement left or took. */
export type SharedFsNamespacePlacement = { parentId: string; name: string };

/**
 * A node's winning placement changed: `from` is the slot its winner left
 * and `to` the slot it took; each is absent when the winner was or is
 * deleted (or unknown).
 */
export type SharedFsNamespaceMove = {
    nodeId: string;
    from?: SharedFsNamespacePlacement;
    to?: SharedFsNamespacePlacement;
};

/**
 * One batch of namespace-relevant local index changes, delivered by
 * `onNamespaceChange` synchronously after the read caches applied them.
 * Every item is a possible change of some directory's visible names; items
 * may over-report, but a visible change is never left out.
 */
export type SharedFsNamespaceChange = {
    naming: SharedFsNamespaceNamingChange[];
    /**
     * Winner changes of nodes whose naming rows this replica knew, including
     * slots no item names: the directory a hidden slot winner moved out of,
     * or a placement a removed head re-exposes.
     */
    moves: SharedFsNamespaceMove[];
    /**
     * File nodes that may have just become visible because their first
     * content arrived after their naming: `parentIds` are the directories of
     * the node's non-deleted naming heads.
     */
    firstContent: { nodeId: string; parentIds: string[] }[];
    /**
     * File nodes whose last content version may have left the local index,
     * which hides them until content returns.
     */
    contentLost: string[];
    /**
     * Content heads may have forked or merged, or a version landed on a
     * deleted node (a delete-vs-edit), so conflicts may have changed.
     */
    versionForkOrMerge: boolean;
    /**
     * The whole view may have changed without per-document traffic: a
     * bootstrap overlay switch or retirement, a reopen, or an ignore-rules
     * change on an artifact-ignore handle.
     */
    reset: boolean;
};

export type SharedFsVersionInfo = {
    id: string;
    nodeId: string;
    path: string;
    size: bigint;
    contentHash?: string;
    mode: number;
    mtime: bigint;
    parentVersionIds: string[];
    createdAt: bigint;
    authorKey: string;
    machineLabel: string;
    head: boolean;
};

export type SharedFsConflict = {
    path: string;
    nodeId: string;
    versions: SharedFsVersionInfo[];
};

export type SharedFsNamingConflict = {
    type: "multi-head" | "duplicate-name" | "delete-vs-edit" | "unreachable";
    /** Node the conflict is on (for duplicate-name: the visible winner). */
    nodeId: string;
    /** Best-effort path (former path for deleted/unreachable nodes). */
    path: string;
    /** For duplicate-name: shadowed claimant node ids (losers). */
    shadowedNodeIds?: string[];
    /** Naming head event ids involved. */
    eventIds: string[];
    /** For delete-vs-edit: content versions the delete did not observe. */
    recoverableVersionIds?: string[];
    /**
     * For unreachable: the node's winning parent, which is missing, deleted
     * or unreachable itself (or on the cycle the node is on).
     */
    parentId?: string;
};

/**
 * A node wherever, or whether, it is named, as a mount's conflict tree
 * shows it (see SharedFileSystem.nodeForMount): its entry as stat() gives
 * one at its best-effort `path`, and what makes it a conflict.
 */
export type SharedFsMountNode = SharedFsEntryInfo & {
    /** When its winning naming event was made. */
    namedAt: bigint;
    /** Its winning naming event deletes it. */
    deleted: boolean;
    /** Its naming has concurrent heads. */
    multiHead: boolean;
    /** Live, but another claimant of its name wins (duplicate-name). */
    shadowed: boolean;
    /**
     * Live, but its parents do not reach "/": "top" when its own parent is
     * missing or deleted, or when it is on a move cycle and has the
     * cycle's least id; "below" otherwise.
     */
    unreachable?: "top" | "below";
    /** For a file: its heads grouped by bytes, in visible order. */
    contents: SharedFsMountContent[];
};

/** One of a file's distinct contents (see SharedFsMountNode). */
export type SharedFsMountContent = {
    /** The first head holding these bytes. */
    version: SharedFsVersionInfo;
    /**
     * Who wrote these bytes and when: of the versions reached from the
     * heads holding them through parents holding them too (a chmod, a
     * touch or a recorded copy keeps them), the oldest.
     */
    writer: Pick<
        SharedFsVersionInfo,
        "authorKey" | "machineLabel" | "createdAt"
    >;
    /** For a deleted file: its delete observed not every head holding them. */
    unobserved: boolean;
};

export type ResolveNamingAction =
    | { type: "keep" }
    | { type: "restore" }
    | { type: "delete" }
    | { type: "move"; to: string }
    /**
     * Merge one shadowed directory claimant into the visible directory at
     * the same slot. Every observed live direct child is reparented without
     * changing its node id, then the source directory is tombstoned.
     * `expectedConflicts` is mandatory for this action.
     */
    | { type: "merge-directory" };

export type MergeDirectoryResolutionResult = {
    type: "directory-merged";
    sourceNodeId: string;
    targetNodeId: string;
    /** Direct child node ids reparented by this observed-view operation. */
    movedNodeIds: string[];
    /** Naming events in publication order; the source tombstone is last. */
    eventIds: string[];
};

export type ResolveNamingConflictOptions = {
    /**
     * Exact conflict records present in the local view the caller acted on.
     * Resolution fails retryably unless the complete set of conflicts still
     * involving the target node matches this view. This additionally catches
     * topology changes on other duplicate-name claimants whose target-node
     * heads did not change.
     */
    expectedConflicts?: SharedFsNamingConflict[];
};

export type WriteFileOptions = {
    /**
     * Allows callers that observed an older base to publish a concurrent version.
     * Normal writes should leave this undefined so the current visible heads are
     * used as parents.
     */
    baseVersionIds?: string[];
    /**
     * Compare-and-set guard for path-bound writers such as native mounts.
     * A string requires the path to still resolve to that exact file node;
     * null requires it to remain absent. A mismatch throws
     * SharedFsExpectedNodeMismatchError with code EAGAIN before the replacement
     * node can be edited. A null-guarded create whose parent disappears,
     * becomes a file, or fails an explicit parent-node guard throws
     * SharedFsCreateParentMismatchError. Ordinary API writes should leave this
     * undefined to retain local-first conflict behavior.
     */
    expectedNodeId?: string | null;
    /**
     * Parent-directory identity guard for an initially absent nested create.
     * Valid only with `expectedNodeId: null`. When omitted, root creates and
     * nested creates that do not bind a parent directory are not parent-guarded.
     */
    expectedParentNodeId?: string;
    /**
     * Exact content-head ids observed by a native-mount writable open.
     * SharedFileSystem may return the existing visible version only when this
     * complete set, the explicit singleton base, the node guard, and its own
     * hash of `source` all still match. A head mismatch publishes against the
     * explicit base instead of rejecting the write. This is an internal mount
     * capability input; callers must never supply or trust a content hash.
     */
    noOpIfHeadVersionIds?: string[];
    /**
     * Defaults to the best-ranked parent's mode (0o100644 for a new file).
     * A symlink must pass SHARED_FS_MODE.symlink explicitly: its bytes are
     * the target (1-1023 bytes of UTF-8 without NUL), and a node can never
     * change between symlink and regular file, nor build on a base version
     * of the other type (EINVAL).
     */
    mode?: SharedFsFileMode;
    /**
     * Modification time in ms (a safe integer >= 0). Defaults to the
     * best-ranked parent's mtime when the bytes are unchanged, otherwise to
     * the write time.
     */
    mtime?: number;
    /**
     * @internal Set only by a native-mount commit (with
     * `noOpIfHeadVersionIds`): `mtime` is the time of the last write or
     * truncate, not one a utimens set. Such a save of the bytes and mode the
     * open file showed changes nothing but that clock, so it is recorded as
     * a copy (see writeFile) whoever wrote the bytes.
     */
    mtimeFromWrite?: boolean;
    chunkSize?: number;
    /**
     * "verify" (default): dedup-skip a chunk only when a fresh witness
     * version references it, and re-verify presence after the version lands.
     * "off": always re-put every chunk (partition-proof mode).
     */
    dedup?: "verify" | "off";
    /**
     * @internal Diagnostic opt-in set only by a profiled mount backend: emit
     * sequential `writeFile.*` sub-phase records to this sink, joined to the
     * backend's `mount.target.writeFile` record by `writeId`. Report-only; it
     * never changes the write. Absent (the default), the write path does not
     * read a clock.
     */
    mountProfile?: SharedFsWriteFileProfileHook;
};

export type SharedFsWriteFileResult = SharedFsVersionInfo & {
    /** Present only when the write supplied `noOpIfHeadVersionIds`. */
    mountWriteOutcome?: SharedFsMountWriteOutcome;
};

export type WriteBatchEntry =
    | {
          path: string;
          content: Uint8Array | string;
          chunkSize?: number;
      }
    /**
     * File-only: deleting a directory throws EISDIR (use rmdir/rm), and a
     * path that does not resolve to a file is a no-op (idempotent deletes).
     */
    | { path: string; delete: true };

export type WriteBatchOptions = {
    /**
     * Identity (1-256 chars) recorded on every version and naming event
     * this batch applies; queryable afterwards via versionsByChangeset.
     * Generated when omitted. Reusing an id — in later batches, or from
     * another peer — appends to the same logical changeset: the identity is
     * advisory attribution among trusted writers, not authenticated, so
     * callers that need their own writes only must filter the returned
     * versions by authorKey.
     */
    changesetId?: string;
    dedup?: "verify" | "off";
    /**
     * Artifact-ignore behavior for batch entries (consumed by the ignore
     * layer): "reject" (default) fails the whole batch on the first
     * ignored entry; "skip" drops ignored entries and reports them in
     * WriteBatchResult.skipped.
     */
    onIgnored?: "reject" | "skip";
    /**
     * Publish a changeset manifest recording this batch's exact membership
     * (committed AFTER every member document), enabling awaitChangeset /
     * changesetStatus / watchChangesets on every replica. Default false.
     */
    manifest?: boolean;
};

export type WriteBatchResult = {
    changesetId: string;
    /**
     * Present iff options.manifest: the admitted manifest and its member
     * count. memberCount === 0 means the batch required no propagation
     * (the barrier completes immediately everywhere); it certifies only
     * that, never prior batches' propagation.
     */
    manifest?: { manifestId: string; memberCount: number };
    /**
     * Entries dropped by the artifact-ignore layer under
     * `onIgnored: "skip"` — explicit, never conflated with the undefined
     * no-op slots in `results`.
     */
    skipped?: { index: number; path: string; rule?: string }[];
    /**
     * Per input entry, in order: the resulting version info for writes, or
     * undefined for an applied delete, a delete whose path resolved to
     * nothing, and a no-op write over unchanged content. Entries reflect
     * the pre-commit snapshot: under concurrent writes to the same nodes,
     * head:true is best-effort — conflicts surface via versions() and
     * namingConflicts().
     */
    results: (SharedFsVersionInfo | undefined)[];
};

export type SharedFsErrorCode =
    | "ERR_GC_PHASE"
    | "EAGAIN"
    | "ENOENT"
    | "EEXIST"
    | "EISDIR"
    | "ENOTDIR"
    | "ENOTEMPTY"
    | "EINVAL"
    | "EIO"
    /** A name is over MAX_NAME_BYTES bytes of UTF-8. */
    | "ENAMETOOLONG"
    /** A file needs more than MAX_FILE_VERSION_CHUNKS chunks. */
    | "EFBIG"
    /** The path is artifact-ignored by the effective policy. */
    | "EIGNORED"
    /** The operation crosses an artifact-ignore boundary. */
    | "EXDEV"
    /** A watch subscription's materialized view exceeded its node budget. */
    | "EWATCHLIMIT"
    /** An awaited operation exceeded its timeout. */
    | "ETIMEDOUT"
    /** The store closed while an awaited operation was pending. */
    | "ECLOSED";

/**
 * Typed filesystem error so adapters can map failures to POSIX errno values
 * instead of collapsing everything into EIO.
 */
export class SharedFsError extends Error {
    constructor(
        readonly code: SharedFsErrorCode,
        message: string
    ) {
        super(message);
        this.name = "SharedFsError";
    }
}

const localBlockStoreSafety = (node: unknown): BlockStoreSafety =>
    (
        node as {
            services?: { blocks?: { localStoreSafety?: BlockStoreSafety } };
        }
    )?.services?.blocks?.localStoreSafety ?? UNKNOWN_BLOCK_STORE_SAFETY;

/**
 * `writeReadiness.requestTimeoutMs` bounds; the cap keeps a sync-wait
 * window inside the responder's session idle (`REQUEST_TIMEOUT_MAX_MS`).
 */
const WRITE_READINESS_REQUEST_TIMEOUT_MIN_MS = 100;

const validateWriteReadiness = (args: SharedFsOpenArgs | undefined) => {
    const requestTimeoutMs: unknown = args?.writeReadiness?.requestTimeoutMs;
    if (
        requestTimeoutMs !== undefined &&
        (typeof requestTimeoutMs !== "number" ||
            !Number.isFinite(requestTimeoutMs) ||
            requestTimeoutMs < WRITE_READINESS_REQUEST_TIMEOUT_MIN_MS ||
            requestTimeoutMs > REQUEST_TIMEOUT_MAX_MS)
    ) {
        throw new SharedFsError(
            "EINVAL",
            `writeReadiness.requestTimeoutMs must be a number of milliseconds from ${WRITE_READINESS_REQUEST_TIMEOUT_MIN_MS} to ${REQUEST_TIMEOUT_MAX_MS}`
        );
    }
    const requireFreshOnReopen: unknown =
        args?.writeReadiness?.requireFreshOnReopen;
    if (
        requireFreshOnReopen !== undefined &&
        typeof requireFreshOnReopen !== "boolean"
    ) {
        throw new SharedFsError(
            "EINVAL",
            "writeReadiness.requireFreshOnReopen must be a boolean"
        );
    }
    // The override is writable at once and never runs the check, so the
    // two would contradict each other silently.
    if (requireFreshOnReopen === true && args?.allowPartialWrites === true) {
        throw new SharedFsError(
            "EINVAL",
            "writeReadiness.requireFreshOnReopen cannot be combined with allowPartialWrites"
        );
    }
};

const validateBlockStoreAccess = (
    args: SharedFsOpenArgs | undefined,
    safety: BlockStoreSafety
): BlockStoreAccess => {
    const access = args?.blockStoreAccess ?? "unknown";
    if (
        access !== "store-exclusive" &&
        access !== "shared" &&
        access !== "unknown"
    ) {
        throw new SharedFsError(
            "EINVAL",
            `invalid blockStoreAccess ${String(access)}; expected "store-exclusive", "shared", or "unknown"`
        );
    }
    if (
        args?.snapshot?.segmentReclaim !== undefined &&
        args.snapshot.segmentReclaim !== false &&
        access !== "store-exclusive"
    ) {
        throw new SharedFsError(
            "EINVAL",
            'snapshot.segmentReclaim requires blockStoreAccess: "store-exclusive"; shared or unknown block stores cannot safely delete snapshot segments. Use snapshot.segmentReclaim: false or assert that this open is the sole owner, publisher, and reaper of every snapshot segment it may delete across all active or inactive program instances and processes for its full lifetime.'
        );
    }
    if (
        args?.snapshot?.segmentReclaim !== undefined &&
        args.snapshot.segmentReclaim !== false &&
        safety.referenceDomain !== "caller-exclusive"
    ) {
        throw new SharedFsError(
            "EINVAL",
            `snapshot.segmentReclaim requires peer.services.blocks.localStoreSafety.referenceDomain: "caller-exclusive"; received ${JSON.stringify(safety.referenceDomain)}. blockStoreAccess: "store-exclusive" is only a caller assertion and cannot make a shared, block-service, or unknown physical namespace safe to delete from.`
        );
    }
    return access;
};

export type SharedFsExpectedNodeMismatchCheckpoint =
    | "initial"
    | "no-op"
    | "base-version"
    | "before-version"
    | "before-naming"
    | "after-version";

/**
 * Atomic compare-and-set failure for `WriteFileOptions.expectedNodeId`.
 * Consumers may distinguish this from unrelated retryable EAGAIN failures
 * without a racy follow-up namespace lookup.
 */
export class SharedFsExpectedNodeMismatchError extends SharedFsError {
    constructor(
        readonly path: string,
        readonly expectedNodeId: string | null,
        readonly actualNodeId: string | null,
        readonly checkpoint: SharedFsExpectedNodeMismatchCheckpoint,
        message = `Path changed while writing ${path}; expected ${expectedNodeId ?? "an absent path"}, found ${actualNodeId ?? "an absent path"}`
    ) {
        super("EAGAIN", message);
        this.name = "SharedFsExpectedNodeMismatchError";
    }
}

export type SharedFsNamespaceMismatchOperation = "remove" | "rename";
export type SharedFsNamespaceMismatchRole =
    | "source"
    | "destination"
    | "destination-parent"
    | "open-descendant";
export type SharedFsNamespaceMismatchCheckpoint = "initial" | "before-append";

/** A guarded mount namespace compare-and-set observed a different binding. */
export class SharedFsExpectedNamespaceMismatchError extends SharedFsError {
    constructor(
        readonly operation: SharedFsNamespaceMismatchOperation,
        readonly role: SharedFsNamespaceMismatchRole,
        readonly path: string,
        readonly expectedNodeId: string | null,
        readonly actualNodeId: string | null,
        readonly checkpoint: SharedFsNamespaceMismatchCheckpoint,
        message = `${operation} namespace changed at ${path} (${role}); expected ${expectedNodeId ?? "an absent path"}, found ${actualNodeId ?? "an absent path"}`
    ) {
        super("EAGAIN", message);
        this.name = "SharedFsExpectedNamespaceMismatchError";
    }
}

/** A naming-conflict resolution observed a newer target-node head. */
export class SharedFsExpectedNamingConflictMismatchError extends SharedFsError {
    readonly retryable = true;
    readonly retrySafe = true;
    readonly expectedEventIds: string[];

    constructor(
        readonly nodeId: string,
        readonly expectedConflicts: SharedFsNamingConflict[],
        readonly actualConflicts: SharedFsNamingConflict[],
        readonly actualHeadEventIds: string[],
        message = `Naming conflict changed for ${nodeId}; inspect namingConflicts() and retry with the new conflict view`
    ) {
        super("EAGAIN", message);
        this.name = "SharedFsExpectedNamingConflictMismatchError";
        this.expectedEventIds = [
            ...new Set(
                expectedConflicts.flatMap((conflict) => conflict.eventIds)
            ),
        ].sort();
    }
}

/**
 * A create guarded by `expectedNodeId: null` reached its naming fence after
 * its parent disappeared, became a file, or was replaced by a different
 * directory node. This is terminal for that create; retrying it after a later
 * parent repair would resurrect stale buffered data.
 */
export class SharedFsCreateParentMismatchError extends SharedFsError {
    readonly mismatchCode: "EAGAIN" | "ENOENT" | "ENOTDIR";

    constructor(
        readonly path: string,
        readonly parentPath: string,
        code: "EAGAIN" | "ENOENT" | "ENOTDIR",
        message: string,
        readonly expectedParentNodeId?: string,
        readonly actualParentNodeId?: string | null
    ) {
        super(code, message);
        this.mismatchCode = code;
        this.name = "SharedFsCreateParentMismatchError";
    }
}

/**
 * An address-open has not established a trustworthy initial namespace yet.
 * The attempted mutation made no change and is safe to retry after
 * awaitWriteReady() resolves.
 */
export class SharedFsWritePendingError extends SharedFsError {
    readonly retryable = true;
    readonly retrySafe = true;

    constructor(operation: string, phase: BootstrapPhase) {
        super(
            "EAGAIN",
            `${operation} is unavailable until this address-open has a settled initial view (bootstrap phase: ${phase}); await write readiness and retry`
        );
        this.name = "SharedFsWritePendingError";
    }
}

/**
 * awaitWriteReady() timed out. Code `ETIMEDOUT`; `readiness` is the status
 * snapshot at the timeout (bootstrapStatus().readiness), naming the peers
 * the join still waited for and why, when this open runs one.
 */
export class SharedFsWriteReadyTimeoutError extends SharedFsError {
    constructor(readonly readiness?: ReadinessStatus) {
        let reason = "";
        try {
            reason = readiness ? `: ${describeReadiness(readiness)}` : "";
        } catch {
            // The snapshot still rides on the error.
        }
        super(
            "ETIMEDOUT",
            `timed out awaiting shared filesystem write readiness${reason}`
        );
        this.name = "SharedFsWriteReadyTimeoutError";
    }
}

/**
 * An exact read could not verify the visible head's version document, a
 * chunk, or its whole-file hash. Code `EIO`, so errno mapping is unchanged.
 */
export class SharedFsVersionUnavailableError extends SharedFsError {
    constructor(
        readonly path: string,
        readonly versionId: string,
        cause: unknown
    ) {
        super(
            "EIO",
            `Visible version ${versionId} of ${path} is unavailable: ${(cause as Error)?.message ?? String(cause)}`
        );
        this.name = "SharedFsVersionUnavailableError";
        this.cause = cause;
    }
}

type ResolvedPath =
    | { kind: "root"; nodeId: typeof ROOT_NODE_ID; path: "/" }
    | {
          kind: "directory" | "file";
          nodeId: string;
          winner: NamingLike;
          state: NodeNamingState;
          /** True when other claimants are shadowed at this path slot. */
          contested: boolean;
          path: string;
      };
type ResolvedNodePath = Exclude<ResolvedPath, { kind: "root" }>;

const now = () => BigInt(Date.now());

const createId = (prefix: string) =>
    `${prefix}:${toBase64URL(randomBytes(32))}`;

/**
 * Leading id characters a recorded copy (see isRecordedCopy) shares with
 * the version it copies: "version:" and 24 base64url characters, exactly the
 * first 18 of the 32 id bytes. Visible-head order breaks depth ties by id,
 * so a copy at its parent's depth ranks against every other version exactly
 * as the copied version did and never changes which version is visible. The
 * other 14 bytes are random, and the id stays a 32-byte identity (changeset
 * manifests decode it). Two unrelated versions share the prefix with
 * probability 2^-144.
 */
const RECORDED_COPY_PREFIX_CHARS = "version:".length + 24;

/**
 * The id of a recorded copy of `copied`, or undefined when `copied` does not
 * carry a canonical 32-byte id (only a writer outside shared-fs mints one):
 * without the shared prefix a copy cannot keep the copied version's rank, so
 * the save takes an ordinary version at depth + 1 instead.
 */
const recordedCopyId = (copied: { id: string }) => {
    let raw: Uint8Array | undefined;
    try {
        raw = copied.id.startsWith("version:")
            ? fromBase64URL(copied.id.slice("version:".length))
            : undefined;
    } catch {
        raw = undefined;
    }
    if (raw?.byteLength !== 32) {
        return undefined;
    }
    const id = new Uint8Array(32);
    id.set(raw.subarray(0, 18));
    id.set(randomBytes(14), 18);
    return `version:${toBase64URL(id)}`;
};

/**
 * Whether `version` is a recorded copy (an unchanged save, or a native-mount
 * save of unchanged bytes; see writeFile): its id carries the rank prefix of
 * one of its parents (see recordedCopyId). Decided from the row alone, so
 * retiring the parent never changes the answer.
 */
const isRecordedCopy = (version: {
    id: string;
    parentVersionIds: string[];
}) => {
    const prefix = version.id.slice(0, RECORDED_COPY_PREFIX_CHARS);
    return version.parentVersionIds.some(
        (parent) =>
            parent !== version.id &&
            parent.slice(0, RECORDED_COPY_PREFIX_CHARS) === prefix
    );
};

/**
 * The parents of a recorded copy of `copied` (the save's best-ranked parent):
 * `parentIds`, plus the version the copy repeats. That is `copied` itself
 * when it is not a copy, else the version `copied` lists that is not a copy
 * and shares its rank prefix, found in `chain` (see
 * SharedFileSystem.copiedVersions), since every copy lists it. Referencing it
 * directly lets GC retire the copies in between without leaving it childless
 * (see planDag), and the authorship walk reaches it in one step. A copy so
 * lists at most one parent more than the save has, however long its run: an
 * open file saved again and again while another replica touches it lists the
 * touch it took in, not every touch the run ever took in.
 */
const copyParentIds = (
    parentIds: string[],
    copied: VersionLike,
    chain: VersionLike[]
) => {
    const prefix = copied.id.slice(0, RECORDED_COPY_PREFIX_CHARS);
    const repeated = chain.find(
        (version) =>
            version.id.slice(0, RECORDED_COPY_PREFIX_CHARS) === prefix &&
            !isRecordedCopy(version)
    );
    return [...new Set([...parentIds, ...(repeated ? [repeated.id] : [])])];
};

const nodeKindOf = (nodeId: string): "directory" | "file" =>
    nodeId.startsWith("dir:") ? "directory" : "file";

export const encodePublicSignKey = (key: PublicSignKey) => toBase64(key.bytes);

export const decodePublicSignKey = (key: string) =>
    deserialize(fromBase64(key), PublicSignKeyType) as PublicSignKey;

const toBytes = async (
    source: Uint8Array | string | AsyncIterable<Uint8Array>
): Promise<Uint8Array> => {
    if (typeof source === "string") {
        return new TextEncoder().encode(source);
    }
    if (source instanceof Uint8Array) {
        return source;
    }
    const chunks: Uint8Array[] = [];
    for await (const chunk of source) {
        chunks.push(chunk);
    }
    return chunks.length === 0 ? new Uint8Array(0) : concat(chunks);
};

const chunkBytes = (bytes: Uint8Array, chunkSize = DEFAULT_FILE_CHUNK_SIZE) => {
    if (
        !Number.isInteger(chunkSize) ||
        chunkSize <= 0 ||
        chunkSize > MAX_FILE_CHUNK_SIZE
    ) {
        throw new SharedFsError(
            "EINVAL",
            `Invalid chunk size: ${String(chunkSize)} (an integer from 1 to ${MAX_FILE_CHUNK_SIZE} bytes)`
        );
    }
    const count = Math.ceil(bytes.byteLength / chunkSize);
    if (count > MAX_FILE_VERSION_CHUNKS) {
        throw new SharedFsError(
            "EFBIG",
            `File of ${bytes.byteLength} bytes needs ${count} chunks of ${chunkSize} bytes; a version holds at most ${MAX_FILE_VERSION_CHUNKS} (raise chunkSize, up to ${MAX_FILE_CHUNK_SIZE})`
        );
    }
    const chunks: Uint8Array[] = [];
    for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
        chunks.push(
            bytes.subarray(
                offset,
                Math.min(offset + chunkSize, bytes.byteLength)
            )
        );
    }
    if (chunks.length === 0) {
        chunks.push(new Uint8Array(0));
    }
    return chunks;
};

/**
 * Convergence-relevant string order: plain code-unit comparison (ids are
 * ASCII, so this equals byte order and is identical on every platform —
 * unlike localeCompare, which is banned from winner logic).
 */
const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const namingConflictInvolvesNode = (
    conflict: SharedFsNamingConflict,
    nodeId: string
) =>
    conflict.nodeId === nodeId ||
    (conflict.shadowedNodeIds ?? []).includes(nodeId);

const canonicalNamingConflictView = (
    conflicts: SharedFsNamingConflict[]
): SharedFsNamingConflict[] =>
    conflicts
        .map((conflict) => ({
            type: conflict.type,
            nodeId: conflict.nodeId,
            path: conflict.path,
            eventIds: [...new Set(conflict.eventIds)].sort(compareIds),
            ...(conflict.shadowedNodeIds
                ? {
                      shadowedNodeIds: [
                          ...new Set(conflict.shadowedNodeIds),
                      ].sort(compareIds),
                  }
                : {}),
            ...(conflict.recoverableVersionIds
                ? {
                      recoverableVersionIds: [
                          ...new Set(conflict.recoverableVersionIds),
                      ].sort(compareIds),
                  }
                : {}),
        }))
        .sort((left, right) =>
            compareIds(JSON.stringify(left), JSON.stringify(right))
        );

const sameNamingConflictView = (
    left: SharedFsNamingConflict[],
    right: SharedFsNamingConflict[]
) =>
    JSON.stringify(canonicalNamingConflictView(left)) ===
    JSON.stringify(canonicalNamingConflictView(right));

const isNonEmptyStringArray = (value: unknown): value is string[] =>
    Array.isArray(value) &&
    value.every((entry) => typeof entry === "string" && entry.length > 0);

const isSharedFsNamingConflict = (
    value: unknown
): value is SharedFsNamingConflict => {
    if (!value || typeof value !== "object") {
        return false;
    }
    const conflict = value as Partial<SharedFsNamingConflict>;
    return (
        (conflict.type === "multi-head" ||
            conflict.type === "duplicate-name" ||
            conflict.type === "delete-vs-edit" ||
            conflict.type === "unreachable") &&
        typeof conflict.nodeId === "string" &&
        conflict.nodeId.length > 0 &&
        typeof conflict.path === "string" &&
        isNonEmptyStringArray(conflict.eventIds) &&
        (conflict.shadowedNodeIds === undefined ||
            isNonEmptyStringArray(conflict.shadowedNodeIds)) &&
        (conflict.recoverableVersionIds === undefined ||
            isNonEmptyStringArray(conflict.recoverableVersionIds))
    );
};

const compareBigint = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);

/** Visible-head order: stored causal depth descending, then id. */
const compareVersionRank = (a: VersionLike, b: VersionLike) =>
    compareBigint(b.causalDepth, a.causalDepth) || compareIds(a.id, b.id);

/**
 * One head per distinct content hash, in heads order. A node is a content
 * conflict only when this returns two or more: concurrent metadata-only
 * changes (chmod, touch) of the same bytes never fork the conflict view.
 */
const contentConflictHeads = <T extends VersionLike>(heads: T[]): T[] => {
    const seen = new Set<string | undefined>();
    return heads.filter(
        (head) => !seen.has(head.contentHash) && !!seen.add(head.contentHash)
    );
};

/** The older of two versions by creation time, then id. */
const olderVersion = (a: VersionLike, b: VersionLike) =>
    (compareBigint(a.createdAt, b.createdAt) || compareIds(a.id, b.id)) <= 0
        ? a
        : b;

/**
 * The version that wrote `head`'s bytes: the oldest reached from it
 * through parents (in `rows`) holding the same bytes, else `head`.
 */
const bytesOrigin = (head: VersionLike, rows: Map<string, VersionLike>) => {
    let origin = head;
    const visited = new Set<string>();
    while (head.contentHash !== undefined && !visited.has(origin.id)) {
        visited.add(origin.id);
        const same = origin.parentVersionIds.flatMap((id) => {
            const parent = rows.get(id);
            return parent && parent.contentHash === head.contentHash
                ? [parent]
                : [];
        });
        if (same.length === 0) {
            break;
        }
        origin = same.reduce(olderVersion);
    }
    return origin;
};

const FILE_MODES: readonly number[] = Object.values(SHARED_FS_MODE);

/** The only JS-side range check of caller-supplied mode and mtime. */
const assertFileMeta = (
    meta: { mode?: number; mtime?: number },
    modes: readonly number[]
) => {
    if (
        (meta.mode !== undefined && !modes.includes(meta.mode)) ||
        (meta.mtime !== undefined &&
            !(Number.isSafeInteger(meta.mtime) && meta.mtime >= 0))
    ) {
        throw new SharedFsError(
            "EINVAL",
            `mode must be one of 0o${modes.map((mode) => mode.toString(8)).join(", 0o")} and mtime a safe integer >= 0`
        );
    }
};

/**
 * Longest stored symlink target: cgofuse silently truncates a readlink
 * result longer than the host buffer, and macOS's holds PATH_MAX - 1.
 */
const MAX_SYMLINK_TARGET_BYTES = 1023;

const utf8 = new TextDecoder("utf-8", { fatal: true });

const validSymlinkTarget = (bytes: Uint8Array) => {
    try {
        utf8.decode(bytes);
    } catch {
        return false;
    }
    return (
        bytes.byteLength >= 1 &&
        bytes.byteLength <= MAX_SYMLINK_TARGET_BYTES &&
        !bytes.includes(0)
    );
};

/**
 * Mode and mtime of a new version: explicit options win, else the
 * best-ranked parent's mode, and its mtime only while the bytes are
 * unchanged (a content change is modified at `createdAt`). `merged` is the
 * parents' merged metadata (see mergeHeadMeta), when the caller has it.
 */
const inheritMeta = (
    parents: VersionLike[],
    contentHash: string,
    createdAt: bigint,
    options: { mode?: number; mtime?: number },
    merged?: { mode: number; mtime: bigint }
) => {
    const best = [...parents].sort(compareVersionRank)[0];
    return {
        mode: options.mode ?? merged?.mode ?? best?.mode ?? SHARED_FS_MODE.file,
        mtime:
            options.mtime !== undefined
                ? BigInt(options.mtime)
                : best?.contentHash === contentHash
                  ? (merged?.mtime ?? best.mtime)
                  : createdAt,
    };
};

/**
 * Each of `heads` and the versions it descends from in `rows`, by id, and
 * the id resolver the walk used (see metaMergeBase for missing parents).
 */
const metaAncestry = <T extends VersionLike>(
    heads: VersionLike[],
    rows: Map<string, T>
) => {
    let copied: Map<string, T> | undefined;
    const resolve = (id: string) => {
        const row = rows.get(id);
        if (row) {
            return row;
        }
        if (!copied) {
            copied = new Map();
            for (const version of rows.values()) {
                if (!isRecordedCopy(version)) {
                    copied.set(
                        version.id.slice(0, RECORDED_COPY_PREFIX_CHARS),
                        version
                    );
                }
            }
        }
        return copied.get(id.slice(0, RECORDED_COPY_PREFIX_CHARS));
    };
    const ancestry = heads.map((head) => {
        const ancestors = new Set<string>();
        const stack = [head.id];
        for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
            const row = resolve(id);
            if (row && !ancestors.has(row.id)) {
                ancestors.add(row.id);
                stack.push(...row.parentVersionIds);
            }
        }
        return ancestors;
    });
    return { resolve, ancestry };
};

/**
 * The nearest common version of `heads` in `rows` (a head counts as its own
 * ancestor): of the common versions that no other common version descends
 * from, the best-ranked. A recorded copy shares its parent's depth, so
 * plain rank order alone could pick the parent over its copy.
 * GC keeps this version while the heads' metadata differs.
 *
 * GC collapses copy runs, so a head may build on a copy that a collector
 * without that head retired. A missing parent then stands for the present
 * version that is not a copy and has its rank prefix (see recordedCopyId):
 * the version the copy repeats, with the same bytes and mode (a save whose
 * merged mode that version lacks is not a copy; see writeFile). The mode then
 * merges as it would against the copy, while a head that kept the copy's
 * mtime counts as having changed it.
 */
const metaMergeBase = <T extends VersionLike>(
    heads: VersionLike[],
    rows: Map<string, T>,
    walked = metaAncestry(heads, rows)
): T | undefined => {
    const { resolve, ancestry } = walked;
    let common: Set<string> | undefined;
    for (const ancestors of ancestry) {
        common = common
            ? new Set([...common].filter((id) => ancestors.has(id)))
            : ancestors;
    }
    const superseded = new Set<string>();
    for (const id of common ?? []) {
        for (const parent of rows.get(id)!.parentVersionIds) {
            superseded.add(resolve(parent)?.id ?? parent);
        }
    }
    return [...(common ?? [])]
        .filter((id) => !superseded.has(id))
        .map((id) => rows.get(id)!)
        .sort(compareVersionRank)[0];
};

/**
 * Mode and mtime of heads holding the same bytes (best-ranked first),
 * merged field by field against their merge base in `rows`: a value one
 * head changed wins over heads that kept the base's, and concurrent mtime
 * changes keep the latest. Regular files have two modes, so concurrent mode
 * changes from one base agree. Without a base every head counts as changed
 * and the best-ranked mode is kept.
 *
 * Only concurrent heads merge. A head that another one descends from (the
 * version a mount save was opened on, under a head the save took in) holds
 * no change that head lacks: merged as a head, it would bring back a value
 * that head had since reverted. It still counts as a merge base candidate.
 */
const mergeHeadMeta = (
    givenHeads: VersionLike[],
    rows: Map<string, VersionLike>
): { mode: number; mtime: bigint } => {
    const { resolve, ancestry } = metaAncestry(givenHeads, rows);
    let concurrent = givenHeads.flatMap((head, i) =>
        ancestry.some(
            (ancestors, j) =>
                givenHeads[j].id !== head.id && ancestors.has(head.id)
        )
            ? []
            : [i]
    );
    if (concurrent.length === 0) {
        concurrent = givenHeads.map((_, i) => i);
    }
    const heads = concurrent.map((i) => givenHeads[i]);
    const base = metaMergeBase(heads, rows, {
        resolve,
        ancestry: concurrent.map((i) => ancestry[i]),
    });
    const modes = heads.filter((head) => head.mode !== base?.mode);
    let mtime: bigint | undefined;
    for (const head of heads) {
        if (
            head.mtime !== base?.mtime &&
            (mtime === undefined || head.mtime > mtime)
        ) {
            mtime = head.mtime;
        }
    }
    return {
        mode: modes[0]?.mode ?? heads[0].mode,
        mtime: mtime ?? heads[0].mtime,
    };
};

/** One past the deepest parent, saturating at MAX_CAUSAL_DEPTH. */
const maxDepth = (parents: { causalDepth: bigint }[]): bigint => {
    let max = 0n;
    for (const parent of parents) {
        if (parent.causalDepth > max) {
            max = parent.causalDepth;
        }
    }
    return max < MAX_CAUSAL_DEPTH ? 1n + max : MAX_CAUSAL_DEPTH;
};

/**
 * The heads (best-ranked first) a new version supersedes: at most
 * MAX_CAUSAL_PARENTS. Past that (a head flood) the rest stay heads, below
 * the new version, which is deeper than all of them (at MAX_CAUSAL_DEPTH,
 * ids break the tie); later writes supersede them in turn, so a flood never
 * blocks a file.
 */
const supersededHeads = <T>(heads: T[]) => heads.slice(0, MAX_CAUSAL_PARENTS);

/**
 * Heads restricted to the locally present document set. References to absent
 * ids are ignored. Preserve the existing head rule even for malformed cycles:
 * a locally referenced document is not a head. Winner ordering uses stored
 * causalDepth; computing local depths is unnecessary and would recurse over
 * arbitrarily deep histories.
 */
const computeHeads = <T extends { id: string }>(
    docs: T[],
    parentsOf: (doc: T) => string[]
): T[] => {
    const byId = new Map(docs.map((doc) => [doc.id, doc]));
    const referenced = new Set<string>();
    for (const doc of docs) {
        for (const parent of parentsOf(doc)) {
            if (byId.has(parent)) {
                referenced.add(parent);
            }
        }
    }
    return docs.filter((doc) => !referenced.has(doc.id));
};

/**
 * Structural shapes served straight from index rows. Both the full borsh
 * documents and the resolve:false rows satisfy them, so every naming/head
 * computation runs on whichever the caller has — hot paths use rows and
 * never resolve documents.
 */
type NamingLike = {
    id: string;
    nodeId: string;
    parentId: string;
    name: string;
    deleted: boolean;
    causalDepth: bigint;
    createdAt: bigint;
    parentNamingIds: string[];
    authorKey?: string;
    machineLabel?: string;
    changesetId?: string;
};

type VersionLike = {
    id: string;
    nodeId: string;
    causalDepth: bigint;
    createdAt: bigint;
    size: bigint;
    contentHash?: string;
    mode: number;
    mtime: bigint;
    parentVersionIds: string[];
    authorKey?: string;
    machineLabel?: string;
    changesetId?: string;
};

const namingRowOf = (raw: any): NamingLike => ({
    id: raw.id,
    nodeId: raw.nodeId,
    parentId: raw.parentId,
    name: raw.name,
    deleted: raw.deleted,
    causalDepth: BigInt(raw.causalDepth ?? 0),
    createdAt: BigInt(raw.createdAt ?? 0),
    // Index rows carry causalRefs; full documents carry parentNamingIds.
    parentNamingIds: raw.causalRefs ?? raw.parentNamingIds ?? [],
    authorKey: raw.authorKey,
    machineLabel: raw.machineLabel,
    changesetId: raw.changesetId,
});

const versionRowOf = (raw: any): VersionLike => ({
    id: raw.id,
    nodeId: raw.nodeId,
    causalDepth: BigInt(raw.causalDepth ?? 0),
    createdAt: BigInt(raw.createdAt ?? 0),
    size: BigInt(raw.size ?? 0),
    contentHash: raw.contentHash,
    mode: raw.mode,
    mtime: BigInt(raw.mtime),
    // Index rows carry causalRefs; full documents carry parentVersionIds.
    parentVersionIds: raw.causalRefs ?? raw.parentVersionIds ?? [],
    authorKey: raw.authorKey,
    machineLabel: raw.machineLabel,
    changesetId: raw.changesetId,
});

type NodeNamingState = {
    nodeId: string;
    events: NamingLike[];
    heads: NamingLike[];
    winner: NamingLike;
    /** Multiple heads with genuinely different payloads. */
    conflicted: boolean;
};

/** One served child of a directory: the slot winner plus, for files, its
 *  content heads — the shared output of the list()/watch winner pipeline. */
type SlotChildRecord = {
    name: string;
    nodeId: string;
    kind: "directory" | "file";
    state: NodeNamingState;
    contested: boolean;
    heads?: VersionLike[];
};

/** A resolved path plus the slot chain that produced it. */
type ResolvedPathDetailed = {
    resolved: ResolvedPath;
    spine: { parentId: string; name: string; nodeId: string }[];
};

const samePayload = (a: NamingLike, b: NamingLike) =>
    a.parentId === b.parentId && a.name === b.name && a.deleted === b.deleted;

const computeNamingState = (
    nodeId: string,
    events: NamingLike[]
): NodeNamingState | undefined => {
    if (events.length === 0) {
        return undefined;
    }
    const heads = computeHeads(events, (event) => event.parentNamingIds);
    // Winner order reads the STORED causalDepth (author-asserted, validated
    // ≥1 at ingest), not the locally computed depth: deleting (compacting)
    // ancestors must never change winners on any peer.
    const sorted = [...heads].sort((a, b) => {
        const depthDiff = compareBigint(b.causalDepth, a.causalDepth);
        if (depthDiff !== 0) {
            return depthDiff;
        }
        // Data-preserving bias: a non-delete head beats a delete head.
        if (a.deleted !== b.deleted) {
            return a.deleted ? 1 : -1;
        }
        return compareIds(a.id, b.id);
    });
    const winner = sorted[0];
    const conflicted =
        sorted.length > 1 && !sorted.every((head) => samePayload(head, winner));
    return { nodeId, events, heads: sorted, winner, conflicted };
};

/** Added ids remembered to skip a local write's second cache delivery. */
const NAMESPACE_REPORTED_ID_LIMIT = 4096;
/** Naming or version buckets a removal dropped, kept for the feed. */
const NAMESPACE_DROPPED_NODE_LIMIT = 16_384;
/** Possibly hidden nodes kept for attribution before the feed resets. */
const NAMESPACE_UNSETTLED_NODE_LIMIT = 50_000;
/**
 * Rows of one node the feed re-indexes for each change: a longer history
 * keeps its RowGraph from one change to the next.
 */
const NAMESPACE_KEPT_GRAPH_ROWS = 16;

/**
 * One node's rows (a warm cache bucket, or the rows the namespace feed kept
 * after a removal dropped it) and their heads as computeHeads finds them,
 * kept current as rows enter and leave through `add` and `remove`: each
 * costs O(parents), never a pass over the node's history.
 */
class RowGraph<T extends { id: string }> {
    /** How many present rows list each id as a parent. */
    private readonly references = new Map<string, number>();
    private readonly headIds = new Set<string>();
    /** Rows accounted for; the map changed elsewhere when it differs. */
    size: number;

    constructor(
        public rows: Map<string, T>,
        private readonly parentsOf: (row: T) => readonly string[]
    ) {
        for (const row of rows.values()) {
            for (const parent of parentsOf(row)) {
                this.references.set(
                    parent,
                    (this.references.get(parent) ?? 0) + 1
                );
            }
        }
        for (const id of rows.keys()) {
            if (!this.references.has(id)) {
                this.headIds.add(id);
            }
        }
        this.size = rows.size;
    }

    /**
     * Continue on a private copy of the rows. Removals then never edit a map
     * the cache handed to readers, which may still hold it across awaits.
     */
    detach() {
        this.rows = new Map(this.rows);
    }

    /** Whether a present row lists `id` as a parent. */
    referenced(id: string) {
        return this.references.has(id);
    }

    heads(): T[] {
        return [...this.headIds].map((id) => this.rows.get(id)!);
    }

    add(row: T) {
        const known = this.rows.has(row.id);
        this.rows.set(row.id, row);
        if (known) {
            return;
        }
        this.size++;
        for (const parent of this.parentsOf(row)) {
            this.references.set(parent, (this.references.get(parent) ?? 0) + 1);
            this.headIds.delete(parent);
        }
        if (!this.references.has(row.id)) {
            this.headIds.add(row.id);
        }
    }

    remove(id: string) {
        const row = this.rows.get(id);
        if (!row) {
            return;
        }
        this.rows.delete(id);
        this.size--;
        this.headIds.delete(id);
        for (const parent of this.parentsOf(row)) {
            const count = (this.references.get(parent) ?? 1) - 1;
            if (count > 0) {
                this.references.set(parent, count);
                continue;
            }
            this.references.delete(parent);
            if (this.rows.has(parent)) {
                this.headIds.add(parent);
            }
        }
    }
}

const namingParents = (row: NamingLike) => row.parentNamingIds;
const versionParents = (row: VersionLike) => row.parentVersionIds;

/** One node's rows as the namespace feed tracks them through one change. */
type NamespaceTrack<T extends { id: string }> = {
    graph: RowGraph<T>;
    /** The change adds or removes rows of the node. */
    changed: boolean;
    /** The change removes rows: the cache drops the node's whole bucket. */
    removed: boolean;
    /** For naming rows: the node's placement before the change. */
    from?: SharedFsNamespacePlacement;
};

/**
 * A naming event as the namespace feed reports it. With known rows an
 * event some row supersedes is not a head: a late ancestor or a compacted
 * row cannot change the node's winner.
 */
const namespaceNamingChange = (
    event: NamingEvent,
    removed: boolean,
    graph: RowGraph<NamingLike> | undefined
): SharedFsNamespaceNamingChange => ({
    id: event.id,
    nodeId: event.nodeId,
    parentId: event.parentId,
    name: event.name,
    deleted: event.deleted,
    removed,
    supersedes: event.parentNamingIds.length > 0,
    head: graph ? !graph.referenced(event.id) : undefined,
});

/**
 * The W1 witness predicate evaluated on one local index row: a file-version
 * row created at or after the skip-horizon floor. Its chunkRefs are the
 * chunks it witnesses.
 */
const isFreshWitnessRow = (row: any, horizonFloor: bigint): boolean =>
    row != null &&
    row.kind === "file-version" &&
    BigInt(row.createdAt ?? 0) >= horizonFloor &&
    Array.isArray(row.chunkRefs);

/** Time one chunk put into opt-in writeFile profile counters. */
const profileChunkPut = async (
    profile: SharedFsWriteFileChunkCounters,
    chunk: FileChunk,
    counter: "absentPuts" | "linkedPuts" | "unprobedPuts",
    put: () => Promise<unknown>
) => {
    const started = process.hrtime.bigint();
    await put();
    profile.chunkPutNs += sharedFsMountProfileElapsedNs(started);
    profile.chunkPuts++;
    profile.chunkPutBytes += chunk.bytes.byteLength;
    profile[counter]++;
};

const mapWithConcurrency = async <T, R>(
    items: T[],
    limit: number,
    fn: (item: T, index: number) => Promise<R>,
    stopOnFailure = false
): Promise<R[]> => {
    const results: R[] = new Array(items.length);
    let next = 0;
    let failed = false;
    let failure: unknown;
    const workers = Array.from(
        { length: Math.min(limit, items.length) },
        async () => {
            while ((!failed || !stopOnFailure) && next < items.length) {
                const index = next++;
                try {
                    results[index] = await fn(items[index], index);
                } catch (error) {
                    if (!failed) {
                        failed = true;
                        failure = error;
                    }
                }
            }
        }
    );
    // Keep the caller's fence held until every already-started worker has
    // drained. Promise.all rejection would otherwise release it while sibling
    // workers continue claiming namespace observations in the background.
    await Promise.allSettled(workers);
    if (failed) {
        throw (
            failure ??
            new SharedFsError(
                "EIO",
                "bounded filesystem operation rejected without an error"
            )
        );
    }
    return results;
};

const decodesToStringArray = (value: string, max = Infinity) => {
    try {
        const parsed = JSON.parse(value);
        return (
            Array.isArray(parsed) &&
            parsed.length <= max &&
            parsed.every((item) => typeof item === "string")
        );
    } catch {
        return false;
    }
};

// Enforced at ingest, not just in writeBatch: the cap bounds the indexed
// scalar column against remote writers, and "" would be a queryable
// non-value.
const validChangesetId = (value: string | undefined) =>
    value === undefined || (value.length > 0 && value.length <= 256);

/** How long a negative trust verdict may be served from cache. */
const TRUST_NEGATIVE_TTL_MS = 1000;

/**
 * Default sealed artifact-ignore directory names. Deliberately minimal:
 * sealing is irreversible per store, and names like "build" or "dist"
 * are common legitimate directories — those belong in the mutable
 * Tier 1 starter patterns instead.
 */
export const DEFAULT_SEALED_IGNORED_NAMES: readonly string[] = ["node_modules"];

/** Names under this prefix are reserved for control surfaces (mount). */
const RESERVED_NAME_PREFIX = ".peerbit-";

// ---------------------------------------------------------------------
// Cold-start bootstrap constants
// ---------------------------------------------------------------------

const SNAPSHOT_MAX_SEGMENT_COUNT = 256;
const SNAPSHOT_TARGET_SEGMENT_BYTES = 384_000;
const SNAPSHOT_EST_DOC_BYTES = 384;
const MANIFEST_PAYLOAD_CAP_BYTES = 100_000;
/** @peerbit/log EntryType.CUT (not re-exported by @peerbit/document). */
const ENTRY_TYPE_CUT = 1;
/** Members per changeset manifest, versions+naming combined. 12k x 36B is
 *  ~432KB payload — under the 512KiB chunk envelope, the largest document
 *  the store demonstrably ships. A manifest:true batch above this throws
 *  EINVAL before anything is put. */
const CHANGESET_MANIFEST_MAX_MEMBERS = 12_000;
const CHANGESET_MANIFEST_PAYLOAD_CAP_BYTES = 460_800; // 450 KiB
/** Future-dated createdAtWallMs bound at ingest: a forged future stamp can
 *  neither dodge the GC sweep indefinitely nor stall the historic verdict
 *  beyond this skew. */
const CHANGESET_MANIFEST_MAX_CLOCK_SKEW_MS = 3_600_000; // 1h
/** Adoption horizon: no-op satisfiers younger than this are adopted into
 *  membership (48h = the GC grace floor, so adopted ids are unretirable on
 *  every conforming replica); older satisfiers are settled pre-history. */
const CHANGESET_ADOPTION_HORIZON_MS = 172_800_000; // 48h
const BOOTSTRAP_DEFAULTS = {
    maxSnapshotAgeMs: 2 * 60 * 60 * 1000,
    discoveryTimeoutMs: 5_000,
    segmentFetchConcurrency: 16,
    retirementTimeoutMs: 15 * 60 * 1000,
};
/**
 * The fallback reason of a bootstrap that readiness cut (M2 PR-2): every
 * Required peer was contained with a qualified donor while snapshot
 * discovery still ran, so no snapshot from those peers could add a row.
 */
const BOOTSTRAP_CUT_REASON =
    "readiness proved the view before a snapshot was needed";
/**
 * One open's watch for the advisory ignore patterns its cut bootstrap did
 * not accept (watchAdvisoryIgnorePatterns).
 */
type AdvisoryIgnoreWatch = {
    generation: number;
    /** A usable trusted manifest was found, with patterns or without. */
    answered: boolean;
    /** authorKey and snapshotSeq of the manifest taken last. */
    adopted?: string;
    detached: boolean;
    /** The evaluation in flight; `dirty` asks it for one more round. */
    running?: Promise<void>;
    /** Resolves when the watch's first round finished (the cut awaits it). */
    firstRound?: Promise<void>;
    dirty: boolean;
    onSettled: () => void;
};
const SNAPSHOT_DEFAULTS = {
    publishIntervalMs: 30 * 60 * 1000,
    minChangesBetween: 50,
};

/**
 * Segment-block reclamation. The block store is shared with log entry
 * blocks and other authors' fetched segments, so "unreferenced by my
 * manifests" is NOT a delete predicate: only cids this instance positively
 * recorded as its own published segments are ever rm'd, every rm is
 * re-verified against live manifest docs at deletion time, and there is no
 * blocks-iterator sweep, ever. Content-addressing dedups unchanged shards
 * to identical cids across generations — the delete set is always a set
 * difference, never "the previous generation".
 */
const SEGMENT_RECLAIM_DEFAULT_GRACE_MS = 3 * 60 * 60 * 1000;
/** Retired generations kept before the oldest coalesce into one. */
const SEGMENT_LEDGER_MAX_RETIRED = 32;
/** Consecutive reap cycles with rm failures before a loud warning. */
const SEGMENT_REAP_FAILURE_WARN_CYCLES = 5;
/** Cross-process ledger writers wait briefly; a wedged lock fails closed. */
const SEGMENT_LEDGER_LOCK_TIMEOUT_MS = 5_000;
/** A dead owner's lock is recoverable only after this conservative age. */
const SEGMENT_LEDGER_LOCK_STALE_MS = 30_000;
const SEGMENT_LEDGER_LOCK_RETRY_MS = 20;

type SegmentLedgerFaultPoint =
    | "lock-candidate-durable"
    | "lock-stale-owner-eligible"
    | "lock-stale-owner-detached"
    | "lock-acquired"
    | "ledger-read"
    | "ledger-temp-durable"
    | "ledger-replaced"
    | "ledger-directory-durable"
    | "lock-release-detached"
    | "lock-release-cleaned";
type SegmentLedgerFaultContext = {
    ledgerPath: string;
    artifactPath?: string;
    token?: string;
    loadedGeneration?: number;
    diskGeneration?: number;
};
type SegmentLedgerRuntime = {
    wallClockMs: () => number;
    monotonicMs: () => number;
    pid: () => number;
    isProcessAlive: (pid: number) => boolean;
    waitForRetry: (delayMs: number, signal?: AbortSignal) => Promise<void>;
    nextToken: () => string;
    onStage?: (
        stage: SegmentLedgerFaultPoint,
        context: SegmentLedgerFaultContext
    ) => void | Promise<void>;
};

const segmentLedgerAbortReason = (signal?: AbortSignal) =>
    signal?.reason ??
    new SharedFsError(
        "ECLOSED",
        "snapshot segment ledger lock acquisition was aborted"
    );

const waitForSegmentLedgerRetry = (delayMs: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
        const cleanup = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
        };
        const onAbort = () => {
            cleanup();
            reject(segmentLedgerAbortReason(signal));
        };
        const timer = setTimeout(() => {
            cleanup();
            resolve();
        }, delayMs);
        signal?.addEventListener("abort", onAbort, { once: true });
        if (signal?.aborted) onAbort();
    });

const createSegmentLedgerRuntime = (): SegmentLedgerRuntime => ({
    wallClockMs: Date.now,
    monotonicMs: () => performance.now(),
    pid: () => process.pid,
    isProcessAlive: (pid) => {
        try {
            process.kill(pid, 0);
            return true;
        } catch (error) {
            return (error as { code?: string })?.code !== "ESRCH";
        }
    },
    waitForRetry: waitForSegmentLedgerRetry,
    nextToken: () => `${process.pid}-${toBase64URL(randomBytes(18))}`,
});

type SegmentLedgerCid = { cid: string; bytes: number };
type SegmentLedgerGen = {
    cids: SegmentLedgerCid[];
    retiredAtMs: number;
    snapshotSeq: string;
};
/**
 * Side-state file #3 (shared-fs-snapshots/<address>.json), CAS-versioned.
 * Ledger invariant: a positively-recorded cid leaves the ledger only via
 * successful rm or by membership in `current`. Every merge/cap rule below
 * preserves it.
 */
type SegmentLedger = {
    v: 1;
    generation: number;
    current: {
        cids: SegmentLedgerCid[];
        publishedAtMs: number;
        snapshotSeq: string;
    } | null;
    retired: SegmentLedgerGen[];
};

const normalizeSegmentLedger = (raw: any): SegmentLedger => ({
    v: 1,
    generation: Number(raw?.generation ?? 0),
    current: raw?.current ?? null,
    retired: Array.isArray(raw?.retired) ? raw.retired : [],
});

/**
 * Optimistic-concurrency merge for the CLI-vs-daemon lost-update case:
 * `retired` unions by snapshotSeq (newest stamp wins — delays deletion,
 * never accelerates it), `current` is the newer publish, and any cids of
 * the losing current covered nowhere else become a synthetic retired gen —
 * nothing positively recorded is ever silently dropped.
 */
const mergeSegmentLedgers = (
    a: SegmentLedger,
    b: SegmentLedger,
    nowMs: number
): SegmentLedger => {
    const retired = new Map<
        string,
        { cids: Map<string, number>; retiredAtMs: number }
    >();
    const addGen = (gen: SegmentLedgerGen) => {
        const bucket = retired.get(gen.snapshotSeq) ?? {
            cids: new Map<string, number>(),
            retiredAtMs: gen.retiredAtMs,
        };
        bucket.retiredAtMs = Math.max(bucket.retiredAtMs, gen.retiredAtMs);
        for (const entry of gen.cids) {
            bucket.cids.set(entry.cid, entry.bytes);
        }
        retired.set(gen.snapshotSeq, bucket);
    };
    for (const gen of [...a.retired, ...b.retired]) {
        addGen(gen);
    }
    const newer = (
        x: SegmentLedger["current"],
        y: SegmentLedger["current"]
    ) => {
        if (!x) return y;
        if (!y) return x;
        if (x.publishedAtMs !== y.publishedAtMs) {
            return x.publishedAtMs > y.publishedAtMs ? x : y;
        }
        try {
            return BigInt(x.snapshotSeq) >= BigInt(y.snapshotSeq) ? x : y;
        } catch {
            return x;
        }
    };
    const current = newer(a.current, b.current);
    const loser = current === a.current ? b.current : a.current;
    if (loser && loser !== current) {
        const covered = new Set((current?.cids ?? []).map((c) => c.cid));
        for (const bucket of retired.values()) {
            for (const cid of bucket.cids.keys()) {
                covered.add(cid);
            }
        }
        const stray = loser.cids.filter((c) => !covered.has(c.cid));
        if (stray.length > 0) {
            addGen({
                cids: stray,
                retiredAtMs: nowMs,
                snapshotSeq: loser.snapshotSeq,
            });
        }
    }
    return {
        v: 1,
        generation: 0, // stamped by the CAS writer
        current,
        retired: [...retired.entries()]
            .map(([snapshotSeq, bucket]) => ({
                snapshotSeq,
                retiredAtMs: bucket.retiredAtMs,
                cids: [...bucket.cids.entries()].map(([cid, bytes]) => ({
                    cid,
                    bytes,
                })),
            }))
            .sort((x, y) => x.retiredAtMs - y.retiredAtMs),
    };
};

/**
 * Coalesce the oldest overflow gens into one whose retiredAtMs is the
 * NEWEST among them — conservative: delays deletion, never accelerates it.
 */
const capSegmentRetired = (ledger: SegmentLedger) => {
    if (ledger.retired.length <= SEGMENT_LEDGER_MAX_RETIRED) {
        return;
    }
    const sorted = [...ledger.retired].sort(
        (x, y) => x.retiredAtMs - y.retiredAtMs
    );
    const overflow = sorted.slice(
        0,
        sorted.length - (SEGMENT_LEDGER_MAX_RETIRED - 1)
    );
    const kept = sorted.slice(sorted.length - (SEGMENT_LEDGER_MAX_RETIRED - 1));
    const cids = new Map<string, number>();
    let retiredAtMs = 0;
    for (const gen of overflow) {
        retiredAtMs = Math.max(retiredAtMs, gen.retiredAtMs);
        for (const entry of gen.cids) {
            cids.set(entry.cid, entry.bytes);
        }
    }
    ledger.retired = [
        {
            snapshotSeq: overflow[overflow.length - 1].snapshotSeq,
            retiredAtMs,
            cids: [...cids.entries()].map(([cid, bytes]) => ({ cid, bytes })),
        },
        ...kept,
    ];
};
/** Overlay supersession sweep cadence while bootstrap is active. */
const SUPERSESSION_SWEEP_MS = 5_000;
/** Double-check delay before verified retirement (one guard-coalescing window). */
const RETIRE_DOUBLE_CHECK_MS = 300;
/** A zero-document manifest, such as a creator's genesis. */
const isEmptyManifest = (value: unknown): value is BootstrapManifest => {
    try {
        return (
            value instanceof BootstrapManifest &&
            deserialize(value.payloadBytes, SnapshotManifestPayload).segments
                .length === 0
        );
    } catch {
        return false;
    }
};
/** Post-timeout arming: no arrivals for this long counts as quiescent... */
const QUIESCENCE_WINDOW_MS = 60_000;
/** ...on two consecutive checks this far apart. */
const QUIESCENCE_CHECK_INTERVAL_MS = 5 * 60 * 1000;

const equalBytes = (a: Uint8Array, b: Uint8Array) =>
    a.byteLength === b.byteLength && a.every((value, i) => value === b[i]);

/**
 * A chunk list some writer could have made: at most
 * MAX_FILE_VERSION_CHUNKS ids, at most MAX_FILE_VERSION_UNIQUE_CHUNKS of
 * them distinct, and exactly ceil(size / chunkSize) of them for a
 * chunkSize from 1 to MAX_FILE_CHUNK_SIZE (an empty file has one empty
 * chunk). Repeats are fine: a sparse file repeats its zero chunk.
 */
const validChunkList = (value: FileVersion) => {
    let ids: unknown;
    try {
        ids = JSON.parse(value.chunkIdsJson);
    } catch {
        return false;
    }
    if (
        !Array.isArray(ids) ||
        ids.length > MAX_FILE_VERSION_CHUNKS ||
        !ids.every((id) => typeof id === "string") ||
        new Set(ids).size > MAX_FILE_VERSION_UNIQUE_CHUNKS
    ) {
        return false;
    }
    const count = BigInt(ids.length);
    if (value.size === 0n || count === 0n) {
        return count <= 1n && value.size === 0n;
    }
    // The smallest chunk size giving `count` chunks gives it iff any does.
    const chunkSize = (value.size + count - 1n) / count;
    return (
        chunkSize <= BigInt(MAX_FILE_CHUNK_SIZE) &&
        (value.size + chunkSize - 1n) / chunkSize === count
    );
};

/**
 * Structural, state-independent document validation shared by ingest
 * (canPerform) and bootstrap segment installation: acceptance must never
 * depend on replication order or local history.
 */
const structurallyValidEntry = (value: SharedFsEntry): boolean => {
    if (value instanceof FileChunk) {
        // Content-addressed chunks are self-certifying: the bytes must
        // hash to the id, regardless of who signed the entry.
        if (value.bytes.byteLength > MAX_FILE_CHUNK_SIZE) {
            return false;
        }
        const hash = sha256Base64Sync(value.bytes);
        return hash === value.hash && value.id === `chunk:${hash}`;
    }
    if (value instanceof NamingEvent) {
        return (
            value.id.startsWith("naming:") &&
            (value.nodeId.startsWith("dir:") ||
                value.nodeId.startsWith("file:")) &&
            (value.parentId === ROOT_NODE_ID ||
                value.parentId.startsWith("dir:")) &&
            fsNameError(value.name) === undefined &&
            // Reserved control-surface names never enter the shared tree
            // (the mount virtualizes them; a store entry would shadow).
            !value.name.startsWith(RESERVED_NAME_PREFIX) &&
            decodesToStringArray(
                value.parentNamingIdsJson,
                MAX_CAUSAL_PARENTS
            ) &&
            decodesToStringArray(value.observedContentHeadsJson) &&
            value.causalDepth >= 1n &&
            value.causalDepth <= MAX_CAUSAL_DEPTH &&
            validChangesetId(value.changesetId)
        );
    }
    if (value instanceof FileVersion) {
        return (
            value.id.startsWith("version:") &&
            value.nodeId.startsWith("file:") &&
            decodesToStringArray(
                value.parentVersionIdsJson,
                MAX_CAUSAL_PARENTS
            ) &&
            value.causalDepth >= 1n &&
            value.causalDepth <= MAX_CAUSAL_DEPTH &&
            validChunkList(value) &&
            FILE_MODES.includes(value.mode) &&
            value.mtime <= BigInt(Number.MAX_SAFE_INTEGER) &&
            // The target bytes live in a chunk; only their size is checked.
            (value.mode !== SHARED_FS_MODE.symlink ||
                (value.size >= 1n &&
                    value.size <= BigInt(MAX_SYMLINK_TARGET_BYTES))) &&
            validChangesetId(value.changesetId)
        );
    }
    return true;
};

@variant("peerbit_shared_fs_v9_2")
export class SharedFileSystem extends Program<SharedFsOpenArgs> {
    @field({ type: Uint8Array })
    id: Uint8Array;

    @field({ type: Documents })
    entries: Documents<SharedFsEntry, IndexableSharedFsEntry>;

    @field({ type: option(TrustedNetwork) })
    trustGraph?: TrustedNetwork;

    /**
     * Sealed artifact-ignore tier: DIRECTORY basenames rejected at ingest
     * on every peer. Part of the serialized program — and therefore of
     * the store address — so the list is immutable and identical
     * everywhere forever: acceptance stays independent of replication
     * order and local history. Changing it means a new filesystem.
     * File nodes with these names stay legal (only directories are
     * banned); everything mutable lives in the Tier 1 policy layer.
     */
    @field({ type: vec("string") })
    sealedIgnoredNames: string[];

    /**
     * Write-readiness exchange (src/readiness/): one-way directed messages
     * between replicas of this filesystem. Part of the address since v9.2.
     */
    @field({ type: RPC })
    readiness: RPC<ReadinessMessage, ReadinessMessage>;

    /** Readiness state of the current open generation (not serialized). */
    private readinessRuntime: ReadinessRuntime | undefined;
    /**
     * This generation reopened from a trusted warm sidecar (set in open):
     * ready at once, or gated until fresh under requireFreshOnReopen.
     */
    private readinessWarmOpen: boolean | undefined;
    /** `writeReadiness.requireFreshOnReopen` of this open (set in open). */
    private requireFreshOnReopen: boolean | undefined;
    /** The freshness state `freshness:change` last reported (set in open). */
    private readinessFreshnessReported: FreshnessState | undefined;
    /** `writeReadiness.requestTimeoutMs` of this open (set in open). */
    private readinessRequestTimeoutMs: number | undefined;
    /** `write:ready` went out in this open generation (set in open). */
    private writeReadyDispatched: boolean | undefined;

    machineLabel = "unknown-machine";
    replicate: OpenReplicateOptions | undefined;
    remoteChunkFetch: { timeoutMs: number } | false = {
        timeoutMs: REMOTE_CHUNK_FETCH_TIMEOUT_MS,
    };
    clock: () => number = Date.now;
    skipHorizonMs = DEFAULT_SKIP_HORIZON_MS;
    /** In-process version pins (reads in flight); pinned ids survive GC. */
    private versionPins = new Map<string, number>();
    /** Ids this process is currently deleting on purpose; Guard D skips them. */
    private gcSuppressed = new Set<string>();
    /** In-memory GC ledger fallback for directory-less (in-memory) peers. */
    private memoryLedger: GcLedger | undefined;
    /**
     * Per-node metadata row caches, maintained from change events (and
     * upserted directly by local writes). Head selection and path
     * resolution become in-memory computations for warm nodes — the
     * flat-latency backbone for high-churn multi-party workloads.
     */
    private versionRowCache = new Map<string, Map<string, VersionLike>>();
    private namingRowCache = new Map<string, Map<string, NamingLike>>();
    /** headMeta results of diverged files, keyed by epoch and heads. */
    private headMetaMemo = new Map<
        string,
        { key: string; meta: { mode: number; mtime: bigint } }
    >();
    /**
     * Per-node change counters (bumped for added AND removed, whether or
     * not a bucket exists) plus a monotonic global epoch bumped on opens,
     * bulk invalidation, and evictions: a cache fill only installs its
     * snapshot when nothing changed for that node during the fill's awaits —
     * otherwise the node stays cold and the next access re-queries. Closes
     * fill/event and cross-lifecycle races that would otherwise leave a warm
     * bucket stale forever.
     */
    private cacheEpochs = new Map<string, number>();
    private cacheGlobalEpoch = 0;
    /**
     * Per-directory naming-event sweeps ("which events ever asserted a
     * placement under parent P"). A sweep only changes when a naming event
     * with that parentId is added or removed, so invalidation is exact.
     */
    private slotSweepCache = new Map<string, Map<string, NamingLike>>();
    /**
     * Exact `(parentId, name)` histories for point lookups (path resolution,
     * stat, create checks) in directories that have no cached sweep. Bounded
     * separately from the sweeps above; it never represents a listing.
     */
    private slotPointCache = new BoundedSlotPointCache();
    private changeListener: ((event: any) => void) | undefined;
    /** onNamespaceChange subscribers; dropped on close. */
    private namespaceListeners:
        | Set<(change: SharedFsNamespaceChange) => void>
        | undefined;
    /**
     * Recently reported added document ids. Local writes reach
     * applyCacheChanges twice (change event, then cacheLocalWrite); only the
     * first delivery is reported.
     */
    private namespaceReportedIds = new Set<string>();
    /**
     * The naming rows of nodes whose warm bucket a removal dropped (the
     * removal branch drops whole buckets), kept current by later events for
     * the node while its bucket stays cold. Read only by the namespace feed:
     * a later GC removal stays a known non-head, and a hidden node a listing
     * saw keeps its parents for first-content attribution.
     */
    private namespaceDroppedRows = new Map<string, Map<string, NamingLike>>();
    /** The same for version buckets: later removals stay exact. */
    private namespaceDroppedVersions = new Map<
        string,
        Map<string, VersionLike>
    >();
    /**
     * The RowGraph of each row map the feed tracks (warm buckets and the
     * dropped rows above), kept for histories longer than
     * NAMESPACE_KEPT_GRAPH_ROWS. A graph whose map grew without it (the cache
     * upserts while nobody listens) is rebuilt.
     */
    private namespaceGraphs = new WeakMap<
        Map<string, unknown>,
        RowGraph<any>
    >();
    /**
     * File nodes a view may show hidden (a live naming winner without
     * content) whose naming rows the feed lost: an evicted bucket, a fill
     * that skipped its install, or dropped rows that overflowed. A change for
     * one of them with cold rows is attributed by an index lookup. Any other
     * cold bucket proves that no listing saw the node since its last reported
     * change, since listings warm the buckets of every node they show.
     */
    private namespaceUnsettled = new Set<string>();
    /** File nodes awaiting an attribution lookup, by what they need. */
    private namespaceLookupQueue = new Map<
        string,
        { content: boolean; placement: boolean }
    >();
    /** Memoized isTrusted verdicts; see canPerformEntry. */
    private trustVerdicts = new Map<string, { ok: boolean; at: number }>();
    /** Invalidates verdicts still being computed when the trust graph changes. */
    private trustVerdictEpoch = 0;
    private trustChangeListener: (() => void) | undefined;
    /** Serializes writeBatch calls; see the writeBatch docstring. */
    private writeBatchChain: Promise<unknown> = Promise.resolve();
    /** Serializes node-guarded mount namespace CAS operations locally. */
    private mountNamespaceMutationChain: Promise<unknown> = Promise.resolve();
    /**
     * Program-local publication fence for naming appends. Guarded mount CAS
     * owns it from its first lookup through put; ordinary naming appends fail
     * retryably while it is held. Remote replication is intentionally outside
     * this local fence and retains normal CRDT conflict semantics.
     */
    private mountNamespaceFenceActive = false;
    private ordinaryNamingAppendsInFlight = 0;
    private ordinaryNamingDrainWaiters: Array<() => void> = [];
    private mountNamespaceFenceReleaseWaiters: Array<() => void> = [];
    private localNamingFenceEpoch = 0;
    /** Filesystem/trust-state generation used to reject a moving disposal fence. */
    private disposalContentGeneration = 0;
    private disposalPreparationRunning = false;
    private disposalPreparationRunningGeneration: number | undefined;
    /** persistLocalWrites: this open's own writes by entry id. */
    private localWrites?: Map<string, { nodeId?: string }>;
    private persistingGeneration?: number;
    /** A chunk may have its receipt before the version that needs it. */
    private localChunkReceipts = new Map<
        string,
        { hash: string; minAcks: number }
    >();
    private remoteReplicaSeen?: boolean;
    private replicationEvent?: Promise<void>;
    private localWritesRestart?: AbortController;
    private restartLocalWrites?: () => void;
    /** Row queries issued; tests assert warm paths issue none. */
    rowQueries = 0;
    // --- Cold-start bootstrap state (all re-initialized in open()) ---
    private bootstrapPhase: BootstrapPhase = "off";
    /**
     * Mutations are synchronously closed at the start of every existing-
     * address open. A new creator and a persisted, previously-proven warm
     * reopen are the only immediate-ready cases.
     */
    private writesReady = true;
    private partialWriteOverride = false;
    private writeReadinessRequired = false;
    /**
     * This open's view is proven complete: a creator, a trusted warm reopen,
     * a reconciled readiness decision or assumeComplete().
     * allowPartialWrites alone never sets it, so Guard D stays disarmed on
     * such a view.
     */
    private viewProven = false;
    /**
     * Armed by an open that holds an "active" marker: whether the store held
     * content before this open's sync could add any (see
     * contentStoredBeforeOpen).
     */
    private preOpenContent:
        | { generation: number; probe?: Promise<boolean> }
        | undefined;
    /** This open's bootstrap decision settled (the predicate's phase clause). */
    private writeReadinessDecisionSettled = true;
    private writeReadinessSource: WriteReadinessSource | undefined;
    private writeReadinessWaiters: Array<{
        resolve: () => void;
        reject: (error: unknown) => void;
    }> = [];
    /** Invalidates stale timer callbacks across close/reopen generations. */
    private openGeneration = 0;
    /** Serializes same-instance open/close transitions in request order. */
    private lifecycleTransitionChain: Promise<unknown> = Promise.resolve();
    /** Newer requests synchronously invalidate a transition already running. */
    private lifecycleRequestGeneration = 0;
    /** Requested/settled state; direct open-on-open is rejected fail-closed. */
    private lifecycleRequestedState:
        | "opening"
        | "open"
        | "closing"
        | "closed"
        | undefined;
    /** Cancels and joins maintenance admitted by the current open. */
    private maintenanceAbortController?: AbortController;
    private maintenanceTasks = new Set<Promise<unknown>>();
    /** Public mutations admitted by the current open, joined before reset/close. */
    private foregroundMutationTasks = new Set<Promise<unknown>>();
    /**
     * Guard D arming: false from the moment a bootstrap is decided until
     * verified retirement, a readiness proof, or post-timeout quiescence,
     * so a partial replica can never resurrect history network-wide.
     */
    private guardArmed = true;
    /** Invalidates async Guard D decisions across every disarm/re-arm. */
    private guardLifecycleGeneration = 0;
    /**
     * Read-through overlay over the snapshot's head documents. HARD
     * INVARIANT: visible ONLY to the five enumerated metadata read points
     * (namingStatesForNodes, sweepRows and its per-name slotRows,
     * headsForNodes, getDocument-on-miss for naming/version ids,
     * versionDocumentsForNode) — never to
     * touchChunks, hasDocument, GC planning, or Guard D. Nothing in the
     * overlay ever enters the log, index, or block store.
     */
    private overlayNaming = new Map<string, Map<string, NamingLike>>();
    private overlayVersions = new Map<string, Map<string, VersionLike>>();
    private overlaySweep = new Map<string, Map<string, NamingLike>>();
    private overlayDocs = new Map<string, SharedFsEntry>();
    private overlayPending = new Map<
        string,
        { nodeId: string; kind: "naming" | "file-version" }
    >();
    private bootstrapConfig = {
        mode: "off" as "auto" | "require" | "off",
        ...BOOTSTRAP_DEFAULTS,
    };
    private blockStoreAccess: BlockStoreAccess = "unknown";
    private snapshotConfig = { ...SNAPSHOT_DEFAULTS, disabled: false };
    private gcScheduleConfig: {
        disabled: boolean;
        intervalMs: number;
        initialDelayMs: number;
        jitterRatio: number;
        followUpSlackMs: number;
        backoffBaseMs: number;
        maxFollowUpGateRetries: number;
        run: GcOptions;
    } = { ...GC_SCHEDULE_DEFAULTS, disabled: false, run: {} };
    private gcTimer?: ReturnType<typeof setTimeout>;
    private gcFollowUpTimer?: ReturnType<typeof setTimeout>;
    private gcIntervalNextAtMs = 0;
    private gcFollowUpNextAtMs = 0;
    private gcConsecutiveFailures = 0;
    private gcFollowUpGateRetries = 0;
    private gcSnapshotDeferrals = 0;
    private gcPeerEvidenceWarned = false;
    private gcPermanentSkipWarned = false;
    private gcLastRun?: GcStatus["lastRun"];
    // Ticks capture the generation at arm time; a tick whose generation no
    // longer matches (the program was reopened) dies silently.
    private gcSchedulerGeneration = 0;
    private gcRng: () => number = Math.random;
    /**
     * Serializes every snapshot block-store mutation on this program. The
     * caller assertion plus caller-exclusive service metadata excludes other
     * program instances; this chain closes the remaining same-instance
     * publish-versus-reap race.
     */
    private snapshotBlockStoreChain: Promise<unknown> = Promise.resolve();
    private segmentLedgerChain: Promise<unknown> = Promise.resolve();
    private segmentLedgerRuntime: SegmentLedgerRuntime =
        createSegmentLedgerRuntime();
    private segmentLedgerReconciled = false;
    private segmentReapFailureCycles = 0;
    private segmentGraceWarned = false;
    // Publish-side manifest cap; ingest keeps the constant. Test-only
    // override (like gcRng) so the pre-CUT cap-throw window is testable.
    private manifestPayloadCapBytes = MANIFEST_PAYLOAD_CAP_BYTES;
    private bootstrapManifestMeta: BootstrapStatus["manifest"];
    private lastArrivalMs = 0;
    private docsSinceSnapshot = 0;
    private quiescentChecks = 0;
    private bootstrapTimers: ReturnType<typeof setTimeout>[] = [];
    private snapshotTimer: ReturnType<typeof setInterval> | undefined;
    /**
     * A snapshot publisher check held back while the advisory watch waits
     * (advisoryIgnorePending); it runs once the watch answers or detaches.
     */
    private deferredSnapshotTick: (() => void) | undefined;
    private supersessionTimer: ReturnType<typeof setInterval> | undefined;
    private verifiedRetirementTimer: ReturnType<typeof setTimeout> | undefined;
    private quiescenceTimer: ReturnType<typeof setInterval> | undefined;
    private bootstrapWaiters: Array<(result: { verified: boolean }) => void> =
        [];
    /** Settles once the bootstrap decision (run, fall back, resume) is made. */
    private bootstrapDecision: Promise<void> = Promise.resolve();
    /** Cancels and joins the per-open bootstrap task during close/reopen. */
    private bootstrapAbortController?: AbortController;
    /**
     * Ends this open's snapshot discovery, without an error, when readiness
     * proved the view first (the bootstrap cut, onReadinessComplete). Not
     * the close signal: that one still rejects. Created by startBootstrap,
     * reset in open().
     */
    private discoveryAbortController: AbortController | undefined;
    /** This open's bootstrap was cut (onReadinessComplete); reset in open(). */
    private bootstrapCut: boolean | undefined;
    /** True only after a VERIFIED retirement (never for quiescence arming). */
    private bootstrapVerified = false;
    /** Human-readable summary of the last bootstrap fallback, for status. */
    private bootstrapFailure: string | undefined;
    /**
     * Per-open, diagnostic-only callback and clocks. These are supplied via
     * SharedFsInternalOpenArgs and are never part of the serialized program.
     */
    private bootstrapTelemetry:
        | ((event: BootstrapTelemetryEvent) => void)
        | undefined;
    private bootstrapTelemetryNow: (() => number) | undefined;
    private bootstrapTelemetryOpenStartedAtMs: number | undefined;
    private bootstrapTelemetryLastAtMs = 0;
    private bootstrapTelemetryDocumentsOpenStartedAtMs: number | undefined;
    private bootstrapTelemetryManifestStartedAtMs: number | undefined;
    private bootstrapTelemetrySegmentsStartedAtMs: number | undefined;
    private bootstrapTelemetryOverlayInstallStartedAtMs: number | undefined;
    private bootstrapTelemetryOverlayReadyAtMs: number | undefined;
    private bootstrapTelemetryPendingDrainedAtMs: number | undefined;
    private bootstrapTelemetryPendingDrainedEmitted = false;
    private bootstrapTelemetryOverlayRetiredEmitted = false;
    private bootstrapTelemetryWriteReadyEmitted = false;
    private bootstrapTelemetryFallbackEmitted = false;
    private bootstrapTelemetryAbortedEmitted = false;
    /** Serializes bootstrap state-file writes. */
    private stateWriteChain: Promise<unknown> = Promise.resolve();
    /**
     * Serializes the durable marker plus its matching in-memory readiness
     * transition. Lifecycle entry points block new transitions and drain this
     * chain before changing generations, so a transition either commits and
     * reports success or makes no durable change.
     */
    private writeReadinessTransitionChain: Promise<unknown> = Promise.resolve();
    private writeReadinessLifecycleBlocked = false;
    /**
     * Counts drop() calls. A write-ready flip whose sidecar write was in
     * flight when a drop began does not flip (commitWriteReady).
     */
    private dropRequests = 0;
    private snapshotRunning = false;
    private snapshotRunningGeneration: number | undefined;
    private sweepRunningGeneration: number | undefined;
    /** Last arrival authored by ANOTHER peer (local writes excluded). */
    private lastRemoteArrivalMs = 0;
    /**
     * Advisory ignore patterns the automatic snapshot publisher embeds in
     * manifests (set by the policy layer; explicit snapshotWrite options
     * win).
     */
    advisoryIgnorePublish: string[] | undefined;
    /**
     * Advisory ignore patterns carried by the ACCEPTED bootstrap
     * manifest, valid-compiled; the policy layer reads these to cover the
     * bootstrap window until /.artifactignore is readable.
     */
    bootstrapAdvisoryIgnorePatterns: string[] | undefined;
    /**
     * Written by the policy layer only (attachIgnorePolicy,
     * detachIgnorePolicy, its settle): undefined with no engine attached,
     * false while an engine that takes advisory patterns is undecided, and
     * true once it took the rules file or concluded it absent, or for an
     * engine that never takes them. Only false runs a cut bootstrap's
     * advisory watch.
     */
    ignorePolicySettled: boolean | undefined;
    /** The advisory watch of a cut bootstrap (watchAdvisoryIgnorePatterns). */
    private advisoryIgnoreWatch: AdvisoryIgnoreWatch | undefined;
    /**
     * Set only by the constructor, which borsh bypasses: a program loaded
     * from an address never has it, whichever API opens it, so every such
     * open is an address open (fail-closed write readiness, no genesis).
     */
    private constructedLocally?: boolean;
    /** A genesis refresh is queued and has not reached its put yet. */
    private emptyManifestRefreshQueued?: boolean;
    /** Re-publishes the genesis per peer session (see publishEmptyManifest). */
    private emptyManifestListener?: (event: any) => void;

    constructor(
        properties: {
            id?: Uint8Array;
            rootKey?: PublicSignKey;
            /**
             * Sealed ingest-tier artifact-ignore directory names —
             * IMMUTABLE once the filesystem exists (they are part of the
             * address). Defaults to DEFAULT_SEALED_IGNORED_NAMES; pass []
             * to opt out entirely.
             */
            sealedIgnoredNames?: string[];
        } = {}
    ) {
        super();
        this.id = properties.id ?? randomBytes(32);
        this.trustGraph = properties.rootKey
            ? new TrustedNetwork({
                  id: this.id,
                  rootTrust: properties.rootKey,
              })
            : undefined;
        this.sealedIgnoredNames = [
            ...new Set(
                properties.sealedIgnoredNames ?? DEFAULT_SEALED_IGNORED_NAMES
            ),
        ].sort();
        // v9.2: the readiness RPC (v9.1 added FileVersion mode and mtime).
        // The salt bump guarantees older peers can never attach to the same
        // log and fail confusingly mid-replication.
        this.entries = new Documents({
            id: sha256Sync(concat([this.id, fromString("/shared-fs/v9.2")])),
        });
        this.readiness = new RPC();
        this.constructedLocally = true;
    }

    async beforeOpen(
        node: ProgramClient,
        options?: ProgramInitializationOptions<SharedFsOpenArgs, this>
    ): Promise<void> {
        // ProgramHandler registers a program during super.beforeOpen(). Reject
        // unsafe reclaim first so an address-loaded instance never poisons
        // the handler cache or enters partially initialized cleanup.
        validateBlockStoreAccess(options?.args, localBlockStoreSafety(node));
        validateWriteReadiness(options?.args);
        await super.beforeOpen(node, options);
    }

    private detachEmptyManifestListener() {
        if (this.emptyManifestListener) {
            // main-event 1.0.3-1.0.4 (still allowed by @libp2p/interface's
            // ^1.0.1) remove only their own record of the listener here and
            // leave the registered wrapper attached. The maintenance abort
            // signal and the identity check keep this correct there.
            this.node.services.pubsub.removeEventListener(
                "subscribe",
                this.emptyManifestListener
            );
            this.emptyManifestListener = undefined;
        }
    }

    private detachTrustChangeListener() {
        if (this.trustChangeListener && this.trustGraph) {
            this.trustGraph.trustGraph.events.removeEventListener(
                "change",
                this.trustChangeListener
            );
            this.trustChangeListener = undefined;
        }
    }

    private beginLifecycleRequest(kind: "open" | "close"): number {
        this.lifecycleRequestGeneration =
            (this.lifecycleRequestGeneration ?? 0) + 1;
        const requestGeneration = this.lifecycleRequestGeneration;
        this.writeReadinessLifecycleBlocked = true;
        // The readiness responder stops answering at once; its state stays
        // maintained until the close transition persists or drops it.
        this.readinessRuntime?.block();

        const lifecycleError = new SharedFsError(
            "ECLOSED",
            kind === "close"
                ? "filesystem closed while background work was running"
                : "filesystem reopened while background work was running"
        );
        this.maintenanceAbortController?.abort(lifecycleError);
        this.bootstrapAbortController?.abort(lifecycleError);
        this.gcSchedulerGeneration = (this.gcSchedulerGeneration || 0) + 1;
        this.disposalContentGeneration =
            (this.disposalContentGeneration ?? 0) + 1;
        // Both close and open-on-open invalidate namespace plans
        // synchronously. The serialized transition drains their admitted
        // work before any counter, waiter, or chain is reset.
        this.localNamingFenceEpoch = (this.localNamingFenceEpoch ?? 0) + 1;
        for (const resolve of (
            this.mountNamespaceFenceReleaseWaiters ?? []
        ).splice(0)) {
            resolve();
        }
        this.clearBootstrapTimers();
        this.stopAdvisoryIgnoreWatch();

        if (this.changeListener) {
            this.entries.events.removeEventListener(
                "change",
                this.changeListener
            );
            this.changeListener = undefined;
        }
        this.detachEmptyManifestListener();
        // Trust invalidation remains active while admitted appends drain.
        // Detach it only when the owning open generation actually retires.
        if (this.guardFlushTimer) {
            clearTimeout(this.guardFlushTimer);
            this.guardFlushTimer = undefined;
        }
        if (kind === "close") {
            this.writeReadinessWaiters ??= [];
            const readinessError = new SharedFsError(
                "ECLOSED",
                "filesystem closed while awaiting write readiness"
            );
            for (const waiter of this.writeReadinessWaiters.splice(0)) {
                waiter.reject(readinessError);
            }
        }
        return requestGeneration;
    }

    private enqueueLifecycleTransition<T>(
        transition: () => Promise<T>,
        requirePriorSuccess: boolean
    ): Promise<T> {
        this.lifecycleTransitionChain ??= Promise.resolve();
        const prior = this.lifecycleTransitionChain;
        const run = requirePriorSuccess
            ? prior.then(() => transition())
            : prior.then(
                  () => transition(),
                  () => transition()
              );
        this.lifecycleTransitionChain = run;
        return run;
    }

    private assertLifecycleRequestActive(requestGeneration: number) {
        if (requestGeneration !== this.lifecycleRequestGeneration) {
            throw new SharedFsError(
                "ECLOSED",
                "filesystem open was superseded by a newer lifecycle request"
            );
        }
    }

    async open(args?: SharedFsOpenArgs): Promise<void> {
        if (
            this.lifecycleRequestedState === "opening" ||
            this.lifecycleRequestedState === "open"
        ) {
            throw new SharedFsError(
                "EINVAL",
                "filesystem is already open or has an open request in flight"
            );
        }
        // Validate before beginning a lifecycle request. A rejected unsafe
        // reclaim configuration must leave this program immediately reusable.
        validateBlockStoreAccess(args, localBlockStoreSafety(this.node));
        validateWriteReadiness(args);
        const requestGeneration = this.beginLifecycleRequest("open");
        this.lifecycleRequestedState = "opening";
        try {
            await this.enqueueLifecycleTransition(
                () => this.openLifecycleTransition(args, requestGeneration),
                true
            );
            if (this.lifecycleRequestGeneration === requestGeneration) {
                this.lifecycleRequestedState = "open";
            }
        } catch (error) {
            if (this.lifecycleRequestGeneration === requestGeneration) {
                // A failed/partially-open transition requires close cleanup
                // before another open may reset ownership.
                this.lifecycleRequestedState = "open";
            }
            throw error;
        }
    }

    private async openLifecycleTransition(
        args: SharedFsOpenArgs | undefined,
        lifecycleRequestGeneration: number
    ): Promise<void> {
        this.assertLifecycleRequestActive(lifecycleRequestGeneration);
        const internalArgs = args as SharedFsInternalOpenArgs | undefined;
        // A program loaded from an address has seen none of the data,
        // whichever API opens it: never a creator.
        const addressOpen =
            internalArgs?.addressOpen === true ||
            this.constructedLocally !== true;
        const partialWriteOverride =
            addressOpen && args?.allowPartialWrites === true;
        // A previous generation may still be inside remote snapshot discovery.
        // Cancel and join it before resetting any state: otherwise its late
        // fallback can recreate the sidecar directory after close/reopen.
        const previousBootstrapController = this.bootstrapAbortController;
        previousBootstrapController?.abort(
            new SharedFsError(
                "ECLOSED",
                "filesystem reopened while bootstrap was running"
            )
        );
        if (
            previousBootstrapController &&
            (this.bootstrapPhase === "fetching" ||
                this.bootstrapPhase === "overlay-active")
        ) {
            this.emitBootstrapAbortedOnce(
                this.openGeneration,
                previousBootstrapController.signal
            );
        }
        this.bootstrapAbortController = undefined;
        this.bootstrapDecision ??= Promise.resolve();
        await this.bootstrapDecision.catch(() => {});
        this.assertLifecycleRequestActive(lifecycleRequestGeneration);
        await this.drainMaintenanceTasks();
        this.assertLifecycleRequestActive(lifecycleRequestGeneration);
        this.writeReadinessTransitionChain ??= Promise.resolve();
        this.stateWriteChain ??= Promise.resolve();
        this.clearBootstrapTimers();
        for (const waiter of this.writeReadinessWaiters ?? []) {
            waiter.reject(
                new SharedFsError(
                    "ECLOSED",
                    "filesystem reopened while awaiting write readiness"
                )
            );
        }
        await this.writeReadinessTransitionChain;
        this.assertLifecycleRequestActive(lifecycleRequestGeneration);
        let pendingStateWrites: Promise<unknown>;
        do {
            pendingStateWrites = this.stateWriteChain;
            await pendingStateWrites;
            this.assertLifecycleRequestActive(lifecycleRequestGeneration);
        } while (pendingStateWrites !== this.stateWriteChain);
        await this.drainAdmittedMutationWork();
        this.assertLifecycleRequestActive(lifecycleRequestGeneration);
        // FIRST, before trust-graph/bootstrap/storage awaits: a handle for an
        // existing address must never inherit a stale ready bit from a prior
        // open generation. No caller can race a mutation through this gate.
        const openGeneration = (this.openGeneration || 0) + 1;
        this.detachTrustChangeListener();
        this.openGeneration = openGeneration;
        this.maintenanceAbortController = new AbortController();
        this.bootstrapTelemetry = internalArgs?.bootstrapTelemetry;
        this.bootstrapTelemetryNow = this.bootstrapTelemetry
            ? (args?.clock ?? Date.now)
            : undefined;
        this.bootstrapTelemetryOpenStartedAtMs = undefined;
        this.bootstrapTelemetryLastAtMs = 0;
        this.bootstrapTelemetryDocumentsOpenStartedAtMs = undefined;
        this.bootstrapTelemetryManifestStartedAtMs = undefined;
        this.bootstrapTelemetrySegmentsStartedAtMs = undefined;
        this.bootstrapTelemetryOverlayInstallStartedAtMs = undefined;
        this.bootstrapTelemetryOverlayReadyAtMs = undefined;
        this.bootstrapTelemetryPendingDrainedAtMs = undefined;
        this.bootstrapTelemetryPendingDrainedEmitted = false;
        this.bootstrapTelemetryOverlayRetiredEmitted = false;
        this.bootstrapTelemetryWriteReadyEmitted = false;
        this.bootstrapTelemetryFallbackEmitted = false;
        this.bootstrapTelemetryAbortedEmitted = false;
        this.writeReadyDispatched = false;
        if (this.bootstrapTelemetry) {
            const atMs = this.bootstrapTelemetryNow!();
            this.bootstrapTelemetryOpenStartedAtMs = atMs;
            const bootstrapArg = args?.bootstrap;
            const mode =
                bootstrapArg === false
                    ? ("off" as const)
                    : typeof bootstrapArg === "object"
                      ? (bootstrapArg.mode ?? "auto")
                      : ("auto" as const);
            this.emitBootstrapTelemetry({
                type: "open:start",
                atMs: 0,
                addressOpen,
                mode,
            });
        }
        this.writesReady = !addressOpen || partialWriteOverride;
        this.partialWriteOverride = partialWriteOverride;
        this.readinessWarmOpen = false;
        this.readinessFreshnessReported = undefined;
        this.writeReadinessRequired = addressOpen && !partialWriteOverride;
        this.viewProven = !addressOpen;
        this.writeReadinessDecisionSettled =
            !addressOpen || partialWriteOverride;
        this.writeReadinessSource = undefined;
        this.readinessRequestTimeoutMs =
            args?.writeReadiness?.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
        this.requireFreshOnReopen =
            args?.writeReadiness?.requireFreshOnReopen === true;
        this.machineLabel = args?.machineLabel || "unknown-machine";
        // Default to a full replica: every mount serves the whole namespace
        // from its local index, and a writer must never see its own files
        // pruned because it is not a leader for them.
        this.replicate =
            args?.replicate === undefined ? { factor: 1 } : args.replicate;
        // Unconditional (borsh bypasses field initializers on
        // address-opened programs — a conditional assignment here left
        // remote chunk fetch silently DISABLED for every peer that opened
        // an existing address with default options).
        this.remoteChunkFetch = { timeoutMs: REMOTE_CHUNK_FETCH_TIMEOUT_MS };
        if (args?.remoteChunkFetch === false) {
            this.remoteChunkFetch = false;
        } else if (
            typeof args?.remoteChunkFetch === "object" &&
            args.remoteChunkFetch.timeoutMs
        ) {
            this.remoteChunkFetch = {
                timeoutMs: args.remoteChunkFetch.timeoutMs,
            };
        }
        // Readiness state of this generation. The directory and address are
        // captured now: the persist step runs after super.close() and must
        // not read this.node. Persisted structures are read and unlinked
        // beside the trust graph's open, and before the entries store
        // ingests.
        this.readinessRuntime?.disposeWithoutPersist();
        this.readinessRuntime = undefined;
        const readinessRuntime = await ReadinessRuntime.create({
            address: this.address.toString(),
            directory: (this.node as any)?.directory as string | undefined,
            stores: {
                namespace: logIdOf(this.entries),
                trust: this.trustGraph
                    ? logIdOf(this.trustGraph.trustGraph)
                    : undefined,
            },
            ports: {
                // `to` is a key, or a hashcode for the joiner's sessions.
                send: (message, to) =>
                    this.readiness.send(message, { to: [to] }),
                provenance: () => this.readinessProvenance(),
            },
            program: this,
        });
        this.readinessRuntime = readinessRuntime;
        this.assertLifecycleRequestActive(lifecycleRequestGeneration);
        // The trust tap listens before the trust log opens, so every batch
        // that log replicates dispatches its change event.
        if (this.trustGraph) {
            readinessRuntime.attachTrust(this.trustGraph.trustGraph);
            // Its own refusals tell the readiness runtime why, as
            // canPerformEntry's do: a wrapper of this instance's canPerform,
            // which the open binds (no borsh field).
            installTrustRejectionNotes(
                this.trustGraph,
                () => this.readinessRuntime
            );
        }
        // The trust graph is tiny and gates every write; always keep a full
        // copy so signature checks never depend on which peer holds a relation.
        await this.trustGraph?.open({
            replicate: { factor: 1 } as any,
        });
        this.assertLifecycleRequestActive(lifecycleRequestGeneration);
        if (this.trustGraph) {
            // TrustedNetwork.open replaces trustGraph.trustGraph with the
            // instance node.open returned: seed the tap there by a scan
            // that starts after the attach.
            readinessRuntime.startTrust(this.trustGraph.trustGraph);
        }
        this.clock = args?.clock ?? Date.now;
        this.skipHorizonMs = Math.max(
            5 * 60 * 1000,
            args?.dedupSkipHorizonMs ?? DEFAULT_SKIP_HORIZON_MS
        );
        // Borsh deserialization bypasses the constructor, so per-instance
        // state must be (re)initialized here, not in field initializers.
        this.versionPins = new Map();
        this.gcSuppressed = new Set();
        this.memoryLedger = undefined;
        this.versionRowCache = new Map();
        this.headMetaMemo = new Map();
        this.namingRowCache = new Map();
        this.cacheEpochs = new Map();
        // Never reuse a generation on the same program instance. Public
        // reads are not lifecycle-owned and a row query that already
        // returned can finish after close -> reopen; a reset to zero would
        // let that old fill alias a fresh zero epoch and warm the new caches
        // with its previous-session snapshot.
        this.cacheGlobalEpoch = (this.cacheGlobalEpoch ?? 0) + 1;
        this.slotSweepCache = new Map();
        this.slotPointCache = new BoundedSlotPointCache();
        // Subscribers survive an open-on-open; the reset tells them the
        // cleared caches may now serve a different view.
        this.namespaceListeners ??= new Set();
        this.namespaceReportedIds = new Set();
        this.resetNamespaceTracking();
        this.namespaceLookupQueue = new Map();
        this.emitNamespaceReset();
        this.writeBatchChain = Promise.resolve();
        this.mountNamespaceMutationChain = Promise.resolve();
        this.mountNamespaceFenceActive = false;
        this.ordinaryNamingAppendsInFlight = 0;
        this.ordinaryNamingDrainWaiters = [];
        for (const resolve of this.mountNamespaceFenceReleaseWaiters ?? []) {
            resolve();
        }
        this.mountNamespaceFenceReleaseWaiters = [];
        // Never reset this counter on reopen. An ordinary operation may have
        // captured the previous generation before close without reaching its
        // final append admission yet; monotonic invalidation prevents that
        // stale plan from aliasing a freshly opened generation.
        this.localNamingFenceEpoch = (this.localNamingFenceEpoch ?? 0) + 1;
        this.disposalPreparationRunning = false;
        this.disposalPreparationRunningGeneration = undefined;
        this.trustVerdicts = new Map();
        this.trustVerdictEpoch = (this.trustVerdictEpoch ?? 0) + 1;
        this.pendingGuardVersions = new Map();
        this.pendingGuardNaming = new Map();
        this.guardIngestTasks = new Set();
        this.guardFlushPromise = undefined;
        // A fire-and-forget guard call can span close -> reopen on the same
        // program instance. Preserve its count so its eventual `finally`
        // cannot underflow a freshly reset counter or hide newer guard work.
        this.guardIngestBusy ??= 0;
        this.bootstrapPhase = "off";
        // Even an armed-to-armed reopen is a new guard lifecycle: no async
        // decision from an older open may publish into this generation.
        this.guardLifecycleGeneration =
            (this.guardLifecycleGeneration ?? 0) + 1;
        this.setGuardArmed(true);
        this.overlayNaming = new Map();
        this.overlayVersions = new Map();
        this.overlaySweep = new Map();
        this.overlayDocs = new Map();
        this.overlayPending = new Map();
        this.bootstrapManifestMeta = undefined;
        this.lastArrivalMs = 0;
        this.lastRemoteArrivalMs = 0;
        this.docsSinceSnapshot = 0;
        this.quiescentChecks = 0;
        this.clearBootstrapTimers();
        this.bootstrapWaiters = [];
        this.writeReadinessWaiters = [];
        this.bootstrapVerified = false;
        this.bootstrapFailure = undefined;
        this.discoveryAbortController = undefined;
        this.bootstrapCut = false;
        this.stopAdvisoryIgnoreWatch();
        this.stateWriteChain ??= Promise.resolve();
        this.writeReadinessTransitionChain ??= Promise.resolve();
        this.snapshotRunning = false;
        this.snapshotRunningGeneration = undefined;
        this.sweepRunningGeneration = undefined;
        this.gcRunning = false;
        this.gcRunningGeneration = undefined;
        this.gcConsecutiveFailures = 0;
        this.gcFollowUpGateRetries = 0;
        this.gcSnapshotDeferrals = 0;
        this.gcPeerEvidenceWarned = false;
        this.gcPermanentSkipWarned = false;
        this.gcLastRun = undefined;
        // Injectable rng for the schedule's jitter draws (test-only).
        this.gcRng = (args as any)?.gcRng ?? Math.random;
        this.maintenanceTasks = new Set();
        this.foregroundMutationTasks = new Set();
        this.snapshotBlockStoreChain = Promise.resolve();
        this.segmentLedgerChain = Promise.resolve();
        this.segmentLedgerRuntime = createSegmentLedgerRuntime();
        this.segmentLedgerReconciled = false;
        this.segmentReapFailureCycles = 0;
        this.segmentGraceWarned = false;
        this.manifestPayloadCapBytes =
            (args as any)?.manifestPayloadCapBytes ??
            MANIFEST_PAYLOAD_CAP_BYTES;
        this.advisoryIgnorePublish = undefined;
        this.bootstrapAdvisoryIgnorePatterns = undefined;
        const bootstrapArg = args?.bootstrap;
        this.bootstrapConfig = {
            ...BOOTSTRAP_DEFAULTS,
            ...(typeof bootstrapArg === "object" ? bootstrapArg : {}),
            mode:
                bootstrapArg === false
                    ? ("off" as const)
                    : typeof bootstrapArg === "object"
                      ? (bootstrapArg.mode ?? "auto")
                      : "auto",
        };
        this.blockStoreAccess = args?.blockStoreAccess ?? "unknown";
        this.snapshotConfig = {
            ...SNAPSHOT_DEFAULTS,
            disabled: false,
            ...(args?.snapshot ?? {}),
        };
        this.gcScheduleConfig = this.parseGcScheduleConfig(args?.gc);
        if (this.guardFlushTimer) {
            clearTimeout(this.guardFlushTimer);
            this.guardFlushTimer = undefined;
        }
        // ANY current-generation trust-graph change invalidates cached AND
        // pending verdicts, including during entries.open replay. This adds
        // no stale-cache window to revocation; it is not a globally atomic
        // revocation barrier. Deduped like the entries change listener below.
        if (this.trustGraph) {
            this.detachTrustChangeListener();
            const trustOpenGeneration = this.openGeneration;
            const trustChangeListener = () => {
                if (
                    this.trustChangeListener !== trustChangeListener ||
                    trustOpenGeneration !== this.openGeneration
                ) {
                    return;
                }
                this.trustVerdictEpoch++;
                this.trustVerdicts.clear();
                if (this.disposalPreparationRunning) {
                    this.disposalContentGeneration++;
                }
                // The readiness join's trust epoch moves: parked hashes and
                // contained peers' trust are checked again (G2-10).
                this.readinessRuntime?.onTrustChange();
                // A held manifest's signer may be trusted now.
                void this.evaluateAdvisoryIgnoreWatch();
            };
            this.trustChangeListener = trustChangeListener;
            this.trustGraph.trustGraph.events.addEventListener(
                "change",
                trustChangeListener
            );
        }
        // The persisted state is read BEFORE the entries store opens: an
        // interrupted-bootstrap marker must disarm the resurrection guard
        // ahead of any listener registration or ingest, REGARDLESS of the
        // configured bootstrap mode — a partial store must never judge
        // removals.
        const persisted = await this.readBootstrapState();
        this.assertLifecycleRequestActive(lifecycleRequestGeneration);
        const marker = persisted.bootstrap;
        this.writeReadinessSource = persisted.writeReadySource;
        const trustedWarmWriteReady =
            addressOpen &&
            this.isFullReplica() &&
            persisted.writeReady &&
            persisted.writeReadySource !== undefined &&
            marker === undefined;
        if (trustedWarmWriteReady) {
            // The marker is written only by a creating open, a previous
            // full-replica open's readiness decision (with its proof) or
            // assumeComplete(). Missing/unreadable state and any
            // interrupted-bootstrap marker remain fail-closed.
            this.viewProven = true;
            this.writeReadinessDecisionSettled = true;
            this.readinessWarmOpen = true;
            if (this.requireFreshOnReopen && !partialWriteOverride) {
                // Gated until the freshness check holds (M2): the view is
                // proven, so the resurrection guard stays armed, and the
                // sidecar keeps its proof and source for the flip
                // (onReadinessFresh). No join runs (startReadinessJoin).
                this.writesReady = false;
                this.writeReadinessRequired = true;
                this.writeReadinessSource = undefined;
            } else {
                this.writesReady = true;
                this.writeReadinessRequired = false;
            }
        }
        if (addressOpen && !trustedWarmWriteReady) {
            // Clear any proof from an earlier full-replica generation before
            // replication/bootstrap can fail or the caller can return. This
            // is especially important when the same directory is reopened as
            // an observer: a later full reopen must not trust observer state.
            // `hlcProved` stays: it only shapes the next join's gap estimate
            // (design 4.10).
            await this.writeBootstrapState(
                {
                    writeReady: false,
                    writeReadySource: null,
                    proof: null,
                },
                openGeneration,
                true
            );
            this.assertLifecycleRequestActive(lifecycleRequestGeneration);
            this.writeReadinessSource = undefined;
        }
        if (addressOpen && !trustedWarmWriteReady) {
            // An unproven address-open must not mutate shared history through
            // the internal resurrection guard either. Public writes and GC
            // are already gated; Guard D is armed together with write
            // readiness below.
            this.setGuardArmed(false);
        }
        // A creating open has nothing to bootstrap from, and returns with its
        // genesis published (see publishEmptyManifest).
        const bootstrapCandidate =
            addressOpen &&
            this.bootstrapConfig.mode !== "off" &&
            this.isFullReplica();
        const preOpenCrashMarker =
            addressOpen &&
            !trustedWarmWriteReady &&
            marker === undefined &&
            bootstrapCandidate;
        if (preOpenCrashMarker) {
            // entries.open() may ingest a prefix before it resolves, and a
            // non-empty store without a marker would look warm to
            // startBootstrap. Persist the crash marker first and hand the
            // bootstrap an "active" marker, so the bootstrap still runs over
            // such a prefix. Content stored before this open (this open has
            // no warm proof, so it may be partial) makes it a resumed
            // bootstrap: a failed bootstrap stays gated in the unverified
            // posture instead of abandoning to a plain join. A prefix this
            // open received is a fresh join's and does not (see
            // contentStoredBeforeOpen). A crash before readiness leaves the
            // on-disk marker that keeps a later reopen (even with bootstrap
            // off) of a store with content fail-closed; a store with none
            // holds nothing partial, and that reopen is a plain join.
            // Successful readiness clears the marker through the serialized,
            // crash-safe state update.
            await this.writeBootstrapState(
                { bootstrap: "active" },
                openGeneration,
                true
            );
            this.assertLifecycleRequestActive(lifecycleRequestGeneration);
        }
        const bootstrapMarker = preOpenCrashMarker ? "active" : marker;
        this.preOpenContent =
            bootstrapMarker === "active"
                ? { generation: openGeneration }
                : undefined;
        // Replication is ALWAYS announced at open. An earlier design
        // deferred the announcement until the snapshot overlay installed
        // (to keep ingest off the install's critical path), but an
        // observer-to-replicator upgrade broadcast over a still-forming
        // relayed mesh proved lossy in cross-network interop — the joiner
        // stayed a silent observer. The overlay install runs beside the
        // ingest instead; it is chunked with yields and still lands in
        // low single-digit seconds.
        // A fresh full address-open runs the readiness join once it opened
        // (startReadinessJoin), a warm full-replica open its freshness
        // check (startReadinessFreshness), gated or not.
        const freshFullJoin =
            addressOpen &&
            this.writeReadinessRequired &&
            this.isFullReplica() &&
            !this.readinessWarmOpen;
        const warmFullCheck =
            this.readinessWarmOpen === true && !partialWriteOverride;
        const openProfileTelemetry = internalArgs?.openProfileTelemetry;
        const entrySyncProfile = openProfileTelemetry
            ? (event: SharedFsSyncProfileEvent) => {
                  if (isSharedFsOpenProfileEvent(event)) {
                      emitSharedFsOpenProfile(openProfileTelemetry, event);
                  }
              }
            : undefined;
        // SharedLog retains this exact public SyncOptions object. Delete the
        // temporary diagnostic sink as soon as open resolves so steady-state
        // replication pays no diagnostic timing/callback overhead.
        const entrySyncOptions: {
            rawExchangeHeads: true;
            profile?: (event: SharedFsSyncProfileEvent) => void;
        } = { rawExchangeHeads: true, profile: entrySyncProfile };
        // The namespace structures file is gone durably before the store
        // ingests (taken since the runtime was created). The namespace tap
        // buffers from before ingest starts; it restores or seeds once
        // entries.open() resolves. The readiness RPC opens beside the store
        // (its topic is known up front) and is joined after it.
        await readinessRuntime.whenTaken();
        this.assertLifecycleRequestActive(lifecycleRequestGeneration);
        // A fresh full address-open runs the joiner's coordinator later
        // (startReadinessJoin), a warm full-replica open the same coordinator
        // for its freshness check; what peers announce from here on is a
        // sign of life it counts.
        readinessRuntime.attachNamespace(this.entries, {
            join: freshFullJoin || warmFullCheck,
        });
        const readinessOpen = this.readiness.open({
            topic: toBase64(
                sha256Sync(concat([this.id, fromString(READINESS_TOPIC_SALT)]))
            ),
            queryType: ReadinessMessage,
            responseType: ReadinessMessage,
            responseHandler: (message, context) => {
                // One-way messages only: the handler never responds. The
                // envelope's size bounds a joiner session's answers.
                readinessRuntime.onMessage(
                    message,
                    context.from,
                    context.message?.data?.byteLength
                );
                return undefined;
            },
        });
        // Rethrown by the await after the change listener registers; never
        // unhandled.
        readinessOpen.catch(() => {});
        if (this.bootstrapTelemetry) {
            const clockMs = this.bootstrapTelemetryNow!();
            this.bootstrapTelemetryDocumentsOpenStartedAtMs = clockMs;
            this.emitBootstrapTelemetry({
                type: "documents-open:start",
                atMs: this.bootstrapTelemetryElapsed(clockMs),
            });
        }
        // persistLocalWrites state. Program events outlive open(), so
        // replicas are tracked from before the store opens.
        this.localWrites = new Map();
        this.localChunkReceipts = new Map();
        this.remoteReplicaSeen = false;
        const selfKey = this.node.identity.publicKey;
        let wake = () => {};
        const onReplication = (event?: any) => {
            const key = event?.detail?.publicKey;
            if (
                event?.type === "replicator:join" &&
                key &&
                !selfKey.equals(key)
            )
                this.remoteReplicaSeen = true;
            wake();
            this.replicationEvent = new Promise((resolve) => (wake = resolve));
        };
        // A removed or replaced id aborts a delivery that may name it.
        (this.restartLocalWrites = () => {
            this.localWritesRestart?.abort();
            this.localWritesRestart = new AbortController();
            onReplication();
        })();
        const lifecycle = this.maintenanceAbortController!.signal;
        for (const type of REPLICATION_EVENTS)
            this.entries.log.events.addEventListener(type, onReplication, {
                signal: lifecycle,
            });
        // Close settles a waiting fence: maintenance tasks are joined.
        lifecycle.addEventListener("abort", () => wake());
        try {
            await this.entries.open({
                type: SharedFsEntry,
                replicate: this.replicate as any,
                replicas: { min: 3 },
                // Never prune locally authored entries, even when this peer is
                // not a replicator for them (e.g. replicate: false).
                keep: "self",
                canPerform: (operation) => this.canPerformEntry(operation),
                // Raw exchange-heads: senders ship raw entry blocks and the
                // receiver batch-computes CIDs and batch-verifies signatures
                // (via the wasm verifier when available), marking entries
                // preverified — canPerform still runs per entry. Negotiated
                // per connection with a compatible fallback, this is the
                // cheap half of fast cold joins.
                sync: entrySyncOptions,
                index: {
                    type: IndexableSharedFsEntry,
                },
            });
            this.assertLifecycleRequestActive(lifecycleRequestGeneration);
            if (this.bootstrapTelemetry) {
                const clockMs = this.bootstrapTelemetryNow!();
                this.emitBootstrapTelemetry({
                    type: "documents-open:end",
                    atMs: this.bootstrapTelemetryElapsed(clockMs),
                    durationMs: this.bootstrapTelemetryDuration(
                        this.bootstrapTelemetryDocumentsOpenStartedAtMs ??
                            clockMs,
                        clockMs
                    ),
                });
            }
        } catch (error) {
            // Join the RPC open on failure too, so it cannot subscribe after
            // a close has already run.
            await Promise.allSettled([readinessOpen]);
            throw error;
        } finally {
            delete entrySyncOptions.profile;
            // Native defaults clone SyncOptions before SharedLog retains it.
            // Clear that clone too, but only when it still contains OUR sink;
            // never erase a future/user-owned replacement.
            const retainedSync = (this.entries.log as any)?._logProperties
                ?.sync as
                | {
                      profile?: (event: SharedFsSyncProfileEvent) => void;
                  }
                | undefined;
            if (retainedSync && retainedSync.profile === entrySyncProfile) {
                delete retainedSync.profile;
            }
        }
        if (lifecycleRequestGeneration !== this.lifecycleRequestGeneration) {
            // About to throw: join the RPC open first, as above.
            await Promise.allSettled([readinessOpen]);
        }
        this.assertLifecycleRequestActive(lifecycleRequestGeneration);
        readinessRuntime.startNamespace();
        // Cache maintenance runs on every peer; the resurrection guard only
        // on full replicas (and only while armed — see guardArmed).
        // Registering a change consumer also makes Documents materialize
        // removed VALUES on delete. Deduped so a close→reopen of the same
        // instance never stacks listeners.
        const changeListener = (event: any) => {
            // Removing a listener may not detach it (main-event 1.0.4 and
            // earlier register a wrapper, then remove the original), so a
            // listener from an earlier open of this instance can still fire,
            // and would apply this open's changes twice to its caches,
            // watchers and arrival times.
            if (this.changeListener !== changeListener) {
                return;
            }
            const added = event?.detail?.added ?? [];
            const removed = event?.detail?.removed ?? [];
            if (
                this.disposalPreparationRunning &&
                [added, removed].some((values) =>
                    values.some(
                        (value: unknown) =>
                            value instanceof NamingEvent ||
                            value instanceof FileVersion ||
                            value instanceof FileChunk
                    )
                )
            ) {
                this.disposalContentGeneration++;
            }
            if (
                this.advisoryIgnoreWatch &&
                added.some(
                    (value: unknown) => value instanceof BootstrapManifest
                )
            ) {
                void this.evaluateAdvisoryIgnoreWatch();
            }
            this.lastArrivalMs = this.clock();
            const localKey = this.authorKey();
            // persistLocalWrites starts over when a recorded id is gone here
            // (a CUT, GC, a replicated delete: nothing left to deliver) or
            // put again (a chunk re-linked or written again): its old entry
            // is no head now, so no replica confirms it, and no removal is
            // listed for it.
            let restart = false;
            for (const value of removed) {
                restart = !!this.localWrites?.delete(value?.id) || restart;
                restart = this.localChunkReceipts.delete(value?.id) || restart;
            }
            for (const value of added) {
                restart = this.localChunkReceipts.delete(value?.id) || restart;
                restart ||= !!this.localWrites?.has(value?.id);
                // persistLocalWrites: this key's entries and the chunks its
                // versions name (shared by content, maybe appended elsewhere).
                // Not the snapshot manifest: maintenance, no user write.
                if (value?.authorKey === localKey) {
                    const write = { nodeId: value.nodeId };
                    for (const id of [...(value.chunkIds ?? []), value.id])
                        this.localWrites?.set(id, write);
                }
                if (
                    value instanceof NamingEvent ||
                    value instanceof FileVersion
                ) {
                    // Only metadata counts toward "documents changed";
                    // remote arrivals (not our own writes) drive the
                    // supersession-sweep pacing.
                    this.docsSinceSnapshot++;
                    if (value.authorKey !== localKey) {
                        this.lastRemoteArrivalMs = this.clock();
                    }
                }
            }
            if (restart) this.restartLocalWrites?.();
            this.applyCacheChanges(added, removed);
            this.watchHub?.ingest(added, removed);
            this.changesetHub?.ingest(added, removed);
            const removedMetadata = removed.some(
                (value) =>
                    value instanceof NamingEvent || value instanceof FileVersion
            );
            const overlayWasPending = this.overlayPending.size > 0;
            if (overlayWasPending) {
                for (const value of [...added, ...removed]) {
                    const id = (value as any)?.id;
                    if (typeof id === "string") {
                        this.overlayPending.delete(id);
                    }
                }
            }
            if (
                this.overlayPending.size === 0 &&
                (overlayWasPending || removedMetadata)
            ) {
                // Removals can arrive in a purge/compaction burst after the
                // last snapshot id was covered. Restart the quiet check for
                // each such event; additions do not shrink the local view and
                // therefore need not delay verified retirement.
                this.maybeRetireVerified(
                    this.openGeneration,
                    this.bootstrapAbortController?.signal,
                    removedMetadata
                );
            }
            if (this.guardArmed && this.isFullReplica()) {
                const task = this.guardAgainstLiveRemovals(removed);
                this.guardIngestTasks.add(task);
                void task.then(
                    () => this.guardIngestTasks.delete(task),
                    () => this.guardIngestTasks.delete(task)
                );
            }
        };
        this.changeListener = changeListener;
        this.entries.events.addEventListener("change", changeListener);
        // The readiness RPC is joined only now: no await separates
        // entries.open() from this registration, so no change dispatched
        // after the open misses the listener.
        await readinessOpen;
        this.assertLifecycleRequestActive(lifecycleRequestGeneration);
        this.bootstrapDecision = Promise.resolve();
        if (bootstrapCandidate) {
            const bootstrapAbortController = new AbortController();
            this.bootstrapAbortController = bootstrapAbortController;
            this.writeReadinessDecisionSettled = false;
            if (this.bootstrapConfig.mode === "require") {
                // "require" surfaces the failing stage to the opener
                // instead of falling back silently.
                try {
                    await this.startBootstrap(
                        bootstrapMarker,
                        openGeneration,
                        bootstrapAbortController.signal
                    );
                    this.assertLifecycleRequestActive(
                        lifecycleRequestGeneration
                    );
                } finally {
                    this.settleWriteReadinessDecision(
                        openGeneration,
                        lifecycleRequestGeneration
                    );
                }
            } else {
                const run = this.startBootstrap(
                    bootstrapMarker,
                    openGeneration,
                    bootstrapAbortController.signal
                ).catch(() => {
                    if (
                        bootstrapAbortController.signal.aborted ||
                        this.openGeneration !== openGeneration
                    ) {
                        return;
                    }
                    // startBootstrap chooses its posture on expected
                    // failures; an unexpected throw keeps the safe side:
                    // any marker-bearing open stays gated, even one whose
                    // store held nothing before it (judged fresh by
                    // contentStoredBeforeOpen).
                    if (
                        this.bootstrapPhase === "fetching" ||
                        this.bootstrapPhase === "off"
                    ) {
                        if (bootstrapMarker !== undefined) {
                            this.enterUnverified(openGeneration);
                        } else {
                            this.abandonBootstrap(openGeneration);
                        }
                    }
                });
                this.trackBootstrapDecision(
                    run,
                    openGeneration,
                    lifecycleRequestGeneration
                );
            }
        } else if (bootstrapMarker !== undefined) {
            // An unfinished bootstrap on disk, but this open is not a
            // candidate (mode off, or a partial replica). As in
            // startBootstrap, an "active" marker over a store that held no
            // content before this open left no partial doc set (typically a
            // session stopped before its bootstrap decided): a plain join.
            // Anything else holds the unverified posture until this open's
            // readiness proof or, failing one, until the store settles.
            const partial =
                bootstrapMarker === "unverified" ||
                (await this.contentStoredBeforeOpen(openGeneration));
            this.assertLifecycleRequestActive(lifecycleRequestGeneration);
            if (partial) {
                this.setBootstrapPhase("unverified");
                this.startQuiescenceChecker(openGeneration);
            } else {
                void this.writeBootstrapState(
                    { bootstrap: null },
                    openGeneration
                ).catch(() => {});
            }
        }
        if (!bootstrapCandidate) {
            this.writeReadinessDecisionSettled = true;
        }
        // A creating open records its readiness: a full-replica creator is
        // write-ready by construction ("creator" provenance), an observer
        // records no proof. Every other source is persisted only by
        // markWriteReady() (with its proof) or assumeComplete().
        if (!addressOpen) {
            const openStateWrite = this.writeBootstrapState(
                {
                    writeReady: this.isFullReplica(),
                    writeReadySource: this.isFullReplica() ? "creator" : null,
                },
                openGeneration,
                this.isFullReplica()
            );
            if (this.isFullReplica()) {
                // A creator returned as ready must leave an explicit
                // warm-reopen proof before the caller can immediately close.
                await openStateWrite;
                this.assertLifecycleRequestActive(lifecycleRequestGeneration);
                this.writeReadinessSource = "creator";
            } else {
                void openStateWrite.catch(() => {});
            }
        }
        if (
            this.writesReady &&
            !this.partialWriteOverride &&
            this.writeReadinessSource
        ) {
            // A creator or a warm reopen: no decision counted anything.
            this.emitWriteReadyOnce(this.writeReadinessSource);
        }
        this.assertLifecycleRequestActive(lifecycleRequestGeneration);
        this.writeReadinessLifecycleBlocked = false;
        if (
            this.writeReadinessRequired &&
            this.isFullReplica() &&
            !this.readinessWarmOpen
        ) {
            this.startReadinessJoin(openGeneration, persisted.hlcProved);
        } else if (warmFullCheck) {
            this.startReadinessFreshness(openGeneration, {
                hlcProved: persisted.hlcProved,
                // A warm open was proven with this source; the gated flip
                // keeps it (trustedWarmWriteReady).
                source: persisted.writeReadySource!,
                start: internalArgs?.freshnessStart,
            });
        }
        // Only a creating open, or the author of a zero-document manifest,
        // publishes one (see publishEmptyManifest).
        const genesisAuthor =
            this.isFullReplica() &&
            !this.snapshotConfig.disabled &&
            (!addressOpen ||
                isEmptyManifest(
                    await this.getDocument(`bootstrap:${this.authorKey()}`)
                ));
        this.assertLifecycleRequestActive(lifecycleRequestGeneration);
        if (genesisAuthor) {
            const ownKey = this.node.identity.publicKey;
            const topic = this.entries.log.topic;
            const isRemote = (key: PublicSignKey) => !key.equals(ownKey);
            // Every session that opens this filesystem subscribes anew, even
            // one returning after a crash, for which shared-log may emit no
            // replicator:join. Detached once something is written.
            const listener = (event: any) => {
                if (
                    this.emptyManifestListener === listener &&
                    event.detail.topics.includes(topic) &&
                    isRemote(event.detail.from)
                ) {
                    void this.publishEmptyManifest(false);
                }
            };
            this.emptyManifestListener = listener;
            this.node.services.pubsub.addEventListener("subscribe", listener, {
                signal: this.maintenanceAbortController!.signal,
            });
            // A creating open publishes the genesis. A reopen refreshes it
            // only for peers that subscribed before the listener above (they
            // may be waiting): one that finds nobody adds nothing.
            const subscribers =
                (await this.node.services.pubsub.getSubscribers(topic)) ?? [];
            this.assertLifecycleRequestActive(lifecycleRequestGeneration);
            const published =
                !addressOpen || subscribers.some(isRemote)
                    ? this.publishEmptyManifest(!addressOpen)
                    : Promise.resolve();
            if (!bootstrapCandidate) {
                // No bootstrap to wait for: a creator returns with its
                // genesis published (`peerbit-fs create` stops right after).
                await published;
                this.assertLifecycleRequestActive(lifecycleRequestGeneration);
            }
        }
        this.startSnapshotPublisher();
        this.startGcScheduler();
        if (this.isFullReplica()) {
            // Warm the chunkRefs child-table index so the first writeFile's
            // dedup freshness probe is a planned indexed join, not a scan.
            void this.entries.index
                .iterate(
                    {
                        query: [
                            new StringMatch({
                                key: "chunkRefs",
                                value: "chunk:warmup",
                            }),
                        ],
                    },
                    { local: true, remote: false, resolve: false }
                )
                .all()
                .catch(() => {});
            if (this.trustGraph) {
                void this.isTrustedWriter(this.node.identity.publicKey).then(
                    (trusted) => {
                        if (!trusted) {
                            console.warn(
                                "shared-fs: this peer's key is not a trusted writer; garbage collection and the resurrection guard are inert here."
                            );
                        }
                    },
                    () => {}
                );
            }
        }
        // `write:ready` of a creating open or a warm reopen, as the open's
        // last step. A fresh join dispatches it at its flip
        // (commitWriteReady), which may have happened already.
        this.dispatchWriteReadyOnce();
    }

    private emitBootstrapTelemetry(event: BootstrapTelemetryEvent) {
        try {
            const result = this.bootstrapTelemetry?.(event) as unknown;
            if (
                result &&
                typeof (result as PromiseLike<unknown>).then === "function"
            ) {
                void Promise.resolve(result).catch(() => {});
            }
        } catch {
            // Diagnostics must never influence open, replication, or safety.
        }
    }

    private bootstrapTelemetryDuration(startedAtMs: number, atMs: number) {
        return Math.max(0, atMs - startedAtMs);
    }

    private bootstrapTelemetryElapsed(atMs: number) {
        const elapsed = this.bootstrapTelemetryDuration(
            this.bootstrapTelemetryOpenStartedAtMs ?? atMs,
            atMs
        );
        // Diagnostic clocks can be test-controlled or wall-clock adjusted;
        // milestone order must remain directly sortable regardless.
        this.bootstrapTelemetryLastAtMs = Math.max(
            this.bootstrapTelemetryLastAtMs,
            elapsed
        );
        return this.bootstrapTelemetryLastAtMs;
    }

    private emitManifestDiscoveryEnd(
        candidates: number,
        usable: number,
        trusted: number,
        invalid: number,
        stale: number,
        seen: {
            targets: number;
            zeroDocument: number;
            aborted?: "readiness";
        }
    ) {
        if (
            !this.bootstrapTelemetry ||
            this.bootstrapTelemetryManifestStartedAtMs === undefined
        ) {
            return;
        }
        const clockMs = this.bootstrapTelemetryNow!();
        this.emitBootstrapTelemetry({
            type: "manifest-discovery:end",
            atMs: this.bootstrapTelemetryElapsed(clockMs),
            durationMs: this.bootstrapTelemetryDuration(
                this.bootstrapTelemetryManifestStartedAtMs,
                clockMs
            ),
            candidates,
            usable,
            trusted,
            invalid,
            stale,
            targets: seen.targets,
            zeroDocument: seen.zeroDocument,
            ...(seen.aborted ? { aborted: seen.aborted } : {}),
        });
    }

    private emitPendingDrainedOnce() {
        if (
            !this.bootstrapTelemetry ||
            this.bootstrapTelemetryPendingDrainedEmitted
        ) {
            return;
        }
        const clockMs = this.bootstrapTelemetryNow!();
        this.bootstrapTelemetryPendingDrainedEmitted = true;
        this.bootstrapTelemetryPendingDrainedAtMs = clockMs;
        this.emitBootstrapTelemetry({
            type: "pending-drained",
            atMs: this.bootstrapTelemetryElapsed(clockMs),
            durationMs: this.bootstrapTelemetryDuration(
                this.bootstrapTelemetryOverlayReadyAtMs ?? clockMs,
                clockMs
            ),
        });
    }

    private emitOverlayRetiredOnce(verified: boolean) {
        if (
            !this.bootstrapTelemetry ||
            this.bootstrapTelemetryOverlayRetiredEmitted
        ) {
            return;
        }
        const clockMs = this.bootstrapTelemetryNow!();
        this.bootstrapTelemetryOverlayRetiredEmitted = true;
        const pendingDrainedAtMs = this.bootstrapTelemetryPendingDrainedAtMs;
        this.emitBootstrapTelemetry({
            type: "overlay-retired",
            atMs: this.bootstrapTelemetryElapsed(clockMs),
            verified,
            ...(pendingDrainedAtMs === undefined
                ? {}
                : {
                      sincePendingDrainedMs: this.bootstrapTelemetryDuration(
                          pendingDrainedAtMs,
                          clockMs
                      ),
                  }),
        });
    }

    /**
     * `write-ready`, once per open. `counts` (read only when telemetry is
     * on) are the peers the decision counted; none for a creator or a warm
     * reopen.
     */
    private emitWriteReadyOnce(
        source: WriteReadinessSource,
        counts?: () => WriteReadyCounts
    ) {
        if (
            !this.bootstrapTelemetry ||
            this.bootstrapTelemetryWriteReadyEmitted
        ) {
            return;
        }
        const clockMs = this.bootstrapTelemetryNow!();
        this.bootstrapTelemetryWriteReadyEmitted = true;
        let counted: WriteReadyCounts = { contained: 0, excluded: 0, gaps: 0 };
        try {
            counted = counts?.() ?? counted;
        } catch {
            // Diagnostics must never influence the flip.
        }
        this.emitBootstrapTelemetry({
            type: "write-ready",
            atMs: this.bootstrapTelemetryElapsed(clockMs),
            durationMs: this.bootstrapTelemetryDuration(
                this.bootstrapTelemetryOpenStartedAtMs ?? clockMs,
                clockMs
            ),
            source,
            warm: this.readinessWarmOpen === true,
            ...counted,
        });
    }

    /** One per contained scope of a readiness session; never deduplicated. */
    private emitReadinessSession(record: ReadinessSessionRecord) {
        if (!this.bootstrapTelemetry) {
            return;
        }
        this.emitBootstrapTelemetry({
            type: "readiness-session",
            atMs: this.bootstrapTelemetryElapsed(this.bootstrapTelemetryNow!()),
            ...record,
        });
    }

    /**
     * The readiness join's progress report (PR-4): one `readiness-peer`
     * event per peer whose state or reason changed, then, when anyone
     * listens, `readiness:progress` with the status snapshot. Nothing once
     * this open is writable (`write:ready` is the last event of a join).
     */
    private onReadinessProgress(changed: readonly PeerChange[]) {
        if (this.writesReady || this.writeReadinessLifecycleBlocked) {
            return;
        }
        if (this.bootstrapTelemetry && changed.length > 0) {
            const atMs = this.bootstrapTelemetryElapsed(
                this.bootstrapTelemetryNow!()
            );
            for (const { peer, state, reason, detail } of changed) {
                this.emitBootstrapTelemetry({
                    type: "readiness-peer",
                    atMs,
                    peer,
                    state,
                    reason,
                    ...(detail !== undefined ? { detail } : {}),
                });
            }
        }
        if (this.events.listenerCount("readiness:progress") === 0) {
            return;
        }
        const readiness = this.readinessStatus();
        if (!readiness) {
            return;
        }
        this.events.dispatchEvent(
            new CustomEvent("readiness:progress", { detail: readiness })
        );
    }

    /**
     * `write-ready-timeout` (design D14 A): an awaitWriteReady() wait of a
     * join ended on the caller's timeout, with what it still waited for.
     */
    private emitWriteReadyTimeout(
        timeoutMs: number,
        readiness: ReadinessStatus | undefined
    ) {
        if (!this.bootstrapTelemetry || !readiness) {
            return;
        }
        this.emitBootstrapTelemetry({
            type: "write-ready-timeout",
            atMs: this.bootstrapTelemetryElapsed(this.bootstrapTelemetryNow!()),
            timeoutMs,
            state: readiness.state,
            required: readiness.required.length,
            silent: readiness.silent.length,
            reachable: readiness.silent.filter(
                ({ reachable, refused, parked }) =>
                    reachable && !refused && !parked
            ).length,
            busy: readiness.busy.length,
        });
    }

    /**
     * `writers-unheard` (access-controlled stores, after a `reconciled` or
     * `operator` flip): trusted writer keys other than this peer's with no
     * row attributed to them in this replica's index, one local index read
     * per key, at most `WRITERS_UNHEARD_MAX` keys. A tracked maintenance
     * task, never awaited by the flip; it stops silently once this open's
     * maintenance ends, and any failure drops the event. `authorKey` is
     * advisory attribution, so this is a hint, not a proof.
     */
    private reportWritersUnheard() {
        if (!this.trustGraph || !this.bootstrapTelemetry) {
            return;
        }
        const context = this.maintenanceContextIfActive();
        if (!context) {
            return;
        }
        const run = async () => {
            const own = this.node.identity.publicKey;
            const trusted = new Map<string, PublicSignKey>();
            for (const key of await this.locallyTrustedWriters(context)) {
                if (!key.equals(own)) trusted.set(key.hashcode(), key);
            }
            const keys = [...trusted.values()];
            const checked = keys.slice(0, WRITERS_UNHEARD_MAX);
            let count = 0;
            for (const key of checked) {
                if (!this.maintenanceContextActive(context)) return;
                const heard = await this.readLocalIndex(
                    [
                        new StringMatch({
                            key: "authorKey",
                            value: encodePublicSignKey(key),
                        }),
                    ],
                    { id: true },
                    async (probe) => (await probe.next(1)).length > 0
                );
                if (!heard) count++;
            }
            if (!this.maintenanceContextActive(context)) return;
            this.emitBootstrapTelemetry({
                type: "writers-unheard",
                atMs: this.bootstrapTelemetryElapsed(
                    this.bootstrapTelemetryNow!()
                ),
                count,
                trusted: keys.length,
                ...(keys.length > checked.length
                    ? { truncated: true as const }
                    : {}),
            });
        };
        void this.trackMaintenanceTask(run()).catch(() => {});
    }

    /**
     * The keys this replica's trust graph trusts, from its local index
     * only: the root, then each key a trusted key granted, walked as
     * `TrustedNetwork.getTrusted()` walks them. getTrusted() also asks the
     * graph's peers and waits out its search timeout for each one that
     * does not answer, so close(), which joins this task, waited about two
     * minutes once those peers had stopped. Stops early once `context`
     * ends.
     */
    private async locallyTrustedWriters(
        context: MaintenanceContext
    ): Promise<PublicSignKey[]> {
        const network = this.trustGraph!;
        const keys = [network.rootTrust];
        for await (const relation of getPathGenerator(
            network.rootTrust,
            network.trustGraph,
            getToByFromLocalOnly
        )) {
            if (!this.maintenanceContextActive(context)) break;
            keys.push(relation.to);
        }
        return keys;
    }

    /**
     * `write:ready`, once per open generation, for every source: a creating
     * open and a warm reopen at the end of open(), a readiness decision and
     * assumeComplete() at their flip. Never under allowPartialWrites and
     * never on an observer (neither has a source).
     */
    private dispatchWriteReadyOnce() {
        if (
            this.writeReadyDispatched ||
            !this.writesReady ||
            this.partialWriteOverride ||
            this.writeReadinessSource === undefined
        ) {
            return;
        }
        this.writeReadyDispatched = true;
        this.events.dispatchEvent(
            new CustomEvent("write:ready", {
                detail: this.bootstrapStatus(),
            })
        );
    }

    private emitBootstrapFallbackOnce(
        posture: "plain-join" | "unverified",
        reason: string
    ) {
        if (
            !this.bootstrapTelemetry ||
            this.bootstrapTelemetryFallbackEmitted
        ) {
            return;
        }
        this.bootstrapTelemetryFallbackEmitted = true;
        this.emitBootstrapTelemetry({
            type: "fallback",
            atMs: this.bootstrapTelemetryElapsed(this.bootstrapTelemetryNow!()),
            reason,
            posture,
        });
    }

    private emitBootstrapAbortedOnce(generation: number, signal: AbortSignal) {
        if (
            generation !== this.openGeneration ||
            !signal.aborted ||
            !this.bootstrapTelemetry ||
            this.bootstrapTelemetryAbortedEmitted
        ) {
            return;
        }
        this.bootstrapTelemetryAbortedEmitted = true;
        const reason =
            signal.reason instanceof Error
                ? signal.reason.message
                : signal.reason === undefined
                  ? "bootstrap was aborted"
                  : String(signal.reason);
        this.emitBootstrapTelemetry({
            type: "aborted",
            atMs: this.bootstrapTelemetryElapsed(this.bootstrapTelemetryNow!()),
            reason,
        });
    }

    private isFullReplica() {
        return this.replicate !== false && this.replicate?.factor === 1;
    }

    /**
     * What the readiness responder reports about this open (honest
     * provenance, WRITE_READINESS_V2.md 4.4). A warm reopen of an accepted
     * sidecar reports `warm`, not the source it persisted, and `warm-fresh`
     * while its freshness check's label holds (M2, PR-5a), also after a
     * requireFreshOnReopen open was released by assumeComplete(). The
     * responder tells an asker without `CAP_FRESHNESS` `warm` all the same
     * (`provenanceFor`). In this open, a creating open reports `creator`,
     * the readiness decision (design 4.8) `reconciled`, so a chain of
     * joiners can qualify each other, and assumeComplete() `operator`.
     */
    private readinessProvenance(): ProvenanceState {
        const writeReady = this.writesReady === true;
        const source = this.writeReadinessSource;
        return {
            writeReady,
            source: this.partialWriteOverride
                ? "partial-override"
                : !writeReady || source === undefined
                  ? "none"
                  : this.readinessWarmOpen
                    ? this.readinessRuntime?.freshnessHeld()
                        ? "warm-fresh"
                        : "warm"
                    : source,
            fullReplica: this.isFullReplica(),
            phase: this.bootstrapPhase,
        };
    }

    private authorKey() {
        return encodePublicSignKey(this.node.identity.publicKey);
    }

    /**
     * Friendly SDK-side mirror of the ingest-tier name rules: reserved
     * control names are invalid everywhere; sealed artifact names are
     * rejected for directories (ingest would bounce them fleet-wide
     * anyway — this just makes the error local and typed).
     */
    private assertWritableName(name: string, kind: "file" | "directory") {
        const invalid = fsNameError(name);
        if (invalid) {
            throw new SharedFsError(invalid, fsNameErrorMessage(invalid, name));
        }
        if (name.startsWith(RESERVED_NAME_PREFIX)) {
            throw new SharedFsError("EINVAL", `Name is reserved: ${name}`);
        }
        if (kind === "directory" && this.sealedIgnoredNames.includes(name)) {
            throw new SharedFsError(
                "EIGNORED",
                `Directory name is a sealed artifact-ignore on this filesystem: ${name}`
            );
        }
    }

    /**
     * A remove or keep repeats the node's current name, which an older
     * release may have stored outside fsNameError's rules: ingest would
     * refuse the event, so fail typed and say how to get past it.
     */
    private assertStoredName(name: string) {
        const invalid = fsNameError(name);
        if (invalid) {
            throw new SharedFsError(
                invalid,
                `${fsNameErrorMessage(invalid, name)} (stored before this rule; rename it first)`
            );
        }
    }

    private signedMetadata() {
        return {
            authorKey: this.authorKey(),
            machineLabel: this.machineLabel,
            timestamp: now(),
        };
    }

    private async canPerformEntry(operation: any) {
        // Every refusal tells the readiness runtime why, for a head a joiner
        // session pulls (explain.ts: only a structural refusal explains a
        // row; anything later state can reverse parks or says nothing). The
        // boolean never depends on it. Captured now, so a check that spans
        // a reopen notes into its own generation (G2-23).
        const readiness = this.readinessRuntime;
        // `signers`: for a trust refusal, the keys whose trust would reverse
        // it.
        const reject = (
            reason: RejectionReason,
            signers?: readonly PublicSignKey[]
        ) => {
            readiness?.noteRejection(
                SCOPE_NAMESPACE_V1,
                operation?.entry?.hash,
                reason,
                signers
            );
            return false;
        };
        // Hold this open's first ingest until the store's pre-open content
        // has been read (see contentStoredBeforeOpen). The hold precedes the
        // trust fence below: a trust-graph change while the probe is pending
        // (trust edges replicate in parallel on a fresh access-controlled
        // join) must not reject every entry waiting on it.
        const preOpenContent = this.preOpenContent;
        if (preOpenContent?.generation === this.openGeneration) {
            await this.preOpenContentProbe(preOpenContent);
            if (this.openGeneration !== preOpenContent.generation) {
                return reject("transient");
            }
        }
        const trustGraph = this.trustGraph;
        const trustCache = this.trustVerdicts;
        const trustEpoch = this.trustVerdictEpoch;
        const trustListener = this.trustChangeListener;
        const openGeneration = this.openGeneration;
        // Close stops public admission but still drains owned appends. Fence
        // pending trust checks at actual open retirement, not the request.
        const trustCheckCurrent = () =>
            this.trustGraph === trustGraph &&
            this.trustVerdicts === trustCache &&
            this.trustVerdictEpoch === trustEpoch &&
            (!trustGraph ||
                (trustListener !== undefined &&
                    this.trustChangeListener === trustListener)) &&
            this.openGeneration === openGeneration &&
            this.lifecycleRequestedState !== "closed";
        // Structural, state-independent validation — acceptance must never
        // depend on replication order or local history.
        if (operation?.type === "put") {
            const value = operation.value;
            if (!structurallyValidEntry(value)) {
                return reject("structure");
            }
            // Sealed artifact-ignore tier: DIRECTORY basenames on the
            // sealed list bounce at ingest on every peer identically.
            // Legal despite reading instance state because the sealed
            // list is serialized into the program — part of the store
            // address, immutable, identical everywhere — so the verdict
            // stays independent of replication order and local history.
            if (
                value instanceof NamingEvent &&
                value.nodeId.startsWith("dir:") &&
                this.sealedIgnoredNames.includes(value.name)
            ) {
                return reject("structure");
            }
            if (value instanceof BootstrapManifest) {
                // A signed snapshot pointer: the payload is bounded, the
                // id is bound to the INNER signer, the inner signature
                // verifies, the payload decodes and names THIS store, and
                // (when access-controlled) the inner signer is trusted —
                // so a joiner can verify a manifest against its own trust
                // graph without trusting whichever peer served it.
                if (
                    value.payloadBytes.byteLength > MANIFEST_PAYLOAD_CAP_BYTES
                ) {
                    return reject("structure");
                }
                let signature: SignatureWithKey;
                let payload: SnapshotManifestPayload;
                try {
                    signature = deserialize(
                        value.signatureBytes,
                        SignatureWithKey
                    );
                    payload = deserialize(
                        value.payloadBytes,
                        SnapshotManifestPayload
                    );
                } catch {
                    return reject("structure");
                }
                if (
                    value.id !==
                        `bootstrap:${encodePublicSignKey(signature.publicKey)}` ||
                    !equalBytes(payload.storeId, this.id) ||
                    !(await verify(signature, value.payloadBytes))
                ) {
                    return reject("structure");
                }
                if (
                    this.trustGraph &&
                    !(await this.trustGraph.isTrusted(signature.publicKey))
                ) {
                    return reject("untrusted", [signature.publicKey]);
                }
            }
            if (value instanceof ChangesetManifest) {
                // A write-set membership record: self-certifying id (hash
                // of the payload), inner-signed, bounded, bound to THIS
                // store, with index mirrors enforced equal to the payload —
                // the mirrors are what the index and the turn barrier
                // trust, so authorKey on this kind is authenticated.
                if (
                    value.payloadBytes.byteLength >
                    CHANGESET_MANIFEST_PAYLOAD_CAP_BYTES
                ) {
                    return reject("structure");
                }
                let signature: SignatureWithKey;
                let payload: ChangesetManifestPayload;
                try {
                    signature = deserialize(
                        value.signatureBytes,
                        SignatureWithKey
                    );
                    payload = deserialize(
                        value.payloadBytes,
                        ChangesetManifestPayload
                    );
                } catch {
                    return reject("structure");
                }
                // One refusal as before, its terms split only for the
                // reason: the checks of the entry alone first, then the
                // clock-skew bound (a later clock reverses it), then the
                // signature.
                if (
                    value.id !==
                        `changeset-manifest:${sha256Base64Sync(value.payloadBytes)}` ||
                    payload.formatVersion !==
                        CHANGESET_MANIFEST_FORMAT_VERSION ||
                    !equalBytes(payload.storeId, this.id) ||
                    !validChangesetId(payload.changesetId) ||
                    value.changesetId !== payload.changesetId ||
                    value.createdAtWallMs !== payload.createdAtWallMs ||
                    value.authorKey !==
                        encodePublicSignKey(signature.publicKey) ||
                    payload.versionMembers.length +
                        payload.namingMembers.length >
                        CHANGESET_MANIFEST_MAX_MEMBERS
                ) {
                    return reject("structure");
                }
                if (
                    payload.createdAtWallMs >
                    BigInt(
                        Math.floor(this.clock()) +
                            CHANGESET_MANIFEST_MAX_CLOCK_SKEW_MS
                    )
                ) {
                    return reject("transient");
                }
                if (!(await verify(signature, value.payloadBytes))) {
                    return reject("structure");
                }
                if (
                    this.trustGraph &&
                    !(await this.trustGraph.isTrusted(signature.publicKey))
                ) {
                    return reject("untrusted", [signature.publicKey]);
                }
            }
        }
        if (!trustCheckCurrent()) {
            return reject("transient");
        }
        if (!trustGraph) {
            return true;
        }
        const keys = await operation.entry.getPublicKeys();
        if (!trustCheckCurrent()) {
            return reject("transient");
        }
        const now = this.clock();
        // Some signer was judged now, not only by the negative cache.
        let judged = false;
        for (const key of keys) {
            // Memoized trust verdicts: the trust-graph BFS runs per entry
            // on the replication ingest path, so a cold join pays it tens
            // of thousands of times for a handful of signers. Positive
            // verdicts live until ANY trust-graph change flushes the cache
            // (pending checks are also invalidated); negatives expire quickly so
            // a writer whose trust relation is still replicating gets
            // retried by the sender's retry schedule.
            const id = key.hashcode();
            const cached = this.trustVerdicts.get(id);
            if (
                cached &&
                (cached.ok || now - cached.at < TRUST_NEGATIVE_TTL_MS)
            ) {
                if (cached.ok) {
                    return true;
                }
                continue;
            }
            const ok = await trustGraph.isTrusted(key);
            // A clear during the await must not be undone by its old result,
            // nor may that result approve this admission. Fail closed once;
            // a later admission evaluates fresh state without a retry loop.
            if (!trustCheckCurrent()) {
                return reject("transient");
            }
            if (this.trustVerdicts.size > 10_000) {
                this.trustVerdicts.clear();
            }
            this.trustVerdicts.set(id, { ok, at: now });
            judged = true;
            if (ok) {
                // Any trusted signer may append. The stored authorKey is
                // advisory attribution, not an authentication binding:
                // documents are immutable and id-addressed, and
                // resurrection/recovery flows legitimately re-append other
                // authors' documents under the local key.
                return true;
            }
        }
        return reject(judged ? "untrusted" : "trust-cache", keys);
    }

    get accessControlled() {
        return !!this.trustGraph;
    }

    get rootKey() {
        return this.trustGraph
            ? encodePublicSignKey(this.trustGraph.rootTrust)
            : undefined;
    }

    get localPublicKey() {
        return this.authorKey();
    }

    async authorizeWriter(publicKey: PublicSignKey) {
        this.assertSafeMaintenanceReady("authorizeWriter");
        return this.runForegroundMutation(
            "authorizeWriter",
            async (context) => {
                if (!this.trustGraph) {
                    throw new Error(
                        "Shared filesystem is not access controlled"
                    );
                }
                this.enterForegroundMutationCriticalTail(context);
                await this.trustGraph.add(publicKey);
            }
        );
    }

    /**
     * Remove THIS identity's trust edge to a writer (directional
     * ownership: only the truster who granted an edge can revoke it, so a
     * machine's de-provisioning is executed by whoever authorized it —
     * typically the root identity). Idempotent; a writer trusted through
     * ANOTHER live path (root -> A -> B) stays trusted until every path is
     * revoked — check isTrustedWriter afterwards. Revocation applies to
     * NEW writes as each replica's trust graph copy converges: documents a
     * lagging replica admitted in the race window are not retroactively
     * re-validated (upstream revocation-epoch work tracks that gap).
     */
    async revokeWriter(publicKey: PublicSignKey) {
        this.assertSafeMaintenanceReady("revokeWriter");
        return this.runForegroundMutation("revokeWriter", async (context) => {
            if (!this.trustGraph) {
                throw new Error("Shared filesystem is not access controlled");
            }
            this.enterForegroundMutationCriticalTail(context);
            await this.trustGraph.revoke(publicKey);
        });
    }

    async isTrustedWriter(publicKey: PublicSignKey) {
        return this.trustGraph ? this.trustGraph.isTrusted(publicKey) : true;
    }

    async trustedWriters() {
        return this.trustGraph ? this.trustGraph.getTrusted() : [];
    }

    // ------------------------------------------------------------------
    // Index access. Every lookup is an indexed query on the local index
    // (kind, nodeId, parentId, name, deleted) and only resolves the small
    // metadata documents it needs. Chunk bytes are fetched by id, only on
    // reads.
    // ------------------------------------------------------------------

    /**
     * Documents per read when a local scan resolves every match. The sqlite3
     * indexer pages an iterator with LIMIT/OFFSET, so each read re-skips
     * every row an earlier read returned: DocumentIndex `all()` reads 100 at
     * a time, which made a full-kind scan quadratic (minutes of a large
     * filesystem's first snapshot and GC). Reads this large cut the skipped
     * rows 200-fold and leave scans of up to this many documents a single
     * statement. Bounded rather than unlimited: Documents spreads a read's
     * results into argument lists, which overflow the stack somewhere above
     * 100k elements. Index-only scans (localIndexRows) are a single
     * statement at any size.
     */
    private static LOCAL_SCAN_PAGE = 20_000;

    /** Every matching local document, read in LOCAL_SCAN_PAGE pages. */
    private async queryDocuments<T extends SharedFsEntry>(
        query: Query[]
    ): Promise<T[]> {
        const iterator = this.entries.index.iterate(
            { query },
            { local: true, remote: false, resolve: true }
        );
        try {
            const results: SharedFsEntry[] = [];
            for (;;) {
                const batch = await iterator.next(
                    SharedFileSystem.LOCAL_SCAN_PAGE
                );
                results.push(...batch);
                if (batch.length === 0 || iterator.done()) {
                    return results as T[];
                }
            }
        } finally {
            await iterator.close();
        }
    }

    private async getDocument<T extends SharedFsEntry>(
        id: string
    ): Promise<T | undefined> {
        const result = await this.entries.index.get(id, {
            local: true,
            remote: false,
        });
        if (
            result == null &&
            this.bootstrapPhase === "overlay-active" &&
            (id.startsWith("naming:") || id.startsWith("version:"))
        ) {
            // Overlay read point: metadata documents only — chunk lookups
            // (and with them touchChunks/hasDocument/GC/Guard D, which
            // never see the overlay) are structurally excluded.
            return this.overlayDocs.get(id) as unknown as T | undefined;
        }
        return (result ?? undefined) as unknown as T | undefined;
    }

    /**
     * Re-put that links the live head when the id currently exists (keeping
     * one linear chain a future CUT can prune) and forks a fresh chain only
     * when the row is genuinely absent.
     */
    private async putPreferLinked(
        value: SharedFsEntry,
        stillValid?: () => boolean
    ) {
        const present = await this.hasDocument(value.id);
        // Guard D passes a lifecycle predicate because hasDocument is an
        // asynchronous gap between its decision and publication. Recheck it
        // here, with no further await before invoking entries.put.
        if (stillValid && !stillValid()) return;
        if (present) {
            await this.entries.put(value);
        } else {
            await this.entries.put(value, { unique: true });
        }
    }

    /** Index-only presence probe: never resolves document bytes. */
    private async hasDocument(id: string): Promise<boolean> {
        const result = await this.entries.index.get(id, {
            local: true,
            remote: false,
            resolve: false,
        });
        return result != null;
    }

    // ------------------------------------------------------------------
    // Naming layer
    // ------------------------------------------------------------------

    /** Bound the caches so pathological trees cannot grow memory forever. */
    private static CACHE_NODE_LIMIT = 50_000;

    private bumpEpoch(nodeId: string) {
        this.cacheEpochs.set(nodeId, (this.cacheEpochs.get(nodeId) ?? 0) + 1);
        this.boundCacheEpochs();
    }

    private epochOf(nodeId: string) {
        return `${this.cacheGlobalEpoch}:${this.cacheEpochs.get(nodeId) ?? 0}`;
    }

    /**
     * Epoch entries exist even for cold nodes, so replicated high-cardinality
     * churn must bound them independently of the row caches. Advance the
     * global generation before deleting any per-node counter: otherwise a
     * fill that captured local epoch zero could race an event whose newly
     * created counter is pruned and mistake the reused zero for no change.
     */
    private boundCacheEpochs() {
        if (this.cacheEpochs.size <= SharedFileSystem.CACHE_NODE_LIMIT) {
            return;
        }
        this.cacheGlobalEpoch++;
        const evict = Math.ceil(this.cacheEpochs.size / 10);
        let count = 0;
        for (const key of this.cacheEpochs.keys()) {
            this.cacheEpochs.delete(key);
            if (++count >= evict) {
                break;
            }
        }
    }

    /**
     * Evict the oldest ~10% (Map iteration order) instead of thrashing. The
     * global epoch advance makes every fill in flight skip its install; the
     * namespace feed notes those nodes there (namingStatesForNodes).
     */
    private boundCache(cache: Map<string, unknown>) {
        if (cache.size <= SharedFileSystem.CACHE_NODE_LIMIT) {
            return;
        }
        this.cacheGlobalEpoch++;
        const evict = Math.ceil(cache.size / 10);
        let count = 0;
        for (const [key, value] of cache) {
            cache.delete(key);
            if (cache === this.namingRowCache) {
                this.noteNamespaceUnsettled(
                    key,
                    (value as Map<string, NamingLike>).values()
                );
            }
            if (++count >= evict) {
                break;
            }
        }
    }

    private applyCacheChanges(added: unknown[], removed: unknown[]) {
        // Judged item by item against the caches as the change reaches them
        // (the feed applies it to warm buckets first, the same way), and
        // reported after it applied, so a subscriber's re-read sees it.
        const namespaceChange = this.namespaceChangeOf(added, removed);
        for (const value of added) {
            if (value instanceof FileVersion) {
                this.bumpEpoch(value.nodeId);
                const bucket = this.versionRowCache.get(value.nodeId);
                if (bucket) {
                    bucket.set(value.id, versionRowOf(value));
                }
            } else if (value instanceof NamingEvent) {
                this.bumpEpoch(value.nodeId);
                const bucket = this.namingRowCache.get(value.nodeId);
                if (bucket) {
                    bucket.set(value.id, namingRowOf(value));
                }
                this.bumpEpoch(`slot:${value.parentId}`);
                const sweep = this.slotSweepCache.get(value.parentId);
                if (sweep) {
                    sweep.set(value.id, namingRowOf(value));
                }
                this.slotPointCache.applyAdded(namingRowOf(value));
            }
        }
        // Removals (GC) invalidate conservatively: the next access re-reads
        // the index.
        for (const value of removed) {
            if (value instanceof FileVersion) {
                this.bumpEpoch(value.nodeId);
                this.versionRowCache.delete(value.nodeId);
            } else if (value instanceof NamingEvent) {
                this.bumpEpoch(value.nodeId);
                this.namingRowCache.delete(value.nodeId);
                this.bumpEpoch(`slot:${value.parentId}`);
                this.slotSweepCache.delete(value.parentId);
                this.slotPointCache.applyRemoved(namingRowOf(value));
            }
        }
        this.boundCache(this.versionRowCache);
        this.boundCache(this.namingRowCache);
        this.boundCache(this.slotSweepCache);
        if (namespaceChange) {
            this.emitNamespaceChange(namespaceChange);
        }
    }

    /** Upsert a locally written document into a warm cache immediately. */
    private cacheLocalWrite(value: SharedFsEntry) {
        this.applyCacheChanges([value], []);
    }

    /**
     * Subscribe to namespace-relevant changes of this replica's local index
     * (see SharedFsNamespaceChange). Listeners run synchronously inside
     * change delivery, after the read caches applied the change, so they must
     * be cheap; a throwing listener is ignored. Native mounts derive directory
     * times from this feed. Listeners are dropped on close. Returns an
     * unsubscribe function.
     */
    onNamespaceChange(
        listener: (change: SharedFsNamespaceChange) => void
    ): () => void {
        const listeners = (this.namespaceListeners ??= new Set());
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    }

    private emitNamespaceChange(change: SharedFsNamespaceChange) {
        const listeners = this.namespaceListeners;
        if (!listeners?.size) {
            return;
        }
        for (const listener of [...listeners]) {
            try {
                listener(change);
            } catch {
                // A subscriber must never break cache maintenance.
            }
        }
    }

    private emitNamespaceReset() {
        // Every view is invalidated: no earlier sighting needs attribution.
        this.namespaceUnsettled?.clear();
        this.emitNamespaceChange({
            naming: [],
            moves: [],
            firstContent: [],
            contentLost: [],
            versionForkOrMerge: false,
            reset: true,
        });
    }

    /** Forget the feed's knowledge of cold buckets (no listener, or a reopen). */
    private resetNamespaceTracking() {
        this.namespaceDroppedRows = new Map();
        this.namespaceDroppedVersions = new Map();
        this.namespaceUnsettled = new Set();
        this.namespaceGraphs = new WeakMap();
    }

    /**
     * The namespace feed's view of one change, computed only while someone
     * listens and before the caches apply it. Each item is judged against
     * its node's rows as the earlier items left them, which the feed updates
     * in place with their heads (RowGraph): an item costs O(parents), never
     * a pass over the node's history. The rows are the node's warm bucket,
     * which this applies the change to just ahead of the cache, or the rows
     * the feed kept after a removal dropped it. Beyond that, only the rare
     * attribution lookup below costs anything.
     */
    private namespaceChangeOf(
        added: unknown[],
        removed: unknown[]
    ): SharedFsNamespaceChange | undefined {
        if (!this.namespaceListeners?.size) {
            if (
                this.namespaceDroppedRows?.size ||
                this.namespaceDroppedVersions?.size ||
                this.namespaceUnsettled?.size
            ) {
                // Unmaintained while nobody listens.
                this.resetNamespaceTracking();
            }
            return undefined;
        }
        const naming: SharedFsNamespaceNamingChange[] = [];
        const firstContent: SharedFsNamespaceChange["firstContent"] = [];
        let versionForkOrMerge = false;
        // Each node's tracked rows; an undefined entry is a cold bucket.
        const namingNodes = new Map<
            string,
            NamespaceTrack<NamingLike> | undefined
        >();
        const versionNodes = new Map<
            string,
            NamespaceTrack<VersionLike> | undefined
        >();
        const namingTrack = (nodeId: string) => {
            if (!namingNodes.has(nodeId)) {
                const rows = this.namespaceNamingRows(nodeId);
                namingNodes.set(
                    nodeId,
                    rows && {
                        graph: this.namespaceGraph(rows, namingParents),
                        changed: false,
                        removed: false,
                    }
                );
            }
            return namingNodes.get(nodeId);
        };
        const versionTrack = (nodeId: string) => {
            if (!versionNodes.has(nodeId)) {
                const rows = this.namespaceVersionRows(nodeId);
                versionNodes.set(
                    nodeId,
                    rows && {
                        graph: this.namespaceGraph(rows, versionParents),
                        changed: false,
                        removed: false,
                    }
                );
            }
            return versionNodes.get(nodeId);
        };
        // The placement a node's winner leaves, taken before its first
        // naming change: exact winner diffs where the rows are known.
        const changeNaming = (
            nodeId: string,
            track: NamespaceTrack<NamingLike>
        ) => {
            if (!track.changed) {
                track.from = this.namingPlacement(nodeId, track.graph);
                track.changed = true;
            }
        };
        const contentChecked = new Set<string>();
        for (const value of added) {
            if (
                !(value instanceof NamingEvent) &&
                !(value instanceof FileVersion)
            ) {
                continue;
            }
            if (this.namespaceReportedIds.has(value.id)) {
                continue; // the second delivery of a local write
            }
            this.noteNamespaceReported(value.id);
            if (value instanceof NamingEvent) {
                const track = namingTrack(value.nodeId);
                naming.push(namespaceNamingChange(value, false, track?.graph));
                if (track) {
                    changeNaming(value.nodeId, track);
                    track.graph.add(namingRowOf(value));
                } else if (this.namespaceUnsettled.delete(value.nodeId)) {
                    // A view may show the node hidden where it was, so its
                    // move may reveal a name it shadowed there.
                    this.queueNamespaceAttribution(value.nodeId, "placement");
                }
                continue;
            }
            const parents = value.parentVersionIds;
            const track = versionTrack(value.nodeId);
            const overlay = this.overlayHasVersions(value.nodeId);
            // A cold bucket cannot rule a fork out, nor can rows the
            // bootstrap overlay adds. Siblings delivered in one change fork
            // against each other: earlier ones are in the rows.
            if (
                !track ||
                overlay ||
                parents.length > 1 ||
                track.graph
                    .heads()
                    .some(
                        (head) =>
                            head.id !== value.id && !parents.includes(head.id)
                    )
            ) {
                versionForkOrMerge = true;
            } else if (!versionForkOrMerge) {
                // A save over a delete forks nothing and changes no name,
                // yet the delete did not observe it: a delete-vs-edit
                // appears or changes. Unknown naming cannot rule that out.
                const placements = namingTrack(value.nodeId);
                if (
                    !placements ||
                    !this.namingPlacement(value.nodeId, placements.graph)
                ) {
                    versionForkOrMerge = true;
                }
            }
            const contentKnown =
                track !== undefined && (track.graph.size > 0 || overlay);
            if (track) {
                track.graph.add(versionRowOf(value));
                track.changed = true;
            }
            if (contentKnown || contentChecked.has(value.nodeId)) {
                continue;
            }
            contentChecked.add(value.nodeId);
            // No content was known for the node: if its naming arrived first,
            // it was hidden and becomes visible now.
            const placements = namingTrack(value.nodeId);
            if (placements) {
                const parentIds = this.liveNamingParents(
                    value.nodeId,
                    this.namingHeads(value.nodeId, placements.graph)
                );
                if (parentIds.length > 0) {
                    firstContent.push({ nodeId: value.nodeId, parentIds });
                }
            } else if (this.namespaceUnsettled.delete(value.nodeId)) {
                // A listing may have seen the hidden node although its bucket
                // is cold now. Any other cold bucket means no listing did
                // since its naming arrival was reported, so a brand-new node
                // (writeFile puts content before naming) never queries.
                this.queueNamespaceAttribution(value.nodeId, "content");
            }
        }
        // Removals leave the rows that survive them tracked: the removal
        // branch below drops the whole warm bucket, and the feed keeps it.
        const coldContentRemovals = new Set<string>();
        for (const value of removed) {
            if (value instanceof NamingEvent) {
                this.namespaceReportedIds.delete(value.id);
                const track = namingTrack(value.nodeId);
                naming.push(namespaceNamingChange(value, true, track?.graph));
                if (track) {
                    changeNaming(value.nodeId, track);
                    this.detachNamespaceRows(
                        track.graph,
                        this.namingRowCache.get(value.nodeId)
                    );
                    track.graph.remove(value.id);
                    track.removed = true;
                } else if (this.namespaceUnsettled.delete(value.nodeId)) {
                    // A removed head can move a hidden node off a slot it
                    // shadowed in a view, or onto another.
                    this.queueNamespaceAttribution(value.nodeId, "placement");
                }
            } else if (value instanceof FileVersion) {
                this.namespaceReportedIds.delete(value.id);
                versionForkOrMerge = true;
                const track = versionTrack(value.nodeId);
                if (track) {
                    this.detachNamespaceRows(
                        track.graph,
                        this.versionRowCache.get(value.nodeId)
                    );
                    track.graph.remove(value.id);
                    track.changed = track.removed = true;
                } else {
                    coldContentRemovals.add(value.nodeId);
                }
            }
        }
        // A removed head can re-expose an older placement, and a hidden slot
        // winner can leave a slot no item of this change names.
        const moves: SharedFsNamespaceMove[] = [];
        for (const [nodeId, track] of namingNodes) {
            if (!track?.changed) continue;
            const from = track.from;
            const to = this.namingPlacement(nodeId, track.graph);
            if (from?.parentId !== to?.parentId || from?.name !== to?.name) {
                moves.push({
                    nodeId,
                    ...(from ? { from } : {}),
                    ...(to ? { to } : {}),
                });
            }
            if (track.removed || !this.namingRowCache.has(nodeId)) {
                this.keepDroppedNamingRows(nodeId, track.graph.rows);
            }
        }
        // A file without content is hidden: losing the last version hides
        // it. A cold bucket cannot rule that out.
        const contentLost = [...coldContentRemovals];
        for (const [nodeId, track] of versionNodes) {
            if (!track?.changed) continue;
            if (
                track.removed &&
                track.graph.size === 0 &&
                !this.overlayHasVersions(nodeId)
            ) {
                contentLost.push(nodeId);
            }
            if (track.removed || !this.versionRowCache.has(nodeId)) {
                this.keepDroppedVersionRows(nodeId, track.graph.rows);
            }
        }
        if (
            naming.length === 0 &&
            moves.length === 0 &&
            firstContent.length === 0 &&
            contentLost.length === 0 &&
            !versionForkOrMerge
        ) {
            return undefined;
        }
        return {
            naming,
            moves,
            firstContent,
            contentLost,
            versionForkOrMerge,
            reset: false,
        };
    }

    /**
     * The RowGraph of a row map the feed tracks: kept with a long history,
     * else built for this change (at most NAMESPACE_KEPT_GRAPH_ROWS rows).
     */
    /**
     * Before the feed removes a row from a node's live cache bucket, move
     * its graph to a copy: the cache drops that bucket for the removal, and
     * readers may still hold it. One copy per dropped bucket.
     */
    private detachNamespaceRows<T extends { id: string }>(
        graph: RowGraph<T>,
        live: Map<string, T> | undefined
    ) {
        if (graph.rows !== live) {
            return;
        }
        this.namespaceGraphs.delete(live);
        graph.detach();
        if (graph.rows.size > NAMESPACE_KEPT_GRAPH_ROWS) {
            this.namespaceGraphs.set(graph.rows, graph);
        }
    }

    private namespaceGraph<T extends { id: string }>(
        rows: Map<string, T>,
        parentsOf: (row: T) => readonly string[]
    ): RowGraph<T> {
        const kept = this.namespaceGraphs.get(rows) as RowGraph<T> | undefined;
        if (kept?.size === rows.size) {
            return kept;
        }
        const graph = new RowGraph(rows, parentsOf);
        if (rows.size > NAMESPACE_KEPT_GRAPH_ROWS) {
            this.namespaceGraphs.set(rows, graph);
        } else {
            this.namespaceGraphs.delete(rows);
        }
        return graph;
    }

    /**
     * A node's naming heads, with the rows the bootstrap overlay adds while
     * it serves any (naming histories are short).
     */
    private namingHeads(
        nodeId: string,
        graph: RowGraph<NamingLike>
    ): NamingLike[] {
        if (
            this.bootstrapPhase === "overlay-active" &&
            this.overlayNaming.get(nodeId)?.size
        ) {
            return computeHeads(
                this.overlayUnionNaming(nodeId, [...graph.rows.values()]),
                namingParents
            );
        }
        return graph.heads();
    }

    /** Whether the bootstrap overlay adds version rows of the node. */
    private overlayHasVersions(nodeId: string) {
        return (
            this.bootstrapPhase === "overlay-active" &&
            (this.overlayVersions.get(nodeId)?.size ?? 0) > 0
        );
    }

    /** Where the node's naming winner places it; undefined when deleted. */
    private namingPlacement(
        nodeId: string,
        graph: RowGraph<NamingLike>
    ): SharedFsNamespacePlacement | undefined {
        const winner = computeNamingState(
            nodeId,
            this.namingHeads(nodeId, graph)
        )?.winner;
        return winner && !winner.deleted
            ? { parentId: winner.parentId, name: winner.name }
            : undefined;
    }

    private noteNamespaceReported(id: string) {
        const reported = this.namespaceReportedIds;
        reported.add(id);
        if (reported.size > NAMESPACE_REPORTED_ID_LIMIT) {
            for (const oldest of reported) {
                reported.delete(oldest);
                break;
            }
        }
    }

    /**
     * A node's naming rows as the feed knows them: the warm bucket, else the
     * rows kept when a removal dropped it. A warm bucket supersedes them.
     */
    private namespaceNamingRows(
        nodeId: string
    ): Map<string, NamingLike> | undefined {
        const bucket = this.namingRowCache.get(nodeId);
        if (bucket) {
            this.namespaceDroppedRows.delete(nodeId);
            return bucket;
        }
        return this.namespaceDroppedRows.get(nodeId);
    }

    /** The same for a node's version rows. */
    private namespaceVersionRows(
        nodeId: string
    ): Map<string, VersionLike> | undefined {
        const bucket = this.versionRowCache.get(nodeId);
        if (bucket) {
            this.namespaceDroppedVersions.delete(nodeId);
            return bucket;
        }
        return this.namespaceDroppedVersions.get(nodeId);
    }

    /**
     * Keep a dropped bucket's surviving rows for the feed (bounded FIFO): the
     * feed's own copy (see detachNamespaceRows), updated in place from then
     * on.
     */
    private keepDroppedNamingRows(
        nodeId: string,
        kept: Map<string, NamingLike>
    ) {
        const dropped = this.namespaceDroppedRows;
        dropped.delete(nodeId);
        dropped.set(nodeId, kept);
        if (dropped.size > NAMESPACE_DROPPED_NODE_LIMIT) {
            for (const [oldest, rows] of dropped) {
                dropped.delete(oldest);
                this.noteNamespaceUnsettled(oldest, rows.values());
                break;
            }
        }
    }

    /**
     * Keep a dropped version bucket's surviving rows, the same way. Losing
     * one only makes the feed conservative: a cold bucket reports possible
     * forks and content loss.
     */
    private keepDroppedVersionRows(
        nodeId: string,
        kept: Map<string, VersionLike>
    ) {
        const dropped = this.namespaceDroppedVersions;
        dropped.delete(nodeId);
        dropped.set(nodeId, kept);
        if (dropped.size > NAMESPACE_DROPPED_NODE_LIMIT) {
            for (const oldest of dropped.keys()) {
                dropped.delete(oldest);
                break;
            }
        }
    }

    /**
     * The feed lost a file node's naming rows (`rows`, as last known). Only
     * a live node without known content can be hidden in a view; remember
     * it for attribution. Too many to remember resets every view instead.
     */
    private noteNamespaceUnsettled(
        nodeId: string,
        rows: Iterable<NamingLike> | undefined
    ) {
        if (
            !this.namespaceListeners?.size ||
            nodeKindOf(nodeId) !== "file" ||
            (this.namespaceVersionRows(nodeId)?.size ?? 0) > 0
        ) {
            return;
        }
        const winner = computeNamingState(nodeId, [...(rows ?? [])])?.winner;
        if (!winner || winner.deleted) {
            return;
        }
        const unsettled = this.namespaceUnsettled;
        unsettled.delete(nodeId);
        unsettled.add(nodeId);
        if (unsettled.size > NAMESPACE_UNSETTLED_NODE_LIMIT) {
            this.emitNamespaceReset();
        }
    }

    /** Directories of the node's non-deleted naming heads among `rows`. */
    private liveNamingParents(nodeId: string, rows: NamingLike[]): string[] {
        const state = computeNamingState(nodeId, rows);
        if (!state) {
            return [];
        }
        return [
            ...new Set(
                state.heads
                    .filter((head) => !head.deleted)
                    .map((head) => head.parentId)
            ),
        ];
    }

    /**
     * Batch attribution lookups for unsettled nodes per microtask:
     * `content` reports where a first content makes the node visible,
     * `placement` every live slot its history names (where a view may have
     * seen it before it moved).
     */
    private queueNamespaceAttribution(
        nodeId: string,
        need: "content" | "placement"
    ) {
        const queue = this.namespaceLookupQueue;
        const scheduled = queue.size > 0;
        const entry = queue.get(nodeId) ?? {
            content: false,
            placement: false,
        };
        entry[need] = true;
        queue.set(nodeId, entry);
        if (scheduled) {
            return;
        }
        const generation = this.openGeneration;
        queueMicrotask(() => {
            if (this.namespaceLookupQueue !== queue) {
                return; // reopened: the reopen reset covers it
            }
            const nodes = [...queue];
            queue.clear();
            void this.attributeNamespace(nodes, generation);
        });
    }

    private async attributeNamespace(
        nodes: [string, { content: boolean; placement: boolean }][],
        generation: number
    ) {
        for (let i = 0; i < nodes.length; i += HEAD_QUERY_BATCH) {
            const batch = nodes.slice(i, i + HEAD_QUERY_BATCH);
            let rows: NamingLike[];
            try {
                rows = (
                    await this.queryRows([
                        new StringMatch({ key: "kind", value: "naming" }),
                        batch.length === 1
                            ? new StringMatch({
                                  key: "nodeId",
                                  value: batch[0][0],
                              })
                            : new Or(
                                  batch.map(
                                      ([nodeId]) =>
                                          new StringMatch({
                                              key: "nodeId",
                                              value: nodeId,
                                          })
                                  )
                              ),
                    ])
                ).map(namingRowOf);
            } catch {
                // Unattributable: the whole view may have changed.
                if (generation === this.openGeneration) {
                    this.emitNamespaceReset();
                }
                return;
            }
            if (generation !== this.openGeneration) {
                return;
            }
            const byNode = new Map<string, NamingLike[]>();
            for (const row of rows) {
                const bucket = byNode.get(row.nodeId) ?? [];
                bucket.push(row);
                byNode.set(row.nodeId, bucket);
            }
            const firstContent: SharedFsNamespaceChange["firstContent"] = [];
            const moves: SharedFsNamespaceMove[] = [];
            for (const [nodeId, need] of batch) {
                const nodeRows = this.overlayUnionNaming(
                    nodeId,
                    byNode.get(nodeId) ?? []
                );
                if (need.content) {
                    const parentIds = this.liveNamingParents(nodeId, nodeRows);
                    if (parentIds.length > 0) {
                        firstContent.push({ nodeId, parentIds });
                    }
                }
                if (need.placement) {
                    const slots = new Map<string, SharedFsNamespacePlacement>();
                    for (const row of nodeRows) {
                        if (!row.deleted) {
                            slots.set(`${row.parentId}\0${row.name}`, {
                                parentId: row.parentId,
                                name: row.name,
                            });
                        }
                    }
                    for (const from of slots.values()) {
                        moves.push({ nodeId, from });
                    }
                }
            }
            if (firstContent.length > 0 || moves.length > 0) {
                this.emitNamespaceChange({
                    naming: [],
                    moves,
                    firstContent,
                    contentLost: [],
                    versionForkOrMerge: false,
                    reset: false,
                });
            }
        }
    }

    /** Index-only rows for a query; never resolves documents. */
    private async queryRows(query: Query[]): Promise<any[]> {
        return (await this.localIndexRows(query)).rows;
    }

    /**
     * Rows per read of an arrival scan. One read holds every raw row and
     * every resolved value it returns at once, so a whole-kind read of a
     * chunk-heavy store needs far more heap than the rows it keeps. Each
     * later read re-skips the rows before it (the indexer pages with
     * OFFSET), though it neither returns nor resolves them: at this size a
     * kind of 200k rows takes 25 reads that skip 2.5M rows in all, against
     * 2,000 reads and 200M skipped rows at the Documents page of 100.
     */
    private static ARRIVAL_SCAN_PAGE = 8_192;

    /**
     * The ARRIVAL_ROW_SHAPE fields of every local row of a kind, read in
     * ARRIVAL_SCAN_PAGE pages. Like a single read, it may miss rows written
     * while it runs: GC counts a row without an arrival time as young and
     * re-checks each row it acts on.
     */
    private async arrivalRows(kind: SharedFsEntryKind): Promise<any[]> {
        this.rowQueries++;
        return this.readLocalIndex(
            [new StringMatch({ key: "kind", value: kind })],
            ARRIVAL_ROW_SHAPE,
            async (iterator) => {
                const rows: any[] = [];
                for (;;) {
                    const batch = await iterator.next(
                        SharedFileSystem.ARRIVAL_SCAN_PAGE
                    );
                    for (const result of batch) {
                        rows.push(result.value);
                    }
                    if (batch.length === 0 || iterator.done()) {
                        return rows;
                    }
                }
            }
        );
    }

    /**
     * At most `limit + 1` rows; `complete` only when the result provably
     * holds every matching row.
     */
    private async queryRowsUpTo(
        query: Query[],
        limit: number
    ): Promise<{ rows: any[]; complete: boolean }> {
        return this.localIndexRows(query, { limit });
    }

    /**
     * Full naming histories for many nodes, batched — served entirely from
     * index rows: no document resolution on the path-resolution hot path.
     */
    private async namingStatesForNodes(
        nodeIds: string[]
    ): Promise<Map<string, NodeNamingState>> {
        const unique = [...new Set(nodeIds)];
        const byNode = new Map<string, NamingLike[]>();
        const misses: string[] = [];
        const fillEpochs = new Map<string, string>();
        for (const nodeId of unique) {
            const cached = this.namingRowCache.get(nodeId);
            if (cached) {
                byNode.set(nodeId, [...cached.values()]);
            } else {
                byNode.set(nodeId, []);
                misses.push(nodeId);
                fillEpochs.set(nodeId, this.epochOf(nodeId));
            }
        }
        for (let i = 0; i < misses.length; i += HEAD_QUERY_BATCH) {
            const batch = misses.slice(i, i + HEAD_QUERY_BATCH);
            const rows = await this.queryRows([
                new StringMatch({ key: "kind", value: "naming" }),
                batch.length === 1
                    ? new StringMatch({ key: "nodeId", value: batch[0] })
                    : new Or(
                          batch.map(
                              (nodeId) =>
                                  new StringMatch({
                                      key: "nodeId",
                                      value: nodeId,
                                  })
                          )
                      ),
            ]);
            for (const raw of rows) {
                const row = namingRowOf(raw);
                byNode.get(row.nodeId)?.push(row);
            }
        }
        for (const nodeId of misses) {
            // Install only if nothing changed for the node during the
            // fill's awaits — otherwise the bucket stays cold and the next
            // access re-queries (a stale install would drop a just-arrived
            // superseding event for as long as the bucket stays warm).
            if (this.epochOf(nodeId) !== fillEpochs.get(nodeId)) {
                // This caller's view may still show the node hidden.
                this.noteNamespaceUnsettled(nodeId, byNode.get(nodeId));
                continue;
            }
            this.namingRowCache.set(
                nodeId,
                new Map((byNode.get(nodeId) ?? []).map((row) => [row.id, row]))
            );
            this.namespaceUnsettled?.delete(nodeId);
        }
        this.boundCache(this.namingRowCache);
        const states = new Map<string, NodeNamingState>();
        for (const [nodeId, events] of byNode) {
            // Bootstrap overlay union happens AFTER the cache install
            // above: overlay rows are merged into the returned view only,
            // never into the real caches or index.
            const state = computeNamingState(
                nodeId,
                this.overlayUnionNaming(nodeId, events)
            );
            if (state) {
                states.set(nodeId, state);
            }
        }
        return states;
    }

    private async namingStateForNode(
        nodeId: string
    ): Promise<NodeNamingState | undefined> {
        return (await this.namingStatesForNodes([nodeId])).get(nodeId);
    }

    /** Cache-first per-directory naming sweep; epoch-gated fill. */
    private async sweepRows(parentId: string): Promise<NamingLike[]> {
        const cached = this.slotSweepCache.get(parentId);
        if (cached) {
            return this.overlayUnionSweep(parentId, [...cached.values()]);
        }
        const epochKey = `slot:${parentId}`;
        const fillEpoch = this.epochOf(epochKey);
        // close()/open()/overlay retirement replace the map: a fill that
        // spans that must not repopulate the replacement.
        const sweepCache = this.slotSweepCache;
        const rows = (
            await this.queryRows([
                new StringMatch({ key: "kind", value: "naming" }),
                new StringMatch({ key: "parentId", value: parentId }),
            ])
        ).map(namingRowOf);
        if (rows.length > this.slotPointCache.limits.wideDirectoryRows) {
            this.slotPointCache.markWide(parentId);
        }
        if (
            this.slotSweepCache === sweepCache &&
            this.epochOf(epochKey) === fillEpoch
        ) {
            this.slotSweepCache.set(
                parentId,
                new Map(rows.map((row) => [row.id, row]))
            );
            this.boundCache(this.slotSweepCache);
        }
        // Overlay union after the cache install: read view only.
        return this.overlayUnionSweep(parentId, rows);
    }

    /**
     * The directory's listing, read and installed exactly like `sweepRows`,
     * if it has at most `wideDirectoryRows` naming rows. A wider directory is
     * remembered as wide and yields undefined: callers use exact-slot queries
     * for it, and only such filesystems pay for the planner's slot indexes.
     */
    private async sweepRowsIfNarrow(
        parentId: string
    ): Promise<NamingLike[] | undefined> {
        const cached = this.slotSweepCache.get(parentId);
        if (cached) {
            return this.overlayUnionSweep(parentId, [...cached.values()]);
        }
        const pointCache = this.slotPointCache;
        const epochKey = `slot:${parentId}`;
        const fillEpoch = this.epochOf(epochKey);
        const sweepCache = this.slotSweepCache;
        // Same query shape as sweepRows, so no new planner index is created.
        const { rows: raw, complete } = await this.queryRowsUpTo(
            [
                new StringMatch({ key: "kind", value: "naming" }),
                new StringMatch({ key: "parentId", value: parentId }),
            ],
            pointCache.limits.wideDirectoryRows
        );
        if (!complete) {
            pointCache.markWide(parentId);
            return undefined;
        }
        const rows = raw.map(namingRowOf);
        if (
            this.slotSweepCache === sweepCache &&
            this.epochOf(epochKey) === fillEpoch
        ) {
            this.slotSweepCache.set(
                parentId,
                new Map(rows.map((row) => [row.id, row]))
            );
            this.boundCache(this.slotSweepCache);
        }
        return this.overlayUnionSweep(parentId, rows);
    }

    /**
     * Every naming event that ever asserted the placement (parentId, name):
     * the candidate history behind one slot. Answered, in order, from a
     * cached directory sweep (a complete listing also proves absence), from
     * the bounded point cache, from a bounded whole-directory read for a
     * directory not known to be wide, or from one exact index query whose
     * cost depends on this slot's history rather than on the directory's
     * width.
     *
     * The exact query is not truncated: a history too large to retain is
     * still returned whole and simply not cached (`installSlot` rejects it
     * without evicting anything). Truncating could hide the winner. Point
     * queries serve only directories known to be wider than
     * `wideDirectoryRows`; any other directory is read and cached whole, as
     * before, so filesystems without wide directories never create the
     * planner's (parentId, name) indexes.
     *
     * The point fill uses the same fences as the sweep fill (the per-directory
     * `slot:<parentId>` epoch, which includes the global epoch) plus the open
     * generation and cache identity. No global mutation epoch is needed:
     *  - Every arrival or removal under `parentId` bumps that epoch, so an
     *    installed snapshot never lacks a row the index has for the slot.
     *  - A same-id Documents replacement that moves a row out to another
     *    directory bumps only the destination's epoch, so a fill racing it
     *    may retain that row as a stale extra. Like a stale row left in a
     *    sweep after the same move, it is harmless: every consumer keeps a
     *    candidate only if its current winning event is at (parentId, name).
     *    The next event or fill that places the id elsewhere evicts the slot.
     *  - The cache removes rows only by evicting whole slots, so a racing fill
     *    can never delete a live row from another cached slot.
     */
    private async slotRows(
        parentId: string,
        name: string
    ): Promise<NamingLike[]> {
        const sweep = this.slotSweepCache.get(parentId);
        if (sweep) {
            const rows: NamingLike[] = [];
            for (const row of sweep.values()) {
                if (row.name === name) {
                    rows.push(row);
                }
            }
            return this.overlayUnionSlot(parentId, name, rows);
        }
        const cache = this.slotPointCache;
        const cached = cache.getSlot(parentId, name);
        if (cached) {
            return this.overlayUnionSlot(parentId, name, cached);
        }
        if (!cache.isWide(parentId)) {
            // A directory not known to be wide is read and cached whole, as
            // every lookup did before point queries, unless the bounded read
            // proves it wide.
            const listing = await this.sweepRowsIfNarrow(parentId);
            if (listing) {
                return listing.filter((row) => row.name === name);
            }
        }
        const generation = this.openGeneration;
        const epochKey = `slot:${parentId}`;
        const fillEpoch = this.epochOf(epochKey);
        const rows = await cache.runSlotFill(
            parentId,
            name,
            `${generation}:${fillEpoch}`,
            async () => {
                // Only naming rows carry parentId/name, so `kind` adds
                // nothing here; leaving it out keeps the planner's lazily
                // created composite indexes to two columns, which every
                // later write must maintain.
                const rows = (
                    await this.queryRows([
                        new StringMatch({ key: "parentId", value: parentId }),
                        new StringMatch({ key: "name", value: name }),
                    ])
                ).map(namingRowOf);
                if (
                    this.openGeneration === generation &&
                    this.slotPointCache === cache &&
                    this.epochOf(epochKey) === fillEpoch
                ) {
                    cache.installSlot(parentId, name, rows);
                }
                return rows;
            }
        );
        // Joined callers share one snapshot array; each gets its own copy.
        // Overlay union after the cache install: read view only.
        return this.overlayUnionSlot(parentId, name, [...rows]);
    }

    /**
     * The visible node at (parentId, name): every node that ever asserted
     * this placement is a candidate; a node claims the slot when its current
     * winning event still places it here, live; among claimants the one
     * whose winning head sorts first (depth desc, id asc) is visible, the
     * rest are shadowed (surfaced as duplicate-name conflicts).
     */
    private async slotResolution(
        parentId: string,
        name: string
    ): Promise<
        | {
              nodeId: string;
              state: NodeNamingState;
              shadowed: string[];
          }
        | undefined
    > {
        const slotRows = await this.slotRows(parentId, name);
        const candidates = [...new Set(slotRows.map((row) => row.nodeId))];
        if (candidates.length === 0) {
            return undefined;
        }
        const states = await this.namingStatesForNodes(candidates);
        return this.pickSlotWinner(parentId, name, states);
    }

    private pickSlotWinner(
        parentId: string,
        name: string,
        states: Map<string, NodeNamingState>
    ):
        | { nodeId: string; state: NodeNamingState; shadowed: string[] }
        | undefined {
        const claimants = [...states.values()].filter(
            (state) =>
                state.winner.parentId === parentId &&
                state.winner.name === name &&
                !state.winner.deleted
        );
        if (claimants.length === 0) {
            return undefined;
        }
        claimants.sort((a, b) => {
            const depthDiff = compareBigint(
                b.winner.causalDepth,
                a.winner.causalDepth
            );
            if (depthDiff !== 0) {
                return depthDiff;
            }
            return compareIds(a.winner.id, b.winner.id);
        });
        return {
            nodeId: claimants[0].nodeId,
            state: claimants[0],
            shadowed: claimants.slice(1).map((state) => state.nodeId),
        };
    }

    private async resolvePath(path: string): Promise<ResolvedPath | undefined> {
        return (await this.resolvePathDetailed(path))?.resolved;
    }

    /** resolvePath plus the slot chain walked to get there — the spine the
     *  watch layer uses to detect ancestor placement changes. */
    private async resolvePathDetailed(
        path: string
    ): Promise<ResolvedPathDetailed | undefined> {
        const normalized = normalizeFsPath(path);
        if (normalized === "/") {
            return {
                resolved: { kind: "root", nodeId: ROOT_NODE_ID, path: "/" },
                spine: [],
            };
        }
        const segments = pathSegments(normalized);
        const spine: ResolvedPathDetailed["spine"] = [];
        let parentId: string = ROOT_NODE_ID;
        let currentPath = "/";
        for (let i = 0; i < segments.length; i++) {
            const name = segments[i];
            currentPath = joinFsPath(currentPath, name);
            const isLast = i === segments.length - 1;
            const slot = await this.slotResolution(parentId, name);
            if (!slot) {
                return undefined;
            }
            spine.push({ parentId, name, nodeId: slot.nodeId });
            const kind = nodeKindOf(slot.nodeId);
            if (kind === "directory") {
                if (isLast) {
                    return {
                        resolved: {
                            kind,
                            nodeId: slot.nodeId,
                            winner: slot.state.winner,
                            state: slot.state,
                            contested: slot.shadowed.length > 0,
                            path: currentPath,
                        },
                        spine,
                    };
                }
                parentId = slot.nodeId;
                continue;
            }
            if (isLast) {
                return {
                    resolved: {
                        kind,
                        nodeId: slot.nodeId,
                        winner: slot.state.winner,
                        state: slot.state,
                        contested: slot.shadowed.length > 0,
                        path: currentPath,
                    },
                    spine,
                };
            }
            // A file in the middle of the path.
            return undefined;
        }
        return undefined;
    }

    private async resolveParent(path: string) {
        const parentPath = dirname(path);
        const resolved = await this.resolvePath(parentPath);
        if (!resolved) {
            throw new SharedFsError(
                "ENOENT",
                `Parent directory does not exist: ${parentPath}`
            );
        }
        if (resolved.kind === "file") {
            throw new SharedFsError(
                "ENOTDIR",
                `Parent path is a file: ${parentPath}`
            );
        }
        return resolved.kind === "root" ? ROOT_NODE_ID : resolved.nodeId;
    }

    private async resolveExpectedCreateParent(
        path: string,
        expectedParentNodeId?: string
    ) {
        const parentPath = dirname(path);
        const resolved = await this.resolvePath(parentPath);
        if (!resolved) {
            throw new SharedFsCreateParentMismatchError(
                path,
                parentPath,
                "ENOENT",
                `Parent directory does not exist: ${parentPath}`,
                expectedParentNodeId,
                null
            );
        }
        if (resolved.kind === "file") {
            throw new SharedFsCreateParentMismatchError(
                path,
                parentPath,
                "ENOTDIR",
                `Parent path is a file: ${parentPath}`,
                expectedParentNodeId,
                resolved.nodeId
            );
        }
        const actualParentNodeId =
            resolved.kind === "root" ? ROOT_NODE_ID : resolved.nodeId;
        if (
            expectedParentNodeId !== undefined &&
            actualParentNodeId !== expectedParentNodeId
        ) {
            throw new SharedFsCreateParentMismatchError(
                path,
                parentPath,
                "EAGAIN",
                `Parent directory changed while creating ${path}; expected ${expectedParentNodeId}, found ${actualParentNodeId}`,
                expectedParentNodeId,
                actualParentNodeId
            );
        }
        return actualParentNodeId;
    }

    /**
     * Best-effort path of a node by walking winner parents upward. Used by
     * conflict reporting only; unreachable chains resolve under "/".
     */
    private async pathForNode(
        nodeId: string,
        stateCache: Map<string, NodeNamingState>
    ): Promise<string> {
        const names: string[] = [];
        const visited = new Set<string>();
        let current: string = nodeId;
        while (current !== ROOT_NODE_ID) {
            if (visited.has(current)) {
                break;
            }
            visited.add(current);
            let state = stateCache.get(current);
            if (!state) {
                state = await this.namingStateForNode(current);
                if (state) {
                    stateCache.set(current, state);
                }
            }
            if (!state) {
                break;
            }
            names.unshift(state.winner.name);
            current = state.winner.parentId;
        }
        return "/" + names.join("/");
    }

    /** True if `ancestorNodeId` is the node or one of its winner ancestors. */
    private async isWithinSubtree(nodeId: string, ancestorNodeId: string) {
        const visited = new Set<string>();
        let current: string = nodeId;
        while (current !== ROOT_NODE_ID) {
            if (current === ancestorNodeId) {
                return true;
            }
            if (visited.has(current)) {
                return false;
            }
            visited.add(current);
            const state = await this.namingStateForNode(current);
            if (!state || state.winner.deleted) {
                return false;
            }
            current = state.winner.parentId;
        }
        return false;
    }

    private async withOrdinaryNamingAppend<T>(
        operation: string,
        append: () => Promise<T>,
        expectedNamespaceEpoch?: number,
        allowDuringClose = false
    ): Promise<T> {
        // No await between the fence check and admission counter: a guarded
        // operation either sees this append in flight and drains it, or owns
        // the fence first and makes this ordinary mutation retry.
        if (
            (this.writeReadinessLifecycleBlocked && !allowDuringClose) ||
            this.mountNamespaceFenceActive ||
            (expectedNamespaceEpoch !== undefined &&
                expectedNamespaceEpoch !== this.localNamingFenceEpoch)
        ) {
            throw new SharedFsError(
                this.writeReadinessLifecycleBlocked && !allowDuringClose
                    ? "ECLOSED"
                    : "EAGAIN",
                `${operation} overlaps a node-guarded mount namespace mutation; retry`
            );
        }
        this.ordinaryNamingAppendsInFlight++;
        try {
            return await append();
        } finally {
            this.ordinaryNamingAppendsInFlight--;
            if (this.ordinaryNamingAppendsInFlight === 0) {
                for (const resolve of this.ordinaryNamingDrainWaiters.splice(
                    0
                )) {
                    resolve();
                }
            }
        }
    }

    private captureOrdinaryNamespaceEpoch(operation: string): number {
        if (
            this.writeReadinessLifecycleBlocked ||
            this.mountNamespaceFenceActive
        ) {
            throw new SharedFsError(
                this.writeReadinessLifecycleBlocked ? "ECLOSED" : "EAGAIN",
                `${operation} overlaps a node-guarded mount namespace mutation; retry`
            );
        }
        return this.localNamingFenceEpoch;
    }

    /** Safety/background naming work waits instead of dropping required work. */
    private async withDeferredOrdinaryNamingAppend<T>(
        operation: string,
        append: () => Promise<T>,
        allowDuringClose = false
    ): Promise<T> {
        if (this.writeReadinessLifecycleBlocked && !allowDuringClose) {
            throw new SharedFsError(
                "ECLOSED",
                `${operation}: filesystem closed`
            );
        }
        while (this.mountNamespaceFenceActive) {
            await new Promise<void>((resolve) =>
                this.mountNamespaceFenceReleaseWaiters.push(resolve)
            );
            if (this.writeReadinessLifecycleBlocked && !allowDuringClose) {
                throw new SharedFsError(
                    "ECLOSED",
                    `${operation}: filesystem closed`
                );
            }
        }
        return this.withOrdinaryNamingAppend(
            operation,
            append,
            undefined,
            allowDuringClose
        );
    }

    private async withMountNamespaceFence<T>(
        run: () => Promise<T>
    ): Promise<T> {
        if (this.mountNamespaceFenceActive) {
            throw new SharedFsError(
                "EAGAIN",
                "A node-guarded mount namespace mutation is already active; retry"
            );
        }
        // Fence synchronously before the first await. New ordinary naming
        // appends now fail EAGAIN; any append admitted just before this point
        // is drained before the guarded operation observes namespace state.
        this.mountNamespaceFenceActive = true;
        this.localNamingFenceEpoch++;
        try {
            if (this.ordinaryNamingAppendsInFlight > 0) {
                await new Promise<void>((resolve) =>
                    this.ordinaryNamingDrainWaiters.push(resolve)
                );
            }
            return await run();
        } finally {
            this.mountNamespaceFenceActive = false;
            for (const resolve of this.mountNamespaceFenceReleaseWaiters.splice(
                0
            )) {
                resolve();
            }
        }
    }

    private async appendNamingEvent(properties: {
        nodeId: string;
        parentId: string;
        name: string;
        deleted?: boolean;
        /** Current head events this event causally supersedes. */
        parentHeads: NamingLike[];
        observedContentHeads?: string[];
        expectedNamespaceEpoch?: number;
        /** Starts a caller-owned critical tail only after naming admission. */
        enterCriticalTail?: () => void;
        /** Opt-in writeFile profile: the put ends `writeFile.namingPut`. */
        profiler?: SharedFsWriteFileProfiler;
    }) {
        const metadata = this.signedMetadata();
        if (properties.parentHeads.length > MAX_CAUSAL_PARENTS) {
            throw new SharedFsError(
                "EINVAL",
                "too many concurrent naming heads to supersede in one event"
            );
        }
        this.assertStoredName(properties.name);
        const event = new NamingEvent({
            id: createId("naming"),
            nodeId: properties.nodeId,
            parentId: properties.parentId,
            name: properties.name,
            deleted: properties.deleted ?? false,
            causalDepth: maxDepth(properties.parentHeads),
            parentNamingIds: properties.parentHeads.map((head) => head.id),
            observedContentHeads: properties.observedContentHeads ?? [],
            createdAt: metadata.timestamp,
            authorKey: metadata.authorKey,
            machineLabel: metadata.machineLabel,
        });
        await this.withOrdinaryNamingAppend(
            "naming append",
            async () => {
                properties.enterCriticalTail?.();
                await this.entries.put(event, { unique: true });
                properties.profiler?.enter("writeFile.cacheApply", {
                    document: "naming",
                });
                this.cacheLocalWrite(event);
            },
            properties.expectedNamespaceEpoch
        );
        return event;
    }

    // ------------------------------------------------------------------
    // Content layer
    // ------------------------------------------------------------------

    /**
     * W1 dedup rule. A chunk put may be skipped only when BOTH hold: this is
     * a full replica, and a version younger than the skip horizon references
     * the chunk — such a witness cannot be retired by any collector for at
     * least retentionMs − skipHorizonMs, so the chunk stays referenced
     * everywhere while the new version propagates. Otherwise the chunk is
     * re-put NON-unique: the put links the existing head, which refreshes
     * its modified time (the age shield every collector honors) and gives
     * the old entry a non-CUT child that stops an in-flight delete's
     * recursive prune. Partial replicas always re-put so keep:"self"
     * protects the writer's own content.
     *
     * The per-chunk decisions are made from batched index reads, one slice
     * of up to CHUNK_QUERY_BATCH chunks at a time: one presence probe for
     * the slice, batched fresh-witness queries for its present chunks no
     * base witness covers, then the slice's puts, all before the next slice
     * is probed. Every decision is the one a per-chunk probe and witness
     * query would make against the same index state, and a put follows its
     * chunk's probe by at most one slice: an absent chunk is put unique
     * (no existing-key lookup), so its absence verdict must not age across
     * a whole large file while the chunk may replicate in from a peer; one
     * probed later sees the row and takes the linked put.
     * `witnessVersionIds` are the ids of versions this write loaded as its
     * causal parents; each is re-read from the local index in the first
     * slice's presence probe, and only a row that satisfies the W1 predicate
     * there (a file-version created at or after the horizon floor) witnesses
     * the chunks its chunkRefs list — exactly the rows a per-chunk witness
     * query would have matched. The ids select rows; they are never trusted
     * as evidence.
     */
    private async touchChunks(
        chunks: FileChunk[],
        dedup: "verify" | "off" | undefined,
        profile?: SharedFsWriteFileChunkCounters,
        witnessVersionIds: readonly string[] = []
    ) {
        const fullReplica = this.isFullReplica();
        const horizonFloor = BigInt(
            Math.max(0, Math.floor(this.clock() - this.skipHorizonMs))
        );
        // Opt-in profile counters: each timed step reads the clock only when
        // `profile` is present.
        if (dedup === "off" || !fullReplica) {
            await mapWithConcurrency(
                chunks,
                CHUNK_IO_CONCURRENCY,
                async (chunk) => {
                    if (profile) {
                        await profileChunkPut(
                            profile,
                            chunk,
                            "unprobedPuts",
                            () => this.entries.put(chunk)
                        );
                        return;
                    }
                    await this.entries.put(chunk);
                }
            );
            return;
        }
        if (chunks.length === 0) {
            return;
        }
        const baseIds = [...new Set(witnessVersionIds)].slice(
            0,
            BASE_WITNESS_LIMIT
        );
        // Chunks the base rows witness; read in the first slice's probe.
        let baseWitnessed: Set<string> | undefined;
        for (let offset = 0; offset < chunks.length; ) {
            // The base ids ride along in the first probe, which still covers
            // CHUNK_QUERY_BATCH ids in one query.
            const probeBaseIds = baseWitnessed ? [] : baseIds;
            const slice = chunks.slice(
                offset,
                offset + CHUNK_QUERY_BATCH - probeBaseIds.length
            );
            offset += slice.length;
            const probeStarted = profile && process.hrtime.bigint();
            const rows = await this.indexRowsById(
                [...probeBaseIds, ...slice.map((chunk) => chunk.id)],
                WITNESS_ROW_SHAPE,
                profile && (() => profile.probeQueries++)
            );
            if (profile) {
                profile.probes += slice.length;
                profile.probeNs += sharedFsMountProfileElapsedNs(probeStarted!);
            }
            if (!baseWitnessed) {
                baseWitnessed = new Set<string>();
                for (const id of probeBaseIds) {
                    const row = rows.get(id);
                    if (isFreshWitnessRow(row, horizonFloor)) {
                        for (const ref of row.chunkRefs) {
                            baseWitnessed.add(ref);
                        }
                    }
                }
            }
            const unresolved: string[] = [];
            for (const chunk of slice) {
                if (rows.has(chunk.id) && !baseWitnessed.has(chunk.id)) {
                    unresolved.push(chunk.id);
                }
            }
            let queryWitnessed: Set<string> | undefined;
            if (unresolved.length > 0) {
                const witnessStarted = profile && process.hrtime.bigint();
                queryWitnessed = await this.freshWitnessedChunkIds(
                    unresolved,
                    horizonFloor,
                    profile && (() => profile.witnessQueries++)
                );
                if (profile) {
                    profile.witnessNs += sharedFsMountProfileElapsedNs(
                        witnessStarted!
                    );
                }
            }
            const puts: {
                chunk: FileChunk;
                counter: "absentPuts" | "linkedPuts";
            }[] = [];
            for (const chunk of slice) {
                if (!rows.has(chunk.id)) {
                    // Absence verified by this slice's probe; a fresh chain
                    // with no existing-key lookup. Duplicate-id races are
                    // idempotent by construction under content addressing.
                    puts.push({ chunk, counter: "absentPuts" });
                } else if (
                    baseWitnessed.has(chunk.id) ||
                    queryWitnessed?.has(chunk.id)
                ) {
                    if (profile) {
                        profile.dedupSkips++;
                        profile.dedupSkipBytes += chunk.bytes.byteLength;
                        if (baseWitnessed.has(chunk.id)) {
                            profile.baseWitnessed++;
                        }
                    }
                } else {
                    puts.push({ chunk, counter: "linkedPuts" });
                }
            }
            // This slice's puts finish before the next slice is probed.
            await mapWithConcurrency(
                puts,
                CHUNK_IO_CONCURRENCY,
                async ({ chunk, counter }) => {
                    const put = () =>
                        counter === "absentPuts"
                            ? this.entries.put(chunk, { unique: true })
                            : this.entries.put(chunk);
                    if (profile) {
                        await profileChunkPut(profile, chunk, counter, put);
                        return;
                    }
                    await put();
                }
            );
        }
    }

    /**
     * Rows read straight from the local index. A local, unresolved Documents
     * query filters nothing on this peer (it passes no canRead), so it
     * matches exactly these rows, fields and `__context` included; it also
     * loads each row's log head for its result envelope, which no caller
     * reads, and drains in OFFSET pages. Without a `limit` this is one
     * indexer statement. `shape` narrows the returned fields. At most
     * `limit + 1` rows (every row without a `limit`); `complete` only when
     * they are provably every matching row.
     */
    private async localIndexRows(
        query: Query[],
        options: { limit?: number; shape?: Shape } = {}
    ): Promise<{ rows: any[]; complete: boolean }> {
        this.rowQueries++;
        return this.readLocalIndex(query, options.shape, async (iterator) => {
            if (options.limit === undefined) {
                const results = await iterator.all();
                return {
                    rows: results.map((result) => result.value),
                    complete: true,
                };
            }
            const results = await iterator.next(options.limit + 1);
            return {
                rows: results.map((result) => result.value),
                complete:
                    results.length <= options.limit && iterator.done() === true,
            };
        });
    }

    /**
     * Every raw local index read of the filesystem goes through here; the
     * readiness taps fail closed through their own port (readiness/tap.ts).
     * `read` drives one iterator over `query`; this opens and closes it and
     * reads nothing itself, so a lone `all()` stays one statement. The raw
     * index answers a closing store with no rows rather than an error, so a
     * read that starts, or is in flight, while the store closes can come
     * back short or empty. The DocumentIndex is marked closed before its index starts
     * closing, and close() moves to a new open generation before either,
     * so a read that starts or returns on a closed program, a closed
     * DocumentIndex or a later generation throws ClosedError, as a
     * Documents read would, and never reports rows as absent. A read that
     * fails on a closed store throws ClosedError too.
     */
    private async readLocalIndex<R>(
        query: Query[],
        shape: Shape | undefined,
        read: (iterator: IndexIterator<any, Shape | undefined>) => Promise<R>
    ): Promise<R> {
        const documentIndex = this.entries.index;
        const generation = this.openGeneration;
        const assertReadable = () => {
            if (
                this.closed ||
                documentIndex.closed ||
                this.openGeneration !== generation
            ) {
                throw new ClosedError();
            }
        };
        assertReadable();
        const iterator = documentIndex.index.iterate(
            { query },
            shape ? { shape } : undefined
        );
        let result: R;
        try {
            result = await read(iterator);
        } catch (error) {
            assertReadable();
            throw error;
        } finally {
            await iterator.close();
        }
        assertReadable();
        return result;
    }

    /**
     * Index-only presence for many ids: the local rows of the present ones,
     * keyed by id, with the `shape` fields. The same primary-key lookup as
     * hasDocument, batched as an Or of id matches.
     */
    private async indexRowsById(
        ids: readonly string[],
        shape: Shape,
        onQuery?: () => void
    ): Promise<Map<string, any>> {
        const found = new Map<string, any>();
        const unique = [...new Set(ids)];
        for (let i = 0; i < unique.length; i += CHUNK_QUERY_BATCH) {
            const batch = unique.slice(i, i + CHUNK_QUERY_BATCH);
            const { rows } = await this.localIndexRows(
                [
                    batch.length === 1
                        ? new StringMatch({ key: "id", value: batch[0] })
                        : new Or(
                              batch.map(
                                  (id) =>
                                      new StringMatch({ key: "id", value: id })
                              )
                          ),
                ],
                { shape }
            );
            onQuery?.();
            for (const row of rows) {
                found.set(row.id, row);
            }
        }
        return found;
    }

    /**
     * The chunk ids a fresh witness references: some file-version row in the
     * local index with createdAt at or after `horizonFloor` lists the id in
     * its chunkRefs. Answers the per-chunk W1 witness query for up to
     * CHUNK_QUERY_BATCH chunks per round: one Or over chunkRefs finds
     * matching rows, and one by-id read of those rows lists the chunks they
     * witness. A round that cannot prove it read every matching row narrows
     * the Or to the ids no row has witnessed yet; every such round witnesses
     * at least one more id, so a batch needs at most one round per id and
     * usually one. `onQuery` counts rounds.
     */
    private async freshWitnessedChunkIds(
        chunkIds: readonly string[],
        horizonFloor: bigint,
        onQuery?: () => void
    ): Promise<Set<string>> {
        const witnessQuery = (refs: string[]): Query[] => [
            new StringMatch({ key: "kind", value: "file-version" }),
            refs.length === 1
                ? new StringMatch({ key: "chunkRefs", value: refs[0] })
                : new Or(
                      refs.map(
                          (ref) =>
                              new StringMatch({ key: "chunkRefs", value: ref })
                      )
                  ),
            new IntegerCompare({
                key: "createdAt",
                compare: Compare.GreaterOrEqual,
                value: horizonFloor,
            }),
        ];
        const witnessed = new Set<string>();
        for (let i = 0; i < chunkIds.length; i += CHUNK_QUERY_BATCH) {
            const pending = new Set(chunkIds.slice(i, i + CHUNK_QUERY_BATCH));
            while (pending.size > 0) {
                const refs = [...pending];
                const { rows: matches, complete } = await this.localIndexRows(
                    witnessQuery(refs),
                    { limit: CHUNK_WITNESS_PAGE, shape: { id: true } }
                );
                onQuery?.();
                if (refs.length === 1) {
                    // Exactly the per-chunk witness query and its answer.
                    if (matches.length > 0) witnessed.add(refs[0]);
                    break;
                }
                let progressed = false;
                if (matches.length > 0) {
                    // Which pending refs the matching rows list, re-read by
                    // id: returning chunkRefs from the filtering query itself
                    // multiplies its child-table join per row.
                    const listed = await this.indexRowsById(
                        matches.map((match) => match.id),
                        WITNESS_ROW_SHAPE
                    );
                    for (const row of listed.values()) {
                        if (!isFreshWitnessRow(row, horizonFloor)) continue;
                        for (const ref of row.chunkRefs) {
                            if (pending.delete(ref)) {
                                witnessed.add(ref);
                                progressed = true;
                            }
                        }
                    }
                }
                if (complete) {
                    // Every matching row was read: the rest have no witness.
                    break;
                }
                if (!progressed) {
                    // Unreachable unless the matching rows vanished before
                    // their re-read; answer the rest with exact per-chunk
                    // queries rather than risk a loop.
                    for (const ref of pending) {
                        const single = await this.localIndexRows(
                            witnessQuery([ref]),
                            { limit: 0, shape: { id: true } }
                        );
                        onQuery?.();
                        if (single.rows.length > 0) {
                            witnessed.add(ref);
                        }
                    }
                    break;
                }
            }
        }
        return witnessed;
    }

    /**
     * W2: once a version references `chunks`, re-verify each is still
     * present (one batched index-only probe) and re-put from memory any a
     * concurrently executing collector removed inside the probe window.
     */
    private async reverifyChunks(
        chunks: FileChunk[],
        counters?: { reputs: number; reputBytes: number }
    ) {
        if (chunks.length === 0) {
            return;
        }
        const present = await this.indexRowsById(
            chunks.map((chunk) => chunk.id),
            { id: true }
        );
        await mapWithConcurrency(
            chunks.filter((chunk) => !present.has(chunk.id)),
            CHUNK_IO_CONCURRENCY,
            async (chunk) => {
                if (counters) {
                    counters.reputs++;
                    counters.reputBytes += chunk.bytes.byteLength;
                }
                await this.putPreferLinked(chunk);
            }
        );
    }

    /** All version documents for a node. */
    private async versionDocumentsForNode(
        nodeId: string
    ): Promise<FileVersion[]> {
        const documents = await this.queryDocuments<SharedFsEntry>([
            new StringMatch({ key: "nodeId", value: nodeId }),
            new StringMatch({ key: "kind", value: "file-version" }),
        ]);
        const versions = documents.filter(
            (document): document is FileVersion =>
                document instanceof FileVersion
        );
        if (this.bootstrapPhase !== "overlay-active") {
            return versions;
        }
        // Overlay read point: union the snapshot's full version documents
        // for this node (read view only; nothing enters the store).
        const bucket = this.overlayVersions.get(nodeId);
        if (!bucket || bucket.size === 0) {
            return versions;
        }
        const seen = new Set(versions.map((doc) => doc.id));
        for (const id of bucket.keys()) {
            if (!seen.has(id)) {
                const doc = this.overlayDocs.get(id);
                if (doc instanceof FileVersion) {
                    versions.push(doc);
                }
            }
        }
        return versions;
    }

    private contentHeads<T extends VersionLike>(documents: T[]): T[] {
        const heads = computeHeads(documents, (doc) => doc.parentVersionIds);
        // Stored depth, same rationale as naming winners: retiring ancestors
        // must never change the visible head.
        return [...heads].sort(compareVersionRank);
    }

    /**
     * Content heads served from index rows: per-operation cost is flat in
     * the number of retained versions' SIZE (rows are tiny), and no
     * documents are resolved. Callers needing bytes resolve exactly the
     * winning version document.
     */
    private async headsForNode(nodeId: string): Promise<VersionLike[]> {
        return (await this.headsForNodes([nodeId])).get(nodeId) ?? [];
    }

    /** Content heads for many nodes with batched row queries. */
    private async headsForNodes(
        nodeIds: string[]
    ): Promise<Map<string, VersionLike[]>> {
        const byNode = new Map<string, VersionLike[]>();
        const misses: string[] = [];
        const fillEpochs = new Map<string, string>();
        for (const nodeId of nodeIds) {
            const cached = this.versionRowCache.get(nodeId);
            if (cached) {
                byNode.set(nodeId, [...cached.values()]);
            } else {
                byNode.set(nodeId, []);
                misses.push(nodeId);
                fillEpochs.set(nodeId, this.epochOf(nodeId));
            }
        }
        for (let i = 0; i < misses.length; i += HEAD_QUERY_BATCH) {
            const batch = misses.slice(i, i + HEAD_QUERY_BATCH);
            const rows = await this.queryRows([
                new StringMatch({ key: "kind", value: "file-version" }),
                batch.length === 1
                    ? new StringMatch({ key: "nodeId", value: batch[0] })
                    : new Or(
                          batch.map(
                              (nodeId) =>
                                  new StringMatch({
                                      key: "nodeId",
                                      value: nodeId,
                                  })
                          )
                      ),
            ]);
            for (const raw of rows) {
                const row = versionRowOf(raw);
                byNode.get(row.nodeId)?.push(row);
            }
        }
        for (const nodeId of misses) {
            // Epoch-gated install; see namingStatesForNodes.
            if (this.epochOf(nodeId) !== fillEpochs.get(nodeId)) {
                continue;
            }
            this.versionRowCache.set(
                nodeId,
                new Map((byNode.get(nodeId) ?? []).map((row) => [row.id, row]))
            );
        }
        this.boundCache(this.versionRowCache);
        const result = new Map<string, VersionLike[]>();
        for (const [nodeId, rows] of byNode) {
            // Overlay union after the cache install: read view only.
            result.set(
                nodeId,
                this.contentHeads(this.overlayUnionVersions(nodeId, rows))
            );
        }
        return result;
    }

    /** Every stored version row of a file node, keyed by id (read view). */
    private async versionRowsFor(
        nodeId: string
    ): Promise<Map<string, VersionLike>> {
        const cached = this.versionRowCache.get(nodeId);
        const rows = cached
            ? [...cached.values()]
            : (
                  await this.queryRows([
                      new StringMatch({ key: "kind", value: "file-version" }),
                      new StringMatch({ key: "nodeId", value: nodeId }),
                  ])
              ).map(versionRowOf);
        return new Map(
            this.overlayUnionVersions(nodeId, rows).map((row) => [row.id, row])
        );
    }

    /**
     * The mode and mtime a file shows and its next write inherits: the
     * visible head's, merged with every head holding the same bytes, so a
     * concurrent chmod and touch both survive. `heads` is best-ranked first.
     */
    private async headMeta(
        heads: VersionLike[]
    ): Promise<{ mode: number; mtime: bigint } | undefined> {
        const visible = heads[0];
        if (!visible) {
            return undefined;
        }
        const same = heads.filter(
            (head) => head.contentHash === visible.contentHash
        );
        if (
            same.every(
                (head) =>
                    head.mode === visible.mode && head.mtime === visible.mtime
            )
        ) {
            return { mode: visible.mode, mtime: visible.mtime };
        }
        // Memoized per node until its rows change (the epoch moves), so a
        // diverged file's stat, list and getattr do not repeat the walk.
        const memoKey = `${this.epochOf(visible.nodeId)}|${same
            .map((head) => head.id)
            .join(",")}`;
        const memo = this.headMetaMemo.get(visible.nodeId);
        if (memo?.key === memoKey) {
            return memo.meta;
        }
        const sole = await this.soleHead(visible.nodeId, same);
        const meta = sole
            ? { mode: sole.mode, mtime: sole.mtime }
            : mergeHeadMeta(same, await this.versionRowsFor(visible.nodeId));
        // The bootstrap overlay can change rows without moving the epoch.
        if (this.bootstrapPhase !== "overlay-active") {
            this.headMetaMemo.delete(visible.nodeId);
            this.headMetaMemo.set(visible.nodeId, { key: memoKey, meta });
            for (const nodeId of this.headMetaMemo.keys()) {
                if (
                    this.headMetaMemo.size <= SharedFileSystem.CACHE_NODE_LIMIT
                ) {
                    break;
                }
                this.headMetaMemo.delete(nodeId);
            }
        }
        return meta;
    }

    /**
     * The one of `heads` that every other one is an ancestor of, if any: the
     * merge of such heads is its metadata (see mergeHeadMeta). A mount
     * save's opened version under a head the save took in is the common
     * case. The walk goes no deeper than the shallowest other head, since a
     * parent is never deeper than its child, so it covers only the history
     * between them. Undefined when no head qualifies, or when a row on the
     * way is missing (the full merge resolves a retired copy).
     */
    private async soleHead(
        nodeId: string,
        heads: VersionLike[]
    ): Promise<VersionLike | undefined> {
        const rowOf = await this.versionRowLookup(nodeId);
        for (const candidate of heads) {
            const others = heads.filter((head) => head.id !== candidate.id);
            const pending = new Set(others.map((head) => head.id));
            if (pending.size === 0) {
                return candidate;
            }
            const floor = others.reduce(
                (min, head) =>
                    head.causalDepth < min ? head.causalDepth : min,
                candidate.causalDepth
            );
            const seen = new Set<string>();
            const stack = [...candidate.parentVersionIds];
            let missing = false;
            for (
                let id = stack.pop();
                id !== undefined && pending.size > 0;
                id = stack.pop()
            ) {
                if (seen.has(id)) {
                    continue;
                }
                seen.add(id);
                pending.delete(id);
                const row = rowOf(id);
                if (!row) {
                    missing = true;
                } else if (row.causalDepth >= floor) {
                    stack.push(...row.parentVersionIds);
                }
            }
            if (pending.size === 0) {
                return candidate;
            }
            if (missing) {
                return undefined;
            }
        }
        return undefined;
    }

    private versionInfo(
        head: VersionLike,
        path: string,
        heads: VersionLike[]
    ): SharedFsVersionInfo {
        return {
            id: head.id,
            nodeId: head.nodeId,
            path,
            size: head.size,
            contentHash: head.contentHash,
            mode: head.mode,
            mtime: head.mtime,
            parentVersionIds: head.parentVersionIds,
            createdAt: head.createdAt,
            authorKey: head.authorKey ?? "",
            machineLabel: head.machineLabel ?? "",
            head: heads.some((candidate) => candidate.id === head.id),
        };
    }

    private entryInfoFor(
        winner: NamingLike,
        path: string,
        options: {
            heads?: VersionLike[];
            /** headMeta(heads); the visible head's when absent. */
            meta?: { mode: number; mtime: bigint };
            namingConflict?: boolean;
        } = {}
    ): SharedFsEntryInfo | undefined {
        const kind = nodeKindOf(winner.nodeId);
        if (kind === "directory") {
            return {
                path,
                nodeId: winner.nodeId,
                parentId: winner.parentId,
                name: winner.name,
                kind,
                size: 0n,
                updatedAt: winner.createdAt,
                authorKey: winner.authorKey ?? "",
                machineLabel: winner.machineLabel ?? "",
                conflict: false,
                namingConflict: options.namingConflict || undefined,
            };
        }
        const visible = options.heads?.[0];
        if (!visible) {
            // File node without any replicated content yet.
            return undefined;
        }
        return {
            path,
            nodeId: winner.nodeId,
            parentId: winner.parentId,
            name: winner.name,
            kind,
            size: visible.size,
            updatedAt: options.meta?.mtime ?? visible.mtime,
            authorKey: winner.authorKey ?? "",
            machineLabel: winner.machineLabel ?? "",
            conflict: contentConflictHeads(options.heads ?? []).length > 1,
            versionId: visible.id,
            headVersionIds: options.heads?.map((head) => head.id) ?? [],
            contentHash: visible.contentHash,
            mode: options.meta?.mode ?? visible.mode,
            namingConflict: options.namingConflict || undefined,
        };
    }

    // ------------------------------------------------------------------
    // Public filesystem API
    // ------------------------------------------------------------------

    /**
     * Metadata for a single path. `undefined` when the path does not exist.
     */
    async stat(path: string): Promise<SharedFsEntryInfo | undefined> {
        const normalized = normalizeFsPath(path);
        const resolved = await this.resolvePath(normalized);
        if (!resolved) {
            return undefined;
        }
        if (resolved.kind === "root") {
            return {
                path: "/",
                nodeId: ROOT_NODE_ID,
                name: "",
                kind: "directory",
                size: 0n,
                updatedAt: 0n,
                authorKey: "",
                machineLabel: "",
                conflict: false,
            };
        }
        const namingConflict = resolved.state.conflicted || resolved.contested;
        if (resolved.kind === "directory") {
            return this.entryInfoFor(resolved.winner, resolved.path, {
                namingConflict,
            });
        }
        const heads = await this.headsForNode(resolved.nodeId);
        return this.entryInfoFor(resolved.winner, resolved.path, {
            heads,
            meta: await this.headMeta(heads),
            namingConflict,
        });
    }

    async mkdir(path: string) {
        this.assertWriteReady("mkdir");
        const namespaceEpoch = this.captureOrdinaryNamespaceEpoch("mkdir");
        return this.runForegroundMutation("mkdir", (context) =>
            this.mkdirInner(path, namespaceEpoch, context)
        );
    }

    private async mkdirInner(
        path: string,
        namespaceEpoch: number,
        _context: ForegroundMutationContext
    ) {
        const normalized = normalizeFsPath(path);
        if (normalized === "/") {
            return;
        }
        this.assertWritableName(basename(normalized), "directory");
        if (await this.resolvePath(normalized)) {
            throw new SharedFsError(
                "EEXIST",
                `Path already exists: ${normalized}`
            );
        }
        const parentId = await this.resolveParent(normalized);
        await this.appendNamingEvent({
            nodeId: createId("dir"),
            parentId,
            name: basename(normalized),
            parentHeads: [],
            expectedNamespaceEpoch: namespaceEpoch,
        });
    }

    async writeFile(
        path: string,
        source: Uint8Array | string | AsyncIterable<Uint8Array>,
        options: WriteFileOptions = {}
    ): Promise<SharedFsWriteFileResult> {
        if (options.mountProfile !== undefined) {
            const profiler = createSharedFsWriteFileProfiler(
                options.mountProfile
            );
            if (profiler) {
                return this.profiledWriteFile(path, source, options, profiler);
            }
        }
        this.assertWriteReady("writeFile");
        const namespaceEpoch = this.captureOrdinaryNamespaceEpoch("writeFile");
        return this.runForegroundMutation("writeFile", (context) =>
            this.writeFileInner(path, source, options, namespaceEpoch, context)
        );
    }

    /**
     * A mount's save of an open file whose path another peer renamed,
     * replaced or deleted: writeFile onto the file node `nodeId` wherever it
     * is named now. Under a delete the delete stays visible and the save is a
     * recoverable `delete-vs-edit`. `path` is where the mount last saw the
     * node. `guard` vets the node's current path before anything is written
     * (IgnoreAwareFs applies its write policy there); the result names it.
     */
    async writeNodeForMount(
        nodeId: string,
        path: string,
        source: Uint8Array,
        options: WriteFileOptions = {},
        guard?: (path: string) => void
    ): Promise<SharedFsWriteFileResult> {
        this.assertWriteReady("writeFile");
        const namespaceEpoch = this.captureOrdinaryNamespaceEpoch("writeFile");
        return this.runForegroundMutation("writeFile", (context) =>
            this.writeFileInner(
                path,
                source,
                { ...options, expectedNodeId: nodeId },
                namespaceEpoch,
                context,
                undefined,
                { guard }
            )
        );
    }

    /**
     * The same write as {@link writeFile}, with its sequential sub-phases
     * reported to a mount profile (see SharedFsWriteFileProfilePhase). The
     * failing sub-phase is closed with the error's code.
     */
    private async profiledWriteFile(
        path: string,
        source: Uint8Array | string | AsyncIterable<Uint8Array>,
        options: WriteFileOptions,
        profiler: SharedFsWriteFileProfiler
    ): Promise<SharedFsWriteFileResult> {
        try {
            this.assertWriteReady("writeFile");
            const namespaceEpoch =
                this.captureOrdinaryNamespaceEpoch("writeFile");
            const result = await this.runForegroundMutation(
                "writeFile",
                (context) =>
                    this.writeFileInner(
                        path,
                        source,
                        options,
                        namespaceEpoch,
                        context,
                        profiler
                    )
            );
            profiler.finish();
            return result;
        } catch (error) {
            profiler.fail(error);
            throw error;
        }
    }

    private async writeFileInner(
        path: string,
        source: Uint8Array | string | AsyncIterable<Uint8Array>,
        options: WriteFileOptions,
        namespaceEpoch: number,
        context: ForegroundMutationContext,
        profiler?: SharedFsWriteFileProfiler,
        /** writeNodeForMount: `expectedNodeId` names the node, not a path guard. */
        byNode?: { guard?: (path: string) => void }
    ): Promise<SharedFsWriteFileResult> {
        let normalized = normalizeFsPath(path);
        if (normalized === "/") {
            throw new SharedFsError("EISDIR", "Cannot write to root");
        }
        if (!byNode) this.assertWritableName(basename(normalized), "file");
        const expectedParentNodeId = options.expectedParentNodeId;
        if (
            expectedParentNodeId !== undefined &&
            (typeof expectedParentNodeId !== "string" ||
                expectedParentNodeId.length === 0 ||
                options.expectedNodeId !== null)
        ) {
            throw new SharedFsError(
                "EINVAL",
                "expectedParentNodeId requires a non-empty value paired with expectedNodeId: null"
            );
        }
        assertFileMeta(options, FILE_MODES);
        const noOpHeadVersionIds = options.noOpIfHeadVersionIds;
        if (noOpHeadVersionIds !== undefined) {
            // Any number: past a head flood the write takes the best-ranked
            // heads it can list (see supersededHeads).
            const validIds =
                Array.isArray(noOpHeadVersionIds) &&
                noOpHeadVersionIds.every(
                    (id) => typeof id === "string" && id.length > 0
                );
            const uniqueIds = validIds
                ? new Set(noOpHeadVersionIds)
                : undefined;
            const existingMountShape =
                validIds &&
                typeof options.expectedNodeId === "string" &&
                options.expectedNodeId.length > 0 &&
                Array.isArray(options.baseVersionIds) &&
                options.baseVersionIds.length === 1 &&
                typeof options.baseVersionIds[0] === "string" &&
                options.baseVersionIds[0].length > 0 &&
                uniqueIds?.has(options.baseVersionIds[0]) === true;
            const createMountShape =
                validIds &&
                options.expectedNodeId === null &&
                options.baseVersionIds === undefined &&
                noOpHeadVersionIds.length === 0;
            if (
                !validIds ||
                uniqueIds!.size !== noOpHeadVersionIds.length ||
                options.chunkSize !== undefined ||
                (!existingMountShape && !createMountShape)
            ) {
                throw new SharedFsError(
                    "EINVAL",
                    "Invalid native-mount exact-head no-op request"
                );
            }
        }
        const bytes = await toBytes(source);
        const link = options.mode === SHARED_FS_MODE.symlink;
        if (link && !validSymlinkTarget(bytes)) {
            throw new SharedFsError(
                "EINVAL",
                `Symlink target must be 1-${MAX_SYMLINK_TARGET_BYTES} bytes of UTF-8 without NUL: ${normalized}`
            );
        }
        profiler?.set("bytes", bytes.byteLength);
        profiler?.enter("writeFile.resolvePath");
        const expectedNodeId = options.expectedNodeId;
        let resolved: ResolvedPath | undefined;
        if (byNode) {
            // Wherever the node is named now, or where its delete left it.
            const state =
                typeof expectedNodeId === "string" &&
                nodeKindOf(expectedNodeId) === "file"
                    ? await this.namingStateForNode(expectedNodeId)
                    : undefined;
            if (!state) {
                throw new SharedFsError(
                    "ENOENT",
                    `File node no longer exists: ${expectedNodeId}`
                );
            }
            normalized = await this.pathForNode(state.nodeId, new Map());
            byNode.guard?.(normalized);
            resolved = {
                kind: "file",
                nodeId: state.nodeId,
                winner: state.winner,
                state,
                contested: false,
                path: normalized,
            };
        } else {
            resolved = await this.resolvePath(normalized);
        }
        const resolvedNodeId = resolved?.nodeId ?? null;
        const assertExpectedNode = async (
            checkpoint: SharedFsExpectedNodeMismatchCheckpoint
        ) => {
            // A version is bound to its node: only a path write is guarded.
            if (expectedNodeId === undefined || byNode) {
                return;
            }
            profiler?.enter("writeFile.guard", { checkpoint });
            const current = await this.resolvePath(normalized);
            const currentNodeId = current?.nodeId ?? null;
            if (currentNodeId !== expectedNodeId) {
                throw new SharedFsExpectedNodeMismatchError(
                    normalized,
                    expectedNodeId,
                    currentNodeId,
                    checkpoint
                );
            }
        };
        if (expectedNodeId !== undefined && resolvedNodeId !== expectedNodeId) {
            throw new SharedFsExpectedNodeMismatchError(
                normalized,
                expectedNodeId,
                resolvedNodeId,
                "initial",
                `Path changed before writing ${normalized}; expected ${expectedNodeId ?? "an absent path"}, found ${resolvedNodeId ?? "an absent path"}`
            );
        }
        if (resolved?.kind === "directory" || resolved?.kind === "root") {
            throw new SharedFsError(
                "EISDIR",
                `Path is a directory: ${normalized}`
            );
        }
        const existingNodeId = resolved?.nodeId;
        profiler?.set("existing", existingNodeId !== undefined);
        profiler?.enter("writeFile.readHeads");
        const currentHeads = existingNodeId
            ? await this.headsForNode(existingNodeId)
            : [];
        if (
            currentHeads.length > 0 &&
            (currentHeads[0].mode === SHARED_FS_MODE.symlink) !== link
        ) {
            // The node type is fixed: bytes never retarget a symlink and a
            // regular file never becomes one.
            throw new SharedFsError(
                "EINVAL",
                `${link ? "Not a symlink" : "Path is a symlink"}: ${normalized}`
            );
        }
        profiler?.set("heads", currentHeads.length);
        profiler?.enter("writeFile.hash", { bytes: bytes.byteLength });
        // Keep hashing at the historical post-lookup point for every caller.
        // In particular, do not lengthen the interval in which a caller-owned
        // Uint8Array could change after its digest was computed.
        const contentHash = sha256Base64Sync(bytes);
        const expectedHeadIds =
            noOpHeadVersionIds !== undefined
                ? new Set(noOpHeadVersionIds)
                : undefined;
        const exactHeadSetMatches =
            noOpHeadVersionIds !== undefined &&
            expectedHeadIds !== undefined &&
            noOpHeadVersionIds.length === currentHeads.length &&
            expectedHeadIds.size === noOpHeadVersionIds.length &&
            currentHeads.every((head) => expectedHeadIds.has(head.id));
        const explicitBaseId =
            options.baseVersionIds?.length === 1
                ? options.baseVersionIds[0]
                : undefined;
        // The metadata the file shows: the visible head's, merged with the
        // other heads holding its bytes (see headMeta).
        const shown = await this.headMeta(currentHeads);
        const sameMeta =
            shown !== undefined &&
            (options.mode ?? shown.mode) === shown.mode &&
            (options.mtime === undefined ||
                BigInt(options.mtime) === shown.mtime);
        const exactMountHead =
            noOpHeadVersionIds !== undefined &&
            options.chunkSize === undefined &&
            explicitBaseId !== undefined &&
            currentHeads[0]?.id === explicitBaseId &&
            exactHeadSetMatches;
        // Every head already holds these bytes and the file shows this mode.
        // Explicit baseVersionIds outside the mount (conflict flows) and
        // explicit chunk sizes (re-chunking migrations) always create a
        // version.
        const sameBytes =
            options.chunkSize === undefined &&
            (noOpHeadVersionIds !== undefined ||
                options.baseVersionIds === undefined) &&
            currentHeads.length > 0 &&
            currentHeads.every((head) => head.contentHash === contentHash) &&
            shown !== undefined &&
            (options.mode ?? shown.mode) === shown.mode;
        // Unchanged save: the file shows this mtime too.
        const unchangedSave = sameBytes && sameMeta;
        // A mount commit of the visible bytes and metadata of a file already
        // in conflict stays a no-op, as before: the conflict is already
        // listed.
        const conflictedMountSave =
            exactMountHead &&
            contentConflictHeads(currentHeads).length > 1 &&
            currentHeads[0].contentHash === contentHash &&
            sameMeta;
        // Idempotent save: an unchanged save mints nothing when this replica
        // already wrote these bytes (see unchangedSaveIsNoOp); otherwise it is
        // recorded as a copy below. A mount reports "unchanged" only over its
        // exact opened heads.
        if (
            conflictedMountSave ||
            (unchangedSave &&
                (noOpHeadVersionIds === undefined || exactMountHead) &&
                (await this.unchangedSaveIsNoOp(existingNodeId!, currentHeads)))
        ) {
            if (expectedNodeId !== undefined) {
                await assertExpectedNode("no-op");
            }
            profiler?.enter("writeFile.result", {
                outcome: "unchanged",
                newFile: false,
            });
            // The metadata the file shows, which may merge several heads.
            const info = {
                ...this.versionInfo(currentHeads[0], normalized, currentHeads),
                mode: shown!.mode,
                mtime: shown!.mtime,
            };
            return noOpHeadVersionIds === undefined
                ? info
                : { ...info, mountWriteOutcome: "unchanged" as const };
        }
        if ((options.baseVersionIds?.length ?? 0) > MAX_CAUSAL_PARENTS) {
            // The indexer's batched child-table insert has a bound-variable
            // ceiling (~8191 rows), same as chunk references.
            throw new SharedFsError(
                "EINVAL",
                "too many base versions for one write"
            );
        }
        let parentVersionIds: string[];
        let parentVersions: VersionLike[];
        if (options.baseVersionIds !== undefined) {
            profiler?.enter("writeFile.loadBase", {
                baseVersions: options.baseVersionIds.length,
            });
            parentVersionIds = [...options.baseVersionIds];
            parentVersions = [];
            for (const parentId of parentVersionIds) {
                const parent = await this.getDocument<SharedFsEntry>(parentId);
                if (parent instanceof FileVersion) {
                    if (
                        expectedNodeId !== undefined &&
                        parent.nodeId !== expectedNodeId
                    ) {
                        throw new SharedFsExpectedNodeMismatchError(
                            normalized,
                            expectedNodeId,
                            parent.nodeId,
                            "base-version",
                            `Base version ${parentId} no longer belongs to the expected node at ${normalized}`
                        );
                    }
                    if ((parent.mode === SHARED_FS_MODE.symlink) !== link) {
                        // A base may come from another node; inheritMeta
                        // must never pass its type on to this write.
                        throw new SharedFsError(
                            "EINVAL",
                            `Base version ${parentId} is ${link ? "not " : ""}a symlink: ${normalized}`
                        );
                    }
                    parentVersions.push(parent);
                } else if (expectedNodeId !== undefined) {
                    throw new SharedFsExpectedNodeMismatchError(
                        normalized,
                        expectedNodeId,
                        null,
                        "base-version",
                        `Base version ${parentId} is unavailable for the expected node at ${normalized}`
                    );
                }
            }
            // Absorb current heads holding a base's bytes (a concurrent
            // chmod or touch), so they merge instead of forking. Like any
            // ordinary version, the write then ranks one deeper than every
            // parent, absorbed heads included: a recorded copy of such a
            // head keeps that head's depth, so it can never tie with a
            // change made on top of it. The best-ranked of them, past a head
            // flood (see supersededHeads).
            const baseHashes = new Set(
                parentVersions.map((parent) => parent.contentHash)
            );
            for (const head of currentHeads) {
                if (
                    parentVersionIds.length < MAX_CAUSAL_PARENTS &&
                    baseHashes.has(head.contentHash) &&
                    !parentVersionIds.includes(head.id)
                ) {
                    parentVersionIds.push(head.id);
                    parentVersions.push(head);
                }
            }
        } else {
            parentVersions = supersededHeads(currentHeads);
            parentVersionIds = parentVersions.map((head) => head.id);
        }
        // Same bytes as a current head (a metadata-only write): reuse its
        // chunk list with no chunk IO while every chunk is local. Heads are
        // never retired, so the head keeps referencing those chunks and
        // Guard D is the backstop. A superseded base takes the full path.
        const sameBytesHead =
            options.chunkSize === undefined && options.dedup !== "off"
                ? currentHeads.find((head) => head.contentHash === contentHash)
                : undefined;
        // A mount's explicit base is already loaded: reuse that document.
        const reused =
            sameBytesHead &&
            (parentVersions.find(
                (parent) =>
                    parent.id === sameBytesHead.id &&
                    parent instanceof FileVersion
            ) ??
                (sameBytesHead instanceof FileVersion
                    ? sameBytesHead
                    : await this.getDocument<SharedFsEntry>(sameBytesHead.id)));
        // A save that keeps the bytes and mode of every parent is recorded as
        // a copy of the best-ranked parent: it keeps that parent's depth (no
        // +1) and takes its rank prefix (see recordedCopyId), so it ranks
        // exactly where that parent ranked and never changes which version
        // is visible. Through writeFile the parents are the heads (an
        // unchanged save that was not a no-op). Through a mount they are the
        // version the open file showed and the heads holding its bytes, even
        // when other heads hold a change that arrived after the open: those
        // stay heads. A mount commit carries a new mtime. When the last write
        // or truncate set it (mtimeFromWrite), the save changed nothing but
        // that clock and is a copy too, whoever wrote the bytes. When a
        // utimens set it, over bytes this replica authored (an ordinary
        // version of them among the parents or the versions they copy, see
        // copiedVersions, not just its own copy of another replica's bytes)
        // it is an ordinary version, as a touch is. A parent without a
        // canonical id leaves the save an ordinary version. So does a merge
        // of parents whose modes differ when the best-ranked one lacks the
        // merged mode (a concurrent chmod of another parent): a copy always
        // has the mode of the version it copies, which stands in for it once
        // GC retires it (see metaMergeBase). The merge takes only concurrent
        // parents (see mergeHeadMeta): the opened version under a head the
        // save took in is only a merge base candidate. A copy may list one
        // parent more, so a save over MAX_CAUSAL_PARENTS parents is not one.
        const ranked = [...parentVersions].sort(compareVersionRank);
        const parentMeta = await this.headMeta(ranked);
        const keepsParents =
            parentVersionIds.length < MAX_CAUSAL_PARENTS &&
            options.chunkSize === undefined &&
            (noOpHeadVersionIds !== undefined ||
                options.baseVersionIds === undefined) &&
            parentMeta !== undefined &&
            ranked.every((parent) => parent.contentHash === contentHash) &&
            (options.mode ?? parentMeta.mode) === parentMeta.mode &&
            parentMeta.mode === ranked[0].mode;
        const copied = keepsParents
            ? await this.copiedVersions(existingNodeId!, ranked)
            : [];
        const copyId =
            keepsParents &&
            (options.mtime === undefined ||
                BigInt(options.mtime) === parentMeta!.mtime ||
                (noOpHeadVersionIds !== undefined &&
                    (options.mtimeFromWrite === true ||
                        !this.wroteAny(copied, true))))
                ? recordedCopyId(ranked[0])
                : undefined;
        const recordedCopy = copyId !== undefined;
        if (recordedCopy) {
            parentVersionIds = copyParentIds(
                parentVersionIds,
                ranked[0],
                copied
            );
        }
        const versionId = copyId ?? createId("version");
        let chunkIds: string[];
        let uniqueChunks: FileChunk[] | undefined;
        if (
            reused instanceof FileVersion &&
            (await this.indexRowsById(reused.chunkIds, { id: true })).size ===
                new Set(reused.chunkIds).size
        ) {
            chunkIds = reused.chunkIds;
            this.enterForegroundMutationCriticalTail(context);
        } else {
            profiler?.enter("writeFile.chunk", { bytes: bytes.byteLength });
            // Content-addressed chunks: identical bytes — across versions of
            // this file or across entirely different files — share one chunk
            // document. Only chunks the store has not seen (or cannot prove
            // fresh) are re-put; see touchChunks for the dedup safety rules.
            const orderedChunks = chunkBytes(bytes, options.chunkSize).map(
                (chunk) => new FileChunk({ bytes: chunk })
            );
            uniqueChunks = [
                ...new Map(
                    orderedChunks.map((chunk) => [chunk.id, chunk])
                ).values(),
            ];
            if (uniqueChunks.length > MAX_FILE_VERSION_UNIQUE_CHUNKS) {
                // The indexer's batched child-table insert has a bound-variable
                // ceiling (~8191 rows). Larger files need a larger chunk size.
                throw new SharedFsError(
                    "EINVAL",
                    `File has ${uniqueChunks.length} unique chunks; raise chunkSize (default ${DEFAULT_FILE_CHUNK_SIZE} bytes supports ~4 GiB per version)`
                );
            }
            profiler?.set("chunks", orderedChunks.length);
            profiler?.set("uniqueChunks", uniqueChunks.length);
            profiler?.enter("writeFile.touchChunks", {
                chunks: uniqueChunks.length,
                dedup: options.dedup ?? "verify",
            });
            this.enterForegroundMutationCriticalTail(context);
            await this.touchChunks(
                uniqueChunks,
                options.dedup,
                profiler?.counters(createSharedFsWriteFileChunkCounters()),
                // The parents this write loaded (explicit base documents, or the
                // current head rows); touchChunks re-reads each from the local
                // index before letting it witness anything.
                parentVersions.map((parent) => parent.id)
            );
            chunkIds = orderedChunks.map((chunk) => chunk.id);
        }
        // Path lookup, base loading, hashing and chunk IO all await. Recheck
        // immediately before publishing the node-scoped version so a local
        // replacement that landed during that work cannot receive these
        // bytes. The version always remains bound to the node captured above.
        if (expectedNodeId !== undefined) {
            await assertExpectedNode("before-version");
        }
        profiler?.enter("writeFile.versionPut", {
            parents: parentVersionIds.length,
            chunkRefs: chunkIds.length,
        });
        const metadata = this.signedMetadata();
        const nodeId = existingNodeId ?? createId("file");
        const version = new FileVersion({
            id: versionId,
            nodeId,
            parentVersionIds,
            causalDepth: recordedCopy
                ? ranked[0].causalDepth
                : maxDepth(parentVersions),
            contentHash,
            size: BigInt(bytes.byteLength),
            ...inheritMeta(
                parentVersions,
                contentHash,
                metadata.timestamp,
                options,
                parentMeta
            ),
            chunkIds,
            createdAt: metadata.timestamp,
            authorKey: metadata.authorKey,
            machineLabel: metadata.machineLabel,
        });
        this.throwIfForegroundMutationInactive(context);
        await this.entries.put(version, { unique: true });
        profiler?.enter("writeFile.cacheApply", { document: "version" });
        this.cacheLocalWrite(version);
        // W2: the version now references the chunks; re-verify every chunk
        // is still present and re-put from memory any that a concurrently
        // executing collector removed inside the probe window.
        if (uniqueChunks && options.dedup !== "off") {
            profiler?.enter("writeFile.verifyChunks", {
                chunks: uniqueChunks.length,
            });
            const verified = profiler?.counters({ reputs: 0, reputBytes: 0 });
            await this.reverifyChunks(uniqueChunks, verified);
        }
        if (!existingNodeId) {
            // Brand-new path: content first, then the naming event that
            // makes it visible. Writes to existing files never touch naming
            // — a concurrent rename can no longer be reverted by a save.
            if (expectedNodeId !== undefined) {
                await assertExpectedNode("before-naming");
            }
            profiler?.enter("writeFile.resolveParent", {
                guarded: expectedNodeId === null,
            });
            const parentId =
                expectedNodeId === null
                    ? await this.resolveExpectedCreateParent(
                          normalized,
                          expectedParentNodeId
                      )
                    : await this.resolveParent(normalized);
            profiler?.enter("writeFile.namingPut");
            await this.appendNamingEvent({
                nodeId,
                parentId,
                name: basename(normalized),
                parentHeads: [],
                expectedNamespaceEpoch: namespaceEpoch,
                profiler,
            });
        } else {
            // A replacement that won while the node-scoped version was being
            // persisted remains untouched and is reported as retryable. The
            // just-written version stays attached to the old node and cannot
            // alter the replacement's visible content.
            if (expectedNodeId !== undefined) {
                await assertExpectedNode("after-version");
            }
        }
        profiler?.enter("writeFile.result", {
            outcome: "created",
            newFile: !existingNodeId,
        });
        const referenced = new Set(parentVersionIds);
        const heads = [
            version,
            ...currentHeads.filter((head) => !referenced.has(head.id)),
        ];
        const result = this.versionInfo(version, normalized, heads);
        return noOpHeadVersionIds !== undefined
            ? { ...result, mountWriteOutcome: "created" }
            : result;
    }

    /**
     * Apply many file operations as one write-set. Far cheaper than
     * sequential writeFile calls (parents resolved once against a shared
     * overlay, chunk-dedup probes and chunk IO batched across the whole
     * set), and every applied document carries one changesetId — a
     * queryable, commit-like handle over the multi-file change.
     *
     * Missing parent directories are created. Atomicity contract: per file
     * always (content chunks land before the version that references them,
     * and a NEW file's naming event lands last, so a crashed or replicated
     * prefix never shows a partially present new file). Across entries the
     * batch is NOT transactional: an edit to an existing file becomes
     * visible as soon as its version lands, a crash mid-batch can leave a
     * prefix of edits applied, and remote peers apply the batch's documents
     * incrementally. Delete events are appended after all creates so every
     * intermediate state is data-preserving — a rename expressed as
     * delete+create never transiently shows neither file.
     *
     * Batches are serialized per instance; concurrent batches from OTHER
     * peers that create the same new directory converge to one visible
     * winner, with the loser surfaced via namingConflicts().
     */
    async writeBatch(
        entries: WriteBatchEntry[],
        options: WriteBatchOptions = {}
    ): Promise<WriteBatchResult> {
        this.assertWriteReady("writeBatch");
        // Bind admission to the calling open generation before this batch is
        // queued. A callback left behind an older chain must not capture a
        // fresh epoch after close/reopen and publish a stale namespace plan.
        const namespaceEpoch = this.captureOrdinaryNamespaceEpoch("writeBatch");
        // Serialized per instance: two in-flight batches would otherwise
        // each mint a fresh directory node for the same new path segment
        // (the overlay is per call), manufacturing duplicate-name conflicts
        // from a single process.
        return this.runForegroundMutation("writeBatch", (context) => {
            const run = this.writeBatchChain.then(() =>
                this.writeBatchInner(entries, options, namespaceEpoch, context)
            );
            // Queue admission is the established batch ownership boundary:
            // close joins even a batch waiting behind an older local batch.
            this.enterForegroundMutationCriticalTail(context);
            this.writeBatchChain = run.then(
                () => undefined,
                () => undefined
            );
            return run;
        });
    }

    private async writeBatchInner(
        entries: WriteBatchEntry[],
        options: WriteBatchOptions = {},
        namespaceEpoch: number,
        context: ForegroundMutationContext
    ): Promise<WriteBatchResult> {
        this.throwIfForegroundMutationInactive(context);
        const changesetId = options.changesetId ?? createId("changeset");
        if (changesetId.length === 0 || changesetId.length > 256) {
            throw new SharedFsError(
                "EINVAL",
                "changesetId must be 1-256 characters"
            );
        }
        if (entries.length === 0) {
            if (options.manifest) {
                this.enterForegroundMutationCriticalTail(context);
                const manifest = await this.publishChangesetManifest(
                    changesetId,
                    [],
                    []
                );
                return { changesetId, manifest, results: [] };
            }
            return { changesetId, results: [] };
        }
        if (entries.length > 10_000) {
            throw new SharedFsError(
                "EINVAL",
                "writeBatch is limited to 10000 entries"
            );
        }
        const normalizedEntries = entries.map((entry) => ({
            ...entry,
            path: normalizeFsPath(entry.path),
        }));
        const seenPaths = new Set<string>();
        for (const entry of normalizedEntries) {
            if (entry.path === "/") {
                throw new SharedFsError("EISDIR", "Cannot write to root");
            }
            if (!("delete" in entry)) {
                this.assertWritableName(basename(entry.path), "file");
            }
            if (seenPaths.has(entry.path)) {
                throw new SharedFsError(
                    "EINVAL",
                    `Duplicate path in batch: ${entry.path}`
                );
            }
            seenPaths.add(entry.path);
        }
        // No entry's path may lie under another entry's path: the shorter
        // path claims a file (or delete) slot while the longer one needs it
        // as a directory — sequential writes would throw ENOTDIR, and a
        // batch that applied both would mint two nodes for one (parent,
        // name) slot, silently shadowing one of its own writes.
        for (const entry of normalizedEntries) {
            for (
                let ancestor = dirname(entry.path);
                ancestor !== "/";
                ancestor = dirname(ancestor)
            ) {
                if (seenPaths.has(ancestor)) {
                    throw new SharedFsError(
                        "ENOTDIR",
                        `Conflicting paths in batch: ${entry.path} lies under ${ancestor}, which the batch also writes`
                    );
                }
            }
        }
        const metadata = this.signedMetadata();
        // Directories created by this batch, keyed by normalized path.
        const createdDirs = new Map<
            string,
            { nodeId: string; event: NamingEvent }
        >();
        const resolveParentWithOverlay = async (
            path: string
        ): Promise<string> => {
            const parentPath = dirname(path);
            if (parentPath === "/") {
                return ROOT_NODE_ID;
            }
            const segments = pathSegments(parentPath);
            let parentId: string = ROOT_NODE_ID;
            let currentPath = "/";
            for (const name of segments) {
                currentPath = joinFsPath(currentPath, name);
                const made = createdDirs.get(currentPath);
                if (made) {
                    parentId = made.nodeId;
                    continue;
                }
                // Auto-created ancestors are directories: sealed and
                // reserved names must bounce here too.
                this.assertWritableName(name, "directory");
                const slot = await this.slotResolution(parentId, name);
                if (slot) {
                    if (nodeKindOf(slot.nodeId) === "file") {
                        throw new SharedFsError(
                            "ENOTDIR",
                            `Parent path is a file: ${currentPath}`
                        );
                    }
                    parentId = slot.nodeId;
                    continue;
                }
                const nodeId = createId("dir");
                const event = new NamingEvent({
                    id: createId("naming"),
                    nodeId,
                    parentId,
                    name,
                    causalDepth: 1n,
                    parentNamingIds: [],
                    createdAt: metadata.timestamp,
                    authorKey: metadata.authorKey,
                    machineLabel: metadata.machineLabel,
                    changesetId,
                });
                createdDirs.set(currentPath, { nodeId, event });
                parentId = nodeId;
            }
            return parentId;
        };

        const results: (SharedFsVersionInfo | undefined)[] = new Array(
            normalizedEntries.length
        );
        // Adoption closure (manifest batches only): no-op entries adopt the
        // young documents that already satisfy them — the matching head
        // version, the node's winning naming event, and young ancestor
        // directory winners — so a same-changesetId retry after a crash
        // certifies exactly the real turn's documents instead of a
        // zero-member manifest that completes remote barriers early.
        const adoptVersionIds = new Set<string>();
        const adoptNamingIds = new Set<string>();
        const adoptionNow = BigInt(Math.floor(this.clock()));
        const youngEnough = (createdAt: bigint) =>
            adoptionNow - createdAt <= BigInt(CHANGESET_ADOPTION_HORIZON_MS);
        const adoptAncestorWinners = async (path: string) => {
            if (!options.manifest) return;
            const parentPath = dirname(path);
            if (parentPath === "/") return;
            let parentId: string = ROOT_NODE_ID;
            let currentPath = "/";
            for (const name of pathSegments(parentPath)) {
                currentPath = joinFsPath(currentPath, name);
                if (createdDirs.has(currentPath)) return; // fresh members
                const slot = await this.slotResolution(parentId, name);
                if (!slot || nodeKindOf(slot.nodeId) === "file") return;
                if (youngEnough(slot.state.winner.createdAt)) {
                    adoptNamingIds.add(slot.state.winner.id);
                }
                parentId = slot.nodeId;
            }
        };
        const versions: FileVersion[] = [];
        const createNamingEvents: NamingEvent[] = [];
        const deleteNamingEvents: NamingEvent[] = [];
        const allChunks = new Map<string, FileChunk>();

        for (let i = 0; i < normalizedEntries.length; i++) {
            const entry = normalizedEntries[i];
            const resolved = await this.resolvePath(entry.path);
            if ("delete" in entry) {
                if (
                    resolved?.kind === "directory" ||
                    resolved?.kind === "root"
                ) {
                    // rm() handles directories (with an empty check); a
                    // silent skip here would be indistinguishable from an
                    // applied delete.
                    throw new SharedFsError(
                        "EISDIR",
                        `Batch deletes are file-only: ${entry.path} is a directory`
                    );
                }
                if (!resolved) {
                    results[i] = undefined; // delete of nothing is a no-op
                    if (options.manifest) {
                        // A young winning tombstone for a node formerly at
                        // this path satisfies the delete: adopt it so a
                        // retry certifies the real removal.
                        const tombstone = await this.youngTombstoneAt(
                            entry.path,
                            youngEnough
                        );
                        if (tombstone) {
                            adoptNamingIds.add(tombstone);
                            await adoptAncestorWinners(entry.path);
                        }
                    }
                    continue;
                }
                if (resolved.state.heads.length > MAX_CAUSAL_PARENTS) {
                    // Same indexer bound appendNamingEvent enforces; throw
                    // before any document is put.
                    throw new SharedFsError(
                        "EINVAL",
                        "too many concurrent naming heads to supersede in one event"
                    );
                }
                this.assertStoredName(resolved.winner.name);
                const contentHeads = await this.headsForNode(resolved.nodeId);
                deleteNamingEvents.push(
                    new NamingEvent({
                        id: createId("naming"),
                        nodeId: resolved.nodeId,
                        parentId: resolved.winner.parentId,
                        name: resolved.winner.name,
                        deleted: true,
                        causalDepth: maxDepth(resolved.state.heads),
                        parentNamingIds: resolved.state.heads.map(
                            (head) => head.id
                        ),
                        observedContentHeads: contentHeads.map(
                            (head) => head.id
                        ),
                        createdAt: metadata.timestamp,
                        authorKey: metadata.authorKey,
                        machineLabel: metadata.machineLabel,
                        changesetId,
                    })
                );
                results[i] = undefined;
                if (options.manifest) {
                    await adoptAncestorWinners(entry.path);
                }
                continue;
            }
            if (resolved?.kind === "directory" || resolved?.kind === "root") {
                throw new SharedFsError(
                    "EISDIR",
                    `Path is a directory: ${entry.path}`
                );
            }
            const bytes = await toBytes(entry.content);
            const contentHash = sha256Base64Sync(bytes);
            const existingNodeId = resolved?.nodeId;
            const currentHeads = existingNodeId
                ? await this.headsForNode(existingNodeId)
                : [];
            if (currentHeads[0]?.mode === SHARED_FS_MODE.symlink) {
                // Batches write regular files only; see writeFile.
                throw new SharedFsError(
                    "EINVAL",
                    `Path is a symlink: ${entry.path}`
                );
            }
            // Unchanged: every head already holds these bytes (a batch
            // inherits the merged metadata, so that is unchanged too).
            const unchanged =
                entry.chunkSize === undefined &&
                currentHeads.length > 0 &&
                currentHeads.every((head) => head.contentHash === contentHash);
            if (
                unchanged &&
                (await this.unchangedSaveIsNoOp(existingNodeId!, currentHeads))
            ) {
                results[i] = undefined; // unchanged content: no-op
                if (options.manifest && resolved) {
                    for (const head of currentHeads) {
                        if (youngEnough(head.createdAt)) {
                            adoptVersionIds.add(head.id);
                        }
                    }
                    if (youngEnough(resolved.winner.createdAt)) {
                        adoptNamingIds.add(resolved.winner.id);
                    }
                    await adoptAncestorWinners(entry.path);
                }
                continue;
            }
            // A recorded unchanged save reuses the visible head's chunk list
            // while every chunk is local, as writeFile does.
            let chunkIds: string[] | undefined;
            if (unchanged && options.dedup !== "off") {
                const head = await this.getDocument<SharedFsEntry>(
                    currentHeads[0].id
                );
                if (
                    head instanceof FileVersion &&
                    (await this.indexRowsById(head.chunkIds, { id: true }))
                        .size === new Set(head.chunkIds).size
                ) {
                    chunkIds = head.chunkIds;
                }
            }
            if (!chunkIds) {
                const orderedChunks = chunkBytes(bytes, entry.chunkSize).map(
                    (chunk) => new FileChunk({ bytes: chunk })
                );
                const uniqueChunkIds = new Set(
                    orderedChunks.map((chunk) => chunk.id)
                );
                if (uniqueChunkIds.size > MAX_FILE_VERSION_UNIQUE_CHUNKS) {
                    // The indexer bound is per version row's chunkRefs (see
                    // writeFile); the batch as a whole probes and puts
                    // chunks one document at a time, so its total is
                    // unbounded.
                    throw new SharedFsError(
                        "EINVAL",
                        `File has ${uniqueChunkIds.size} unique chunks; raise chunkSize (default ${DEFAULT_FILE_CHUNK_SIZE} bytes supports ~4 GiB per version): ${entry.path}`
                    );
                }
                for (const chunk of orderedChunks) {
                    allChunks.set(chunk.id, chunk);
                }
                chunkIds = orderedChunks.map((chunk) => chunk.id);
            }
            const nodeId = existingNodeId ?? createId("file");
            // Recorded as a copy of the heads (see writeFile); a head without
            // a canonical id, merged heads whose mode the visible one lacks,
            // or MAX_CAUSAL_PARENTS heads (no room for a copy's extra
            // parent) leave an ordinary version.
            const parents = supersededHeads(currentHeads);
            const mergedMeta = await this.headMeta(parents);
            const copyId =
                unchanged &&
                parents.length < MAX_CAUSAL_PARENTS &&
                mergedMeta?.mode === parents[0].mode
                    ? recordedCopyId(parents[0])
                    : undefined;
            const parentVersionIds = copyId
                ? copyParentIds(
                      parents.map((head) => head.id),
                      parents[0],
                      await this.copiedVersions(existingNodeId!, parents)
                  )
                : parents.map((head) => head.id);
            const version = new FileVersion({
                id: copyId ?? createId("version"),
                nodeId,
                parentVersionIds,
                causalDepth: copyId
                    ? parents[0].causalDepth
                    : maxDepth(parents),
                contentHash,
                size: BigInt(bytes.byteLength),
                ...inheritMeta(
                    parents,
                    contentHash,
                    metadata.timestamp,
                    {},
                    mergedMeta
                ),
                chunkIds,
                createdAt: metadata.timestamp,
                authorKey: metadata.authorKey,
                machineLabel: metadata.machineLabel,
                changesetId,
            });
            versions.push(version);
            if (existingNodeId && options.manifest && resolved) {
                // Applied EDIT: a reader needs the node's naming winner and
                // its ancestors to SEE the new version — adopt the young
                // ones so a reordered replica cannot certify an invisible
                // file (adoption closure rule c).
                if (youngEnough(resolved.winner.createdAt)) {
                    adoptNamingIds.add(resolved.winner.id);
                }
                await adoptAncestorWinners(entry.path);
            }
            if (!existingNodeId) {
                await adoptAncestorWinners(entry.path);
                const parentId = await resolveParentWithOverlay(entry.path);
                createNamingEvents.push(
                    new NamingEvent({
                        id: createId("naming"),
                        nodeId,
                        parentId,
                        name: basename(entry.path),
                        causalDepth: 1n,
                        parentNamingIds: [],
                        createdAt: metadata.timestamp,
                        authorKey: metadata.authorKey,
                        machineLabel: metadata.machineLabel,
                        changesetId,
                    })
                );
            }
            // A batch version supersedes the heads captured above (past a
            // head flood, the best-ranked); there is no explicit-base
            // override that could leave it below an old head.
            results[i] = this.versionInfo(version, entry.path, [version]);
        }

        const namingEvents = [
            ...[...createdDirs.values()].map((made) => made.event),
            ...createNamingEvents,
            ...deleteNamingEvents,
        ];
        // Manifest membership + caps settle BEFORE anything is put: an
        // over-cap batch fails with nothing committed.
        let manifestMembers:
            | { versionIds: string[]; namingIds: string[] }
            | undefined;
        if (options.manifest) {
            const freshVersionIds = versions.map((version) => version.id);
            const freshNamingIds = namingEvents.map((event) => event.id);
            const freshVersionSet = new Set(freshVersionIds);
            const freshNamingSet = new Set(freshNamingIds);
            manifestMembers = {
                versionIds: [
                    ...freshVersionIds,
                    ...[...adoptVersionIds].filter(
                        (id) => !freshVersionSet.has(id)
                    ),
                ],
                namingIds: [
                    ...freshNamingIds,
                    ...[...adoptNamingIds].filter(
                        (id) => !freshNamingSet.has(id)
                    ),
                ],
            };
            const memberCount =
                manifestMembers.versionIds.length +
                manifestMembers.namingIds.length;
            if (memberCount > CHANGESET_MANIFEST_MAX_MEMBERS) {
                throw new SharedFsError(
                    "EINVAL",
                    `manifest member cap (${CHANGESET_MANIFEST_MAX_MEMBERS}) exceeded (${memberCount}); split the turn into smaller batches`
                );
            }
        }
        // Content first, then versions, then naming (directories, creates,
        // deletes last), then the manifest LAST: a crashed or replicated
        // prefix never shows a partially present NEW file, never loses
        // data — and never certifies: local manifest durability implies
        // every member was durably committed first. Edits to existing
        // files become visible at the versions phase (see the docstring).
        if (allChunks.size > 0) {
            this.enterForegroundMutationCriticalTail(context);
        } else {
            this.throwIfForegroundMutationInactive(context);
        }
        await this.touchChunks([...allChunks.values()], options.dedup);
        if (versions.length > 0) {
            this.enterForegroundMutationCriticalTail(context);
            await this.entries.putMany(versions, { unique: true });
        }
        if (options.dedup !== "off" && allChunks.size > 0) {
            await this.reverifyChunks([...allChunks.values()]);
        }
        if (namingEvents.length > 0) {
            await this.withOrdinaryNamingAppend(
                "writeBatch naming append",
                async () => {
                    this.enterForegroundMutationCriticalTail(context);
                    await this.entries.putMany(namingEvents, { unique: true });
                    for (const event of namingEvents) {
                        this.cacheLocalWrite(event);
                    }
                },
                namespaceEpoch
            );
        }
        let manifestResult: WriteBatchResult["manifest"];
        if (manifestMembers) {
            this.enterForegroundMutationCriticalTail(context);
            manifestResult = await this.publishChangesetManifest(
                changesetId,
                manifestMembers.versionIds,
                manifestMembers.namingIds
            );
        }
        for (const version of versions) {
            this.cacheLocalWrite(version);
        }
        return { changesetId, manifest: manifestResult, results };
    }

    /** A young winning delete tombstone for whatever node last held a path
     *  (adoption closure for no-op deletes). */
    private async youngTombstoneAt(
        path: string,
        youngEnough: (createdAt: bigint) => boolean
    ): Promise<string | undefined> {
        const parentPath = dirname(path);
        const name = basename(path);
        const parent = await this.resolvePath(parentPath);
        if (!parent || parent.kind === "file") return undefined;
        const parentId = parent.kind === "root" ? ROOT_NODE_ID : parent.nodeId;
        const slotRows = await this.slotRows(parentId, name);
        const nodeIds = [...new Set(slotRows.map((row) => row.nodeId))];
        if (nodeIds.length === 0) return undefined;
        const states = await this.namingStatesForNodes(nodeIds);
        for (const nodeId of nodeIds) {
            const state = states.get(nodeId);
            if (
                state?.winner.deleted &&
                state.winner.parentId === parentId &&
                state.winner.name === name &&
                youngEnough(state.winner.createdAt)
            ) {
                return state.winner.id;
            }
        }
        return undefined;
    }

    /** Build, sign, and commit a changeset manifest AFTER its members. */
    private async publishChangesetManifest(
        changesetId: string,
        versionIds: string[],
        namingIds: string[]
    ): Promise<{ manifestId: string; memberCount: number }> {
        const decodeSuffix = (id: string, prefix: string): Uint8Array => {
            const raw = fromBase64URL(id.slice(prefix.length));
            if (raw.byteLength !== 32) {
                throw new SharedFsError(
                    "EINVAL",
                    `member id is not a 32-byte identity: ${id}`
                );
            }
            return raw;
        };
        const versionMembers = versionIds.map((id) =>
            decodeSuffix(id, "version:")
        );
        const namingMembers = namingIds.map((id) =>
            decodeSuffix(id, "naming:")
        );
        const membershipDigest = sha256Sync(
            concat([
                Uint8Array.of(1),
                ...versionMembers,
                Uint8Array.of(2),
                ...namingMembers,
            ])
        );
        const payload = new ChangesetManifestPayload({
            storeId: this.id,
            changesetId,
            createdAtWallMs: BigInt(Math.floor(this.clock())),
            versionMembers,
            namingMembers,
            membershipDigest,
        });
        const payloadBytes = serialize(payload);
        if (payloadBytes.byteLength > CHANGESET_MANIFEST_PAYLOAD_CAP_BYTES) {
            throw new SharedFsError(
                "EINVAL",
                `manifest payload exceeds ${CHANGESET_MANIFEST_PAYLOAD_CAP_BYTES} bytes; split the turn`
            );
        }
        const signature = await this.node.identity.sign(payloadBytes);
        const manifest = new ChangesetManifest({
            id: `changeset-manifest:${sha256Base64Sync(payloadBytes)}`,
            changesetId,
            authorKey: encodePublicSignKey(signature.publicKey),
            createdAtWallMs: payload.createdAtWallMs,
            payloadBytes,
            signatureBytes: serialize(signature),
        });
        await this.putPreferLinked(manifest);
        return {
            manifestId: manifest.id,
            memberCount: versionMembers.length + namingMembers.length,
        };
    }

    /**
     * The versions (and naming event ids) currently stored under one
     * changesetId, with best-effort current paths. The record is a view
     * over retained history, not a durable commit object: GC retires
     * superseded versions without regard to changesetId, so it shrinks as
     * the batch's files are overwritten and retention windows pass. The id
     * is advisory attribution among trusted writers — any peer may stamp
     * it — so filter the returned versions by authorKey when only one
     * writer's rows are wanted. The first call builds the (kind,
     * changesetId) index lazily; subsequent calls are indexed lookups.
     */
    async versionsByChangeset(
        changesetId: string,
        options: { allowPartial?: boolean } = {}
    ): Promise<{
        versions: SharedFsVersionInfo[];
        namingEventIds: string[];
    }> {
        this.assertNotBootstrapPartial(
            "versionsByChangeset",
            options.allowPartial
        );
        const versionRows = (
            await this.queryRows([
                new StringMatch({ key: "kind", value: "file-version" }),
                new StringMatch({ key: "changesetId", value: changesetId }),
            ])
        ).map(versionRowOf);
        const namingRows = await this.queryRows([
            new StringMatch({ key: "kind", value: "naming" }),
            new StringMatch({ key: "changesetId", value: changesetId }),
        ]);
        const heads = await this.headsForNodes(
            versionRows.map((row) => row.nodeId)
        );
        const stateCache = new Map<string, NodeNamingState>();
        const versions: SharedFsVersionInfo[] = [];
        for (const row of versionRows) {
            const path = await this.pathForNode(row.nodeId, stateCache);
            versions.push(
                this.versionInfo(row, path, heads.get(row.nodeId) ?? [])
            );
        }
        return {
            versions,
            namingEventIds: namingRows.map((row) => row.id as string),
        };
    }

    /**
     * Content addressing makes integrity a pure function of the id: served
     * bytes must hash to the id the version asked for.
     */
    private verifyChunk(chunk: unknown, id: string): FileChunk | undefined {
        if (!(chunk instanceof FileChunk)) {
            return undefined;
        }
        const hash = sha256Base64Sync(chunk.bytes);
        if (hash !== chunk.hash || `chunk:${hash}` !== id) {
            return undefined;
        }
        return chunk;
    }

    private async fetchChunk(
        id: string,
        normalizedPath: string
    ): Promise<FileChunk> {
        const local = await this.getDocument<FileChunk>(id);
        let verified = this.verifyChunk(local, id);
        // Missing locally — or locally corrupt: verification is trustless
        // (any responder either supplies bytes that hash to the id or is
        // rejected), so a remote copy can heal either case. The configured
        // timeout is a BUDGET: a remote answer can come back empty fast
        // while the serving peer is saturated (a cold start's background
        // log ingest, most visibly), so empty answers are retried with
        // backoff until the budget is spent — re-checking locally between
        // attempts, since the ongoing sync may deliver the chunk itself.
        if (!verified && this.remoteChunkFetch) {
            const budgetMs = this.remoteChunkFetch.timeoutMs;
            const deadline = this.clock() + budgetMs;
            let attempt = 0;
            while (!verified) {
                try {
                    const remote = await this.entries.index.get(id, {
                        local: false,
                        // Remaining budget, so retries can never overrun
                        // the configured timeout.
                        remote: {
                            timeout: Math.max(
                                1,
                                Math.floor(deadline - this.clock())
                            ),
                        } as any,
                    });
                    verified = this.verifyChunk(remote ?? undefined, id);
                } catch {
                    verified = undefined;
                }
                if (verified || this.clock() >= deadline) {
                    break;
                }
                await new Promise((resolve) =>
                    setTimeout(resolve, Math.min(250 * 2 ** attempt++, 2_000))
                );
                verified = this.verifyChunk(
                    await this.getDocument<FileChunk>(id),
                    id
                );
            }
        }
        if (!verified) {
            throw new SharedFsError(
                "EIO",
                local
                    ? `Chunk hash mismatch ${id}`
                    : `Missing chunk ${id} for ${normalizedPath}`
            );
        }
        return verified;
    }

    private async readFileVersion(
        version: FileVersion,
        normalizedPath: string
    ) {
        // A file can reference the same content-addressed chunk many times
        // (repeated blocks); fetch each distinct chunk once.
        const chunkIds = version.chunkIds;
        const uniqueIds = [...new Set(chunkIds)];
        const fetched = await mapWithConcurrency(
            uniqueIds,
            CHUNK_IO_CONCURRENCY,
            async (id) => (await this.fetchChunk(id, normalizedPath)).bytes
        );
        const byId = new Map(
            uniqueIds.map((id, index) => [id, fetched[index]])
        );
        const chunks = chunkIds.map((id) => byId.get(id)!);
        // A short chunk list can repeat a large chunk: check the size, then
        // hash chunk by chunk, and allocate the whole only for a match.
        let total = 0;
        for (const chunk of chunks) total += chunk.byteLength;
        if (BigInt(total) !== version.size) {
            throw new SharedFsError(
                "EIO",
                `File size mismatch for ${normalizedPath}`
            );
        }
        const hash = createSHA256();
        for (const chunk of chunks) hash.update(chunk);
        if (toBase64(hash.digest()) !== version.contentHash) {
            throw new SharedFsError(
                "EIO",
                `File hash mismatch for ${normalizedPath}`
            );
        }
        return chunks.length === 0 ? new Uint8Array(0) : concat(chunks);
    }

    async readFile(path: string) {
        return (await this.readFileWithVersion(path))?.bytes;
    }

    /**
     * `readFile()` that also identifies the version whose verified bytes it
     * returned. The default `"available"` mode returns the same bytes as
     * `readFile()` and reports an ancestor fallback via `substituted`;
     * `"exact"` never substitutes (see `SharedFsReadMode`).
     */
    async readFileWithVersion(
        path: string,
        options: { mode?: SharedFsReadMode } = {}
    ): Promise<SharedFsReadResult | undefined> {
        const mode = options.mode ?? "available";
        if (mode !== "available" && mode !== "exact") {
            throw new SharedFsError(
                "EINVAL",
                `invalid read mode ${String(mode)}; expected "available" or "exact"`
            );
        }
        const normalized = normalizeFsPath(path);
        const resolved = await this.resolvePath(normalized);
        if (!resolved || resolved.kind !== "file") {
            return undefined;
        }
        const heads = await this.headsForNode(resolved.nodeId);
        const visible = heads[0];
        if (!visible) {
            return undefined;
        }
        const headVersionIds = heads.map((head) => head.id);
        const readResult = (
            version: FileVersion,
            bytes: Uint8Array
        ): SharedFsReadResult => ({
            bytes,
            versionId: version.id,
            nodeId: version.nodeId,
            contentHash: version.contentHash,
            size: version.size,
            visibleVersionId: visible.id,
            headVersionIds,
            substituted: version.id !== visible.id,
        });
        if (mode === "exact") {
            this.pinVersions(headVersionIds);
            try {
                const doc = await this.getDocument<SharedFsEntry>(visible.id);
                if (!(doc instanceof FileVersion)) {
                    throw new SharedFsError(
                        "EIO",
                        `Missing version document ${visible.id} for ${normalized}`
                    );
                }
                return readResult(
                    doc,
                    await this.readFileVersion(doc, normalized)
                );
            } catch (error) {
                // Only verification failures become a typed unavailability;
                // close/timeout errors keep their own codes.
                if (error instanceof SharedFsError && error.code === "EIO") {
                    throw new SharedFsVersionUnavailableError(
                        normalized,
                        visible.id,
                        error
                    );
                }
                throw error;
            }
        }
        // A version can replicate before its chunks. Prefer the visible head
        // but fall back to the newest complete ancestor version instead of
        // failing the read outright. Only the candidates actually read are
        // resolved; head selection itself ran on index rows.
        let firstError: unknown;
        const seen = new Set<string>([visible.id]);
        this.pinVersions(headVersionIds);
        // Walk candidate ids ancestor-ward; a missing version DOCUMENT does
        // not dead-end the walk because the row graph still supplies its
        // parents.
        const rowsByIds = new Map(
            (await this.headsForNode(resolved.nodeId)).map((row) => [
                row.id,
                row,
            ])
        );
        const allRows = this.versionRowCache.get(resolved.nodeId);
        const rowParents = (id: string): string[] =>
            allRows?.get(id)?.parentVersionIds ??
            rowsByIds.get(id)?.parentVersionIds ??
            [];
        const candidates: FileVersion[] = [];
        const idQueue: string[] = [visible.id];
        while (idQueue.length > 0 && candidates.length === 0) {
            const id = idQueue.shift()!;
            const doc = await this.getDocument<SharedFsEntry>(id);
            if (doc instanceof FileVersion) {
                candidates.push(doc);
                break;
            }
            firstError =
                firstError ??
                new SharedFsError(
                    "EIO",
                    `Missing version document ${id} for ${normalized}`
                );
            for (const parentId of rowParents(id)) {
                if (!seen.has(parentId)) {
                    seen.add(parentId);
                    idQueue.push(parentId);
                }
            }
        }
        for (let i = 0; i < candidates.length; i++) {
            const candidate = candidates[i];
            try {
                return readResult(
                    candidate,
                    await this.readFileVersion(candidate, normalized)
                );
            } catch (error) {
                firstError = firstError ?? error;
                for (const parentId of candidate.parentVersionIds) {
                    if (seen.has(parentId)) {
                        continue;
                    }
                    seen.add(parentId);
                    const parent =
                        await this.getDocument<SharedFsEntry>(parentId);
                    if (parent instanceof FileVersion) {
                        candidates.push(parent);
                    }
                }
            }
        }
        throw firstError;
    }

    /**
     * Exact-version read for the native-mount capability. `readFileVersion`
     * verifies every content-addressed chunk and the assembled whole-file
     * hash before this method exposes either the bytes or their metadata.
     * The returned contiguous buffer is the same allocation that was
     * verified; callers own it and may mutate it.
     */
    async readVersionForMount(
        path: string,
        versionId: string
    ): Promise<SharedFsMountReadSnapshot | undefined> {
        const normalized = normalizeFsPath(path);
        const resolved = await this.resolvePath(normalized);
        return resolved?.kind === "file"
            ? this.readNodeVersion(resolved.nodeId, versionId, normalized)
            : undefined;
    }

    /**
     * readVersionForMount of version `versionId` of file node `nodeId`,
     * wherever or whether the node is named: a mount's conflict tree reads
     * hidden versions through it.
     */
    readNodeVersionForMount(nodeId: string, versionId: string) {
        return this.readNodeVersion(nodeId, versionId, nodeId);
    }

    private async readNodeVersion(
        nodeId: string,
        versionId: string,
        label: string
    ): Promise<SharedFsMountReadSnapshot | undefined> {
        const version = await this.getDocument<SharedFsEntry>(versionId);
        if (!(version instanceof FileVersion) || version.nodeId !== nodeId) {
            return undefined;
        }
        this.pinVersions([version.id]);
        const bytes = await this.readFileVersion(version, label);
        return {
            bytes,
            versionId: version.id,
            nodeId: version.nodeId,
            contentHash: version.contentHash,
            size: version.size,
        };
    }

    async readVersion(path: string, versionId: string) {
        return (await this.readVersionForMount(path, versionId))?.bytes;
    }

    async list(path = "/"): Promise<SharedFsEntryInfo[]> {
        const normalized = normalizeFsPath(path);
        const resolved = await this.resolvePath(normalized);
        if (!resolved) {
            throw new SharedFsError(
                "ENOENT",
                `Path does not exist: ${normalized}`
            );
        }
        if (resolved.kind === "file") {
            throw new SharedFsError("ENOTDIR", `Path is a file: ${normalized}`);
        }
        return this.listNodeForMount(
            resolved.kind === "root" ? ROOT_NODE_ID : resolved.nodeId,
            normalized
        );
    }

    /**
     * list() of directory node `nodeId`, wherever or whether it is named,
     * with `path` as its path: a mount's conflict tree lists hidden
     * directories through it.
     */
    async listNodeForMount(
        nodeId: string,
        path: string
    ): Promise<SharedFsEntryInfo[]> {
        const infos: SharedFsEntryInfo[] = [];
        for (const child of await this.listByParentId(nodeId)) {
            const info = this.entryInfoFor(
                child.state.winner,
                joinFsPath(path, child.name),
                {
                    heads: child.heads,
                    meta: await this.headMeta(child.heads ?? []),
                    namingConflict: child.state.conflicted || child.contested,
                }
            );
            if (info) {
                infos.push(info);
            }
        }
        return infos.sort((a, b) => a.name.localeCompare(b.name));
    }

    /**
     * stat() of the name `name` in directory node `parentNodeId`, wherever
     * or whether that directory is named, with `path` as its path: a mount's
     * conflict tree looks up hidden directories' children through it.
     */
    async childForMount(
        parentNodeId: string,
        name: string,
        path: string
    ): Promise<SharedFsEntryInfo | undefined> {
        const slot = await this.slotResolution(parentNodeId, name);
        if (!slot) {
            return undefined;
        }
        const heads =
            nodeKindOf(slot.nodeId) === "file"
                ? await this.headsForNode(slot.nodeId)
                : undefined;
        return this.entryInfoFor(slot.state.winner, path, {
            heads,
            meta: heads && (await this.headMeta(heads)),
            namingConflict: slot.state.conflicted || slot.shadowed.length > 0,
        });
    }

    /**
     * Node `nodeId` wherever or whether it is named (see SharedFsMountNode);
     * undefined for an unknown node or a file with no content yet. A
     * mount's conflict tree shows hidden nodes, and checks one entry, by it.
     */
    async nodeForMount(nodeId: string): Promise<SharedFsMountNode | undefined> {
        const state = await this.namingStateForNode(nodeId);
        if (!state) {
            return undefined;
        }
        const { winner } = state;
        const names = [winner.name];
        // The best-effort path (as pathForNode walks it) and, on the same
        // walk, the first break between the node and "/".
        let unreachable: "top" | "below" | undefined;
        const visited = new Set([nodeId]);
        let least = nodeId;
        let parentId = winner.parentId;
        while (parentId !== ROOT_NODE_ID) {
            const own = visited.size === 1;
            if (visited.has(parentId)) {
                // A move cycle: its least id stands for it.
                unreachable ??=
                    parentId === nodeId && least === nodeId ? "top" : "below";
                break;
            }
            const parent = await this.namingStateForNode(parentId);
            if (!parent || parent.winner.deleted) {
                unreachable ??= own ? "top" : "below";
            }
            if (!parent) {
                break;
            }
            names.unshift(parent.winner.name);
            visited.add(parentId);
            least = parentId < least ? parentId : least;
            parentId = parent.winner.parentId;
        }
        const path = "/" + names.join("/");
        const heads =
            nodeKindOf(nodeId) === "file"
                ? await this.headsForNode(nodeId)
                : undefined;
        const info = this.entryInfoFor(winner, path, {
            heads,
            meta: heads && (await this.headMeta(heads)),
            namingConflict: state.conflicted,
        });
        if (!info) {
            return undefined;
        }
        const rows = heads && (await this.versionRowsFor(nodeId));
        const observed =
            heads && winner.deleted
                ? new Set(
                      (await this.getDocument<NamingEvent>(winner.id))
                          ?.observedContentHeads
                  )
                : undefined;
        return {
            ...info,
            namedAt: winner.createdAt,
            deleted: winner.deleted,
            multiHead: state.conflicted,
            shadowed:
                !winner.deleted &&
                !!(
                    await this.slotResolution(winner.parentId, winner.name)
                )?.shadowed.includes(nodeId),
            unreachable: winner.deleted ? undefined : unreachable,
            contents: contentConflictHeads(heads ?? []).map((version) => {
                const same = heads!.filter(
                    (head) => head.contentHash === version.contentHash
                );
                const writer = same
                    .map((head) => bytesOrigin(head, rows!))
                    .reduce(olderVersion);
                return {
                    version: this.versionInfo(version, path, heads!),
                    writer: {
                        authorKey: writer.authorKey ?? "",
                        machineLabel: writer.machineLabel ?? "",
                        createdAt: writer.createdAt,
                    },
                    unobserved:
                        !!observed &&
                        same.some((head) => !observed.has(head.id)),
                };
            }),
        };
    }

    /**
     * The slot winners a directory currently serves, with content heads for
     * file winners. This is the single winner pipeline behind list() and the
     * watch layer's view diffs — both must always agree with it.
     */
    private async listByParentId(parentId: string): Promise<SlotChildRecord[]> {
        // Every event that ever asserted a placement under this directory is
        // a candidate; slot resolution filters to current live winners.
        const slotRows = await this.sweepRows(parentId);
        const nodesByName = new Map<string, Set<string>>();
        for (const row of slotRows) {
            const set = nodesByName.get(row.name) ?? new Set<string>();
            set.add(row.nodeId);
            nodesByName.set(row.name, set);
        }
        const allNodeIds = [...new Set(slotRows.map((row) => row.nodeId))];
        const states = await this.namingStatesForNodes(allNodeIds);
        const winners: SlotChildRecord[] = [];
        for (const [name, nodeIds] of nodesByName) {
            const scoped = new Map<string, NodeNamingState>();
            for (const nodeId of nodeIds) {
                const state = states.get(nodeId);
                if (state) {
                    scoped.set(nodeId, state);
                }
            }
            const slot = this.pickSlotWinner(parentId, name, scoped);
            if (slot) {
                winners.push({
                    name,
                    nodeId: slot.nodeId,
                    kind: nodeKindOf(slot.nodeId),
                    state: slot.state,
                    contested: slot.shadowed.length > 0,
                });
            }
        }
        const fileNodeIds = winners
            .filter((winner) => winner.kind === "file")
            .map((winner) => winner.nodeId);
        const heads = await this.headsForNodes(fileNodeIds);
        for (const winner of winners) {
            if (winner.kind === "file") {
                winner.heads = heads.get(winner.nodeId);
            }
        }
        return winners;
    }

    async versions(path: string): Promise<SharedFsVersionInfo[]> {
        const normalized = normalizeFsPath(path);
        const resolved = await this.resolvePath(normalized);
        if (!resolved || resolved.kind !== "file") {
            return [];
        }
        const documents = await this.versionDocumentsForNode(resolved.nodeId);
        const heads = this.contentHeads(documents);
        this.pinVersions(documents.map((document) => document.id));
        return documents
            .sort(
                (a, b) =>
                    Number(b.createdAt) - Number(a.createdAt) ||
                    compareIds(b.id, a.id)
            )
            .map((entry) => this.versionInfo(entry, normalized, heads));
    }

    async conflicts(
        path?: string,
        options: { allowPartial?: boolean } = {}
    ): Promise<SharedFsConflict[]> {
        if (path) {
            // The single-file branch reads only overlay-aware points
            // (resolvePath, headsForNode) — same world as the tree view,
            // so it stays available during a bootstrap overlay.
            const target = await this.resolvePath(path);
            if (target?.kind === "file") {
                const heads = await this.headsForNode(target.nodeId);
                const distinct = contentConflictHeads(heads);
                if (distinct.length <= 1) {
                    return [];
                }
                return [
                    {
                        path: target.path,
                        nodeId: target.nodeId,
                        versions: distinct.map((head) =>
                            this.versionInfo(head, target.path, heads)
                        ),
                    },
                ];
            }
            if (!target) {
                return [];
            }
        }
        this.assertNotBootstrapPartial("conflicts", options.allowPartial);
        // Whole-tree scan over version metadata (no chunk bytes).
        const documents = await this.queryDocuments<SharedFsEntry>([
            new StringMatch({ key: "kind", value: "file-version" }),
        ]);
        const byNode = new Map<string, FileVersion[]>();
        for (const document of documents) {
            if (!(document instanceof FileVersion)) {
                continue;
            }
            const list = byNode.get(document.nodeId) ?? [];
            list.push(document);
            byNode.set(document.nodeId, list);
        }
        const prefix = path ? normalizeFsPath(path) : undefined;
        const stateCache = new Map<string, NodeNamingState>();
        const conflicts: SharedFsConflict[] = [];
        for (const [nodeId, nodeDocuments] of byNode) {
            const heads = this.contentHeads(nodeDocuments);
            const distinct = contentConflictHeads(heads);
            if (distinct.length <= 1) {
                continue;
            }
            const state =
                stateCache.get(nodeId) ??
                (await this.namingStateForNode(nodeId));
            if (!state || state.winner.deleted) {
                continue;
            }
            stateCache.set(nodeId, state);
            const recordPath = await this.pathForNode(nodeId, stateCache);
            if (
                prefix &&
                prefix !== "/" &&
                recordPath !== prefix &&
                !recordPath.startsWith(prefix + "/")
            ) {
                continue;
            }
            conflicts.push({
                path: recordPath,
                nodeId,
                versions: distinct.map((head) =>
                    this.versionInfo(head, recordPath, heads)
                ),
            });
        }
        return conflicts.sort((a, b) => a.path.localeCompare(b.path));
    }

    async resolveConflict(path: string, versionId: string) {
        this.assertWriteReady("resolveConflict");
        return this.runForegroundMutation("resolveConflict", (context) =>
            this.resolveConflictInner(path, versionId, context)
        );
    }

    private async resolveConflictInner(
        path: string,
        versionId: string,
        context: ForegroundMutationContext
    ) {
        const normalized = normalizeFsPath(path);
        const resolved = await this.resolvePath(normalized);
        if (!resolved || resolved.kind !== "file") {
            throw new SharedFsError(
                "ENOENT",
                `Path is not a file: ${normalized}`
            );
        }
        const selected = await this.getDocument<SharedFsEntry>(versionId);
        if (
            !(selected instanceof FileVersion) ||
            selected.nodeId !== resolved.nodeId
        ) {
            throw new SharedFsError(
                "ENOENT",
                `Version ${versionId} does not exist for ${normalized}`
            );
        }
        const heads = await this.headsForNode(resolved.nodeId);
        // The selected bytes keep the metadata the heads holding them show
        // (see headMeta), whichever of those heads was selected, so a
        // concurrent chmod and touch both survive. Selecting other bytes than
        // the visible ones modifies the file now.
        const meta =
            (await this.headMeta(
                heads.filter(
                    (head) => head.contentHash === selected.contentHash
                )
            )) ?? selected;
        const resolution = this.copyVersion(
            selected,
            heads,
            {
                mode: meta.mode,
                mtime:
                    selected.contentHash === heads[0]?.contentHash
                        ? meta.mtime
                        : undefined,
            },
            true
        );
        this.enterForegroundMutationCriticalTail(context);
        await this.entries.put(resolution, { unique: true });
        this.cacheLocalWrite(resolution);
        return this.versionInfo(resolution, normalized, [resolution]);
    }

    /**
     * Set a file's exec bit (`mode`) and/or `mtime` without touching its
     * bytes: one version that reuses the visible head's chunks (no chunk
     * IO) and merges every head holding the same bytes. A head with other
     * bytes stays a content conflict. Directories give EISDIR, symlinks
     * EINVAL, and an `expectedNodeId` mismatch
     * SharedFsExpectedNodeMismatchError.
     */
    async setMetadata(
        path: string,
        patch: { mode?: 0o100644 | 0o100755; mtime?: number },
        options: { expectedNodeId?: string } = {}
    ): Promise<SharedFsVersionInfo> {
        this.assertWriteReady("setMetadata");
        return this.runForegroundMutation("setMetadata", (context) =>
            this.setMetadataInner(path, patch, options, context)
        );
    }

    private async setMetadataInner(
        path: string,
        patch: { mode?: number; mtime?: number },
        options: { expectedNodeId?: string },
        context: ForegroundMutationContext
    ): Promise<SharedFsVersionInfo> {
        assertFileMeta(patch, [SHARED_FS_MODE.file, SHARED_FS_MODE.executable]);
        const normalized = normalizeFsPath(path);
        const resolveExpected = async (
            checkpoint: SharedFsExpectedNodeMismatchCheckpoint
        ) => {
            const resolved = await this.resolvePath(normalized);
            const actual = resolved?.nodeId ?? null;
            if (
                options.expectedNodeId !== undefined &&
                actual !== options.expectedNodeId
            ) {
                throw new SharedFsExpectedNodeMismatchError(
                    normalized,
                    options.expectedNodeId,
                    actual,
                    checkpoint
                );
            }
            return resolved;
        };
        const resolved = await resolveExpected("initial");
        if (resolved && resolved.kind !== "file") {
            throw new SharedFsError(
                "EISDIR",
                `Path is a directory: ${normalized}`
            );
        }
        const heads = resolved ? await this.headsForNode(resolved.nodeId) : [];
        const visible = heads[0];
        if (!visible) {
            throw new SharedFsError(
                "ENOENT",
                `Path does not exist: ${normalized}`
            );
        }
        if (visible.mode === SHARED_FS_MODE.symlink) {
            throw new SharedFsError(
                "EINVAL",
                `Cannot set metadata on a symlink: ${normalized}`
            );
        }
        const current = (await this.headMeta(heads))!;
        const meta = {
            mode: patch.mode ?? current.mode,
            mtime:
                patch.mtime !== undefined ? BigInt(patch.mtime) : current.mtime,
        };
        // The values the file already shows: a no-op. A version would only
        // restate them, and at depth + 1 it could outrank a concurrent change.
        if (meta.mode === current.mode && meta.mtime === current.mtime) {
            return {
                ...this.versionInfo(visible, normalized, heads),
                mode: current.mode,
                mtime: current.mtime,
            };
        }
        const source = await this.getDocument<SharedFsEntry>(visible.id);
        if (!(source instanceof FileVersion)) {
            throw new SharedFsError(
                "EIO",
                `Missing version document ${visible.id} for ${normalized}`
            );
        }
        const version = this.copyVersion(
            source,
            heads.filter((head) => head.contentHash === visible.contentHash),
            meta,
            false
        );
        this.enterForegroundMutationCriticalTail(context);
        await resolveExpected("before-version");
        this.throwIfForegroundMutationInactive(context);
        await this.entries.put(version, { unique: true });
        this.cacheLocalWrite(version);
        return this.versionInfo(version, normalized, [version]);
    }

    /**
     * A new version of `source`'s bytes over `parents` (best-ranked first;
     * see supersededHeads), reusing its chunk list: shared by setMetadata,
     * resolveConflict and naming restore. The mtime defaults to the write
     * time.
     */
    private copyVersion(
        source: FileVersion,
        heads: VersionLike[],
        meta: { mode: number; mtime?: bigint },
        conflictResolution: boolean
    ) {
        const parents = supersededHeads(heads);
        const metadata = this.signedMetadata();
        return new FileVersion({
            id: createId("version"),
            nodeId: source.nodeId,
            parentVersionIds: parents.map((parent) => parent.id),
            causalDepth: maxDepth(parents),
            contentHash: source.contentHash,
            size: source.size,
            mode: meta.mode,
            mtime: meta.mtime ?? metadata.timestamp,
            chunkIds: source.chunkIds,
            createdAt: metadata.timestamp,
            authorKey: metadata.authorKey,
            machineLabel: metadata.machineLabel,
            conflictResolution,
        });
    }

    /**
     * Native-mount unlink/rename bound to the exact visible nodes opened by
     * the kernel-facing adapter. This is a visible-state CAS fence,
     * serialized only within this program instance; it is not a
     * linearizable/global no-resurrection guarantee. An unseen concurrent
     * delete or rename can still conflict after publication, and the naming
     * CRDT's existing non-delete preference remains unchanged.
     */
    mutateNamespaceForMount(
        mutation: SharedFsMountNamespaceMutation
    ): Promise<SharedFsMountNamespaceMutationResult> {
        this.assertWriteReady(
            `mount namespace ${mutation?.type ?? "mutation"}`
        );
        return this.runForegroundMutation(
            `mount namespace ${mutation?.type ?? "mutation"}`,
            (context) => {
                const run = this.mountNamespaceMutationChain.then(() => {
                    this.enterForegroundMutationCriticalTail(context);
                    return this.withMountNamespaceFence(() =>
                        this.mutateNamespaceForMountInner(mutation, context)
                    );
                });
                this.mountNamespaceMutationChain = run.then(
                    () => undefined,
                    () => undefined
                );
                return run;
            }
        );
    }

    private async mutateNamespaceForMountInner(
        mutation: SharedFsMountNamespaceMutation,
        context: ForegroundMutationContext
    ): Promise<SharedFsMountNamespaceMutationResult> {
        const validNodeId = (value: unknown): value is string =>
            typeof value === "string" && value.length > 0;
        if (
            !mutation ||
            (mutation.type !== "remove" && mutation.type !== "rename")
        ) {
            throw new SharedFsError(
                "EINVAL",
                "Invalid guarded namespace mutation"
            );
        }
        const mismatch = (
            operation: SharedFsNamespaceMismatchOperation,
            role: SharedFsNamespaceMismatchRole,
            path: string,
            expectedNodeId: string | null,
            actualNodeId: string | null,
            checkpoint: SharedFsNamespaceMismatchCheckpoint
        ): never => {
            throw new SharedFsExpectedNamespaceMismatchError(
                operation,
                role,
                path,
                expectedNodeId,
                actualNodeId,
                checkpoint
            );
        };
        const sameHeadIds = (left: NamingLike[], right: NamingLike[]) => {
            if (left.length !== right.length) return false;
            const rightIds = new Set(right.map((head) => head.id));
            // Heads are expected to be unique; fail closed on malformed
            // duplicates instead of treating arrays as lossy sets.
            if (
                rightIds.size !== right.length ||
                new Set(left.map((head) => head.id)).size !== left.length
            ) {
                return false;
            }
            return left.every((head) => rightIds.has(head.id));
        };
        const requireBinding = async (
            operation: SharedFsNamespaceMismatchOperation,
            role: SharedFsNamespaceMismatchRole,
            path: string,
            expectedNodeId: string | null,
            checkpoint: SharedFsNamespaceMismatchCheckpoint
        ) => {
            const resolved = await this.resolvePath(path);
            const actualNodeId = resolved?.nodeId ?? null;
            if (actualNodeId !== expectedNodeId) {
                mismatch(
                    operation,
                    role,
                    path,
                    expectedNodeId,
                    actualNodeId,
                    checkpoint
                );
            }
            return resolved;
        };

        if (mutation.type === "remove") {
            if (
                !validNodeId(mutation.expectedNodeId) ||
                (mutation.expectedKind !== "file" &&
                    mutation.expectedKind !== "directory")
            ) {
                throw new SharedFsError(
                    "EINVAL",
                    "Invalid guarded remove binding"
                );
            }
            const path = normalizeFsPath(mutation.path);
            if (path === "/") {
                throw new SharedFsError("EINVAL", "Cannot remove root");
            }
            const initial = await requireBinding(
                "remove",
                "source",
                path,
                mutation.expectedNodeId,
                "initial"
            );
            if (!initial || initial.kind === "root") {
                mismatch(
                    "remove",
                    "source",
                    path,
                    mutation.expectedNodeId,
                    null,
                    "initial"
                );
            }
            const initialNode = initial as ResolvedNodePath;
            if (initialNode.kind !== mutation.expectedKind) {
                throw new SharedFsError(
                    initialNode.kind === "directory" ? "EISDIR" : "ENOTDIR",
                    `Path kind changed while removing ${path}`
                );
            }
            const initialHeads = [...initialNode.state.heads];
            let contentHeadIds: string[] = [];
            if (initialNode.kind === "directory") {
                if (
                    (await this.listByParentId(initialNode.nodeId)).length > 0
                ) {
                    throw new SharedFsError(
                        "ENOTEMPTY",
                        `Directory is not empty: ${path}`
                    );
                }
            } else {
                contentHeadIds = (
                    await this.headsForNode(initialNode.nodeId)
                ).map((head) => head.id);
            }
            // Re-read the binding and exact head set after all preparatory
            // work, then make the node-bound child sweep the final namespace
            // validation await before initiating the tombstone append.
            const fenced = await requireBinding(
                "remove",
                "source",
                path,
                mutation.expectedNodeId,
                "before-append"
            );
            if (
                !fenced ||
                fenced.kind === "root" ||
                fenced.kind !== mutation.expectedKind ||
                !sameHeadIds(initialHeads, fenced.state.heads)
            ) {
                mismatch(
                    "remove",
                    "source",
                    path,
                    mutation.expectedNodeId,
                    fenced?.nodeId ?? null,
                    "before-append"
                );
            }
            const fencedNode = fenced as ResolvedNodePath;
            if (fencedNode.state.heads.length > MAX_CAUSAL_PARENTS) {
                throw new SharedFsError(
                    "EINVAL",
                    "too many concurrent naming heads to supersede in one event"
                );
            }
            if (
                fencedNode.kind === "directory" &&
                (await this.listByParentId(fencedNode.nodeId)).length > 0
            ) {
                throw new SharedFsError(
                    "ENOTEMPTY",
                    `Directory is not empty: ${path}`
                );
            }
            this.assertStoredName(fencedNode.winner.name);
            const metadata = this.signedMetadata();
            const event = new NamingEvent({
                id: createId("naming"),
                nodeId: fencedNode.nodeId,
                parentId: fencedNode.winner.parentId,
                name: fencedNode.winner.name,
                deleted: true,
                causalDepth: maxDepth(fencedNode.state.heads),
                parentNamingIds: fencedNode.state.heads.map((head) => head.id),
                observedContentHeads: contentHeadIds,
                createdAt: metadata.timestamp,
                authorKey: metadata.authorKey,
                machineLabel: metadata.machineLabel,
            });
            this.throwIfForegroundMutationInactive(context);
            await this.entries.put(event, { unique: true });
            this.cacheLocalWrite(event);
            return {
                type: "removed",
                removedNodeId: fencedNode.nodeId,
                removeEventId: event.id,
            };
        }

        if (
            !validNodeId(mutation.expectedSourceNodeId) ||
            !(
                mutation.expectedDestinationNodeId === null ||
                validNodeId(mutation.expectedDestinationNodeId)
            ) ||
            !validNodeId(mutation.expectedDestinationParentNodeId) ||
            (mutation.expectedOpenDescendants !== undefined &&
                (!Array.isArray(mutation.expectedOpenDescendants) ||
                    mutation.expectedOpenDescendants.length > 8000 ||
                    mutation.expectedOpenDescendants.some(
                        (item) =>
                            !item ||
                            typeof item.path !== "string" ||
                            !validNodeId(item.nodeId)
                    )))
        ) {
            throw new SharedFsError(
                "EINVAL",
                "Invalid guarded rename bindings"
            );
        }
        const fromPath = normalizeFsPath(mutation.from);
        const toPath = normalizeFsPath(mutation.to);
        if (fromPath === "/" || toPath === "/" || fromPath === toPath) {
            throw new SharedFsError("EINVAL", "Invalid guarded rename path");
        }
        const descendants = (mutation.expectedOpenDescendants ?? []).map(
            (item) => ({
                path: normalizeFsPath(item.path),
                nodeId: item.nodeId,
            })
        );
        if (
            new Set(descendants.map((item) => item.path)).size !==
                descendants.length ||
            descendants.some(
                (item) =>
                    item.path === fromPath ||
                    !item.path.startsWith(fromPath + "/")
            )
        ) {
            throw new SharedFsError(
                "EINVAL",
                "Guarded rename descendants must be unique paths below the source"
            );
        }
        const initialSource = await requireBinding(
            "rename",
            "source",
            fromPath,
            mutation.expectedSourceNodeId,
            "initial"
        );
        if (!initialSource || initialSource.kind === "root") {
            mismatch(
                "rename",
                "source",
                fromPath,
                mutation.expectedSourceNodeId,
                null,
                "initial"
            );
        }
        const initialSourceNode = initialSource as ResolvedNodePath;
        this.assertWritableName(
            basename(toPath),
            initialSourceNode.kind === "directory" ? "directory" : "file"
        );
        const initialDestination = await requireBinding(
            "rename",
            "destination",
            toPath,
            mutation.expectedDestinationNodeId,
            "initial"
        );
        if (initialDestination?.kind === "root") {
            throw new SharedFsError(
                "EINVAL",
                `Cannot replace root path: ${toPath}`
            );
        }
        const initialDestinationNode = initialDestination as
            | ResolvedNodePath
            | undefined;
        if (initialDestinationNode?.nodeId === initialSourceNode.nodeId) {
            throw new SharedFsError(
                "EINVAL",
                "Source and destination resolve to the same node"
            );
        }
        if (
            initialDestinationNode &&
            (initialSourceNode.kind === "directory" ||
                initialDestinationNode.kind === "directory")
        ) {
            throw new SharedFsError(
                initialDestinationNode.kind === "directory"
                    ? "EISDIR"
                    : "ENOTDIR",
                `Cannot replace directory path: ${toPath}`
            );
        }
        const parentPath = dirname(toPath);
        const parent = await requireBinding(
            "rename",
            "destination-parent",
            parentPath,
            mutation.expectedDestinationParentNodeId,
            "initial"
        );
        if (
            !parent ||
            (parent.kind !== "directory" && parent.kind !== "root")
        ) {
            throw new SharedFsError(
                "ENOTDIR",
                `Parent path is not a directory: ${parentPath}`
            );
        }
        if (initialSourceNode.kind !== "directory" && descendants.length > 0) {
            throw new SharedFsError(
                "EINVAL",
                "A file rename cannot bind descendants"
            );
        }
        const descendantHeads = new Map<string, NamingLike[]>();
        await mapWithConcurrency(
            descendants,
            CHUNK_IO_CONCURRENCY,
            async (descendant) => {
                const resolvedDescendant = await requireBinding(
                    "rename",
                    "open-descendant",
                    descendant.path,
                    descendant.nodeId,
                    "initial"
                );
                if (!resolvedDescendant || resolvedDescendant.kind === "root") {
                    mismatch(
                        "rename",
                        "open-descendant",
                        descendant.path,
                        descendant.nodeId,
                        resolvedDescendant?.nodeId ?? null,
                        "initial"
                    );
                }
                descendantHeads.set(descendant.path, [
                    ...(resolvedDescendant as ResolvedNodePath).state.heads,
                ]);
            },
            true
        );
        if (
            initialSourceNode.kind === "directory" &&
            (parent.nodeId === initialSourceNode.nodeId ||
                (await this.isWithinSubtree(
                    parent.nodeId,
                    initialSourceNode.nodeId
                )))
        ) {
            throw new SharedFsError(
                "EINVAL",
                `Cannot move a directory into its own subtree: ${fromPath} -> ${toPath}`
            );
        }
        const sourceHeads = [...initialSourceNode.state.heads];
        const destinationHeads = initialDestinationNode
            ? [...initialDestinationNode.state.heads]
            : [];
        const parentHeads =
            parent.kind === "root" ? [] : [...parent.state.heads];
        const destinationContentHeadIds = initialDestinationNode
            ? (await this.headsForNode(initialDestinationNode.nodeId)).map(
                  (head) => head.id
              )
            : [];

        // One final validation round after every content/empty/cycle await.
        // The program-local naming fence prevents local appends throughout;
        // remote arrivals visible during these lookups are compared below.
        const currentDescendants = await mapWithConcurrency(
            descendants,
            CHUNK_IO_CONCURRENCY,
            (descendant) =>
                requireBinding(
                    "rename",
                    "open-descendant",
                    descendant.path,
                    descendant.nodeId,
                    "before-append"
                ),
            true
        );
        const [currentSource, currentDestination, currentParent] =
            await Promise.all([
                requireBinding(
                    "rename",
                    "source",
                    fromPath,
                    mutation.expectedSourceNodeId,
                    "before-append"
                ),
                requireBinding(
                    "rename",
                    "destination",
                    toPath,
                    mutation.expectedDestinationNodeId,
                    "before-append"
                ),
                requireBinding(
                    "rename",
                    "destination-parent",
                    parentPath,
                    mutation.expectedDestinationParentNodeId,
                    "before-append"
                ),
            ]);
        if (
            !currentSource ||
            currentSource.kind === "root" ||
            !sameHeadIds(sourceHeads, currentSource.state.heads)
        ) {
            mismatch(
                "rename",
                "source",
                fromPath,
                mutation.expectedSourceNodeId,
                currentSource?.nodeId ?? null,
                "before-append"
            );
        }
        if (
            !currentParent ||
            (currentParent.kind === "root"
                ? parent.kind !== "root"
                : parent.kind === "root" ||
                  !sameHeadIds(parentHeads, currentParent.state.heads))
        ) {
            mismatch(
                "rename",
                "destination-parent",
                parentPath,
                mutation.expectedDestinationParentNodeId,
                currentParent?.nodeId ?? null,
                "before-append"
            );
        }
        for (let index = 0; index < descendants.length; index++) {
            const descendant = descendants[index];
            const currentDescendant = currentDescendants[index];
            if (
                !currentDescendant ||
                currentDescendant.kind === "root" ||
                !sameHeadIds(
                    descendantHeads.get(descendant.path)!,
                    currentDescendant.state.heads
                )
            ) {
                mismatch(
                    "rename",
                    "open-descendant",
                    descendant.path,
                    descendant.nodeId,
                    currentDescendant?.nodeId ?? null,
                    "before-append"
                );
            }
        }
        if (
            (currentDestination && currentDestination.kind === "root") ||
            (currentDestination
                ? !sameHeadIds(destinationHeads, currentDestination.state.heads)
                : destinationHeads.length !== 0)
        ) {
            mismatch(
                "rename",
                "destination",
                toPath,
                mutation.expectedDestinationNodeId,
                currentDestination?.nodeId ?? null,
                "before-append"
            );
        }
        const currentSourceNode = currentSource as ResolvedNodePath;
        const currentDestinationNode = currentDestination as
            | ResolvedNodePath
            | undefined;
        if (
            currentSourceNode.state.heads.length > MAX_CAUSAL_PARENTS ||
            (currentDestinationNode?.state.heads.length ?? 0) >
                MAX_CAUSAL_PARENTS
        ) {
            throw new SharedFsError(
                "EINVAL",
                "too many concurrent naming heads to supersede in one event"
            );
        }
        const metadata = this.signedMetadata();
        const replacementDelete = currentDestinationNode
            ? new NamingEvent({
                  id: createId("naming"),
                  nodeId: currentDestinationNode.nodeId,
                  parentId: currentDestinationNode.winner.parentId,
                  name: currentDestinationNode.winner.name,
                  deleted: true,
                  causalDepth: maxDepth(currentDestinationNode.state.heads),
                  parentNamingIds: currentDestinationNode.state.heads.map(
                      (head) => head.id
                  ),
                  observedContentHeads: destinationContentHeadIds,
                  createdAt: metadata.timestamp,
                  authorKey: metadata.authorKey,
                  machineLabel: metadata.machineLabel,
              })
            : undefined;
        const move = new NamingEvent({
            id: createId("naming"),
            nodeId: currentSourceNode.nodeId,
            parentId: currentParent!.nodeId,
            name: basename(toPath),
            causalDepth: maxDepth(currentSourceNode.state.heads),
            parentNamingIds: currentSourceNode.state.heads.map(
                (head) => head.id
            ),
            createdAt: metadata.timestamp,
            authorKey: metadata.authorKey,
            machineLabel: metadata.machineLabel,
        });
        const events = replacementDelete ? [replacementDelete, move] : [move];
        this.throwIfForegroundMutationInactive(context);
        await this.entries.putMany(events, { unique: true });
        for (const event of events) this.cacheLocalWrite(event);
        return {
            type: "renamed",
            sourceNodeId: currentSourceNode.nodeId,
            replacedNodeId: currentDestinationNode?.nodeId ?? null,
            destinationParentNodeId: currentParent!.nodeId,
            moveEventId: move.id,
            replacementDeleteEventId: replacementDelete?.id ?? null,
        };
    }

    async rm(path: string) {
        this.assertWriteReady("rm");
        const namespaceEpoch = this.captureOrdinaryNamespaceEpoch("rm");
        return this.runForegroundMutation("rm", (context) =>
            this.rmInner(path, namespaceEpoch, context)
        );
    }

    private async rmInner(
        path: string,
        namespaceEpoch: number,
        _context: ForegroundMutationContext
    ) {
        const normalized = normalizeFsPath(path);
        if (normalized === "/") {
            throw new SharedFsError("EINVAL", "Cannot remove root");
        }
        const resolved = await this.resolvePath(normalized);
        if (!resolved) {
            return;
        }
        if (resolved.kind === "root") {
            throw new SharedFsError("EINVAL", "Cannot remove root");
        }
        if (resolved.kind === "directory") {
            const children = await this.list(normalized);
            if (children.length > 0) {
                throw new SharedFsError(
                    "ENOTEMPTY",
                    `Directory is not empty: ${normalized}`
                );
            }
            await this.appendNamingEvent({
                nodeId: resolved.nodeId,
                parentId: resolved.winner.parentId,
                name: resolved.winner.name,
                deleted: true,
                parentHeads: resolved.state.heads,
                expectedNamespaceEpoch: namespaceEpoch,
            });
            return;
        }
        // Record which content the delete observed, so a concurrent edit is
        // detectable (and recoverable) as a delete-vs-edit conflict instead
        // of silently vanishing.
        const contentHeads = await this.headsForNode(resolved.nodeId);
        await this.appendNamingEvent({
            nodeId: resolved.nodeId,
            parentId: resolved.winner.parentId,
            name: resolved.winner.name,
            deleted: true,
            parentHeads: resolved.state.heads,
            observedContentHeads: contentHeads.map((head) => head.id),
            expectedNamespaceEpoch: namespaceEpoch,
        });
    }

    async rename(from: string, to: string) {
        this.assertWriteReady("rename");
        const fromPath = normalizeFsPath(from);
        const toPath = normalizeFsPath(to);
        if (fromPath === toPath) {
            return;
        }
        const namespaceEpoch = this.captureOrdinaryNamespaceEpoch("rename");
        return this.runForegroundMutation("rename", (context) =>
            this.renameInner(fromPath, toPath, namespaceEpoch, context)
        );
    }

    private async renameInner(
        fromPath: string,
        toPath: string,
        namespaceEpoch: number,
        _context: ForegroundMutationContext
    ) {
        const resolved = await this.resolvePath(fromPath);
        if (!resolved || resolved.kind === "root") {
            throw new SharedFsError(
                "ENOENT",
                `Path does not exist: ${fromPath}`
            );
        }
        this.assertWritableName(
            basename(toPath),
            resolved.kind === "directory" ? "directory" : "file"
        );
        const destination = await this.resolvePath(toPath);
        if (destination) {
            if (destination.kind === "root") {
                throw new SharedFsError(
                    "EINVAL",
                    `Cannot replace root path: ${toPath}`
                );
            }
            if (destination.nodeId === resolved.nodeId) {
                return;
            }
            if (
                resolved.kind === "directory" ||
                destination.kind === "directory"
            ) {
                throw new SharedFsError(
                    destination.kind === "directory" ? "EISDIR" : "ENOTDIR",
                    `Cannot replace directory path: ${toPath}`
                );
            }
        }
        const parentId = await this.resolveParent(toPath);
        if (
            resolved.kind === "directory" &&
            (parentId === resolved.nodeId ||
                (await this.isWithinSubtree(parentId, resolved.nodeId)))
        ) {
            throw new SharedFsError(
                "EINVAL",
                `Cannot move a directory into its own subtree: ${fromPath} -> ${toPath}`
            );
        }
        if (
            resolved.state.heads.length > MAX_CAUSAL_PARENTS ||
            (destination?.state.heads.length ?? 0) > MAX_CAUSAL_PARENTS
        ) {
            throw new SharedFsError(
                "EINVAL",
                "too many concurrent naming heads to supersede in one event"
            );
        }
        const destinationContentHeads =
            destination && destination.kind === "file"
                ? await this.headsForNode(destination.nodeId)
                : [];
        const metadata = this.signedMetadata();
        const replacementDelete = destination
            ? new NamingEvent({
                  id: createId("naming"),
                  nodeId: destination.nodeId,
                  parentId: destination.winner.parentId,
                  name: destination.winner.name,
                  deleted: true,
                  causalDepth: maxDepth(destination.state.heads),
                  parentNamingIds: destination.state.heads.map(
                      (head) => head.id
                  ),
                  observedContentHeads: destinationContentHeads.map(
                      (head) => head.id
                  ),
                  createdAt: metadata.timestamp,
                  authorKey: metadata.authorKey,
                  machineLabel: metadata.machineLabel,
              })
            : undefined;
        const move = new NamingEvent({
            id: createId("naming"),
            nodeId: resolved.nodeId,
            parentId,
            name: basename(toPath),
            causalDepth: maxDepth(resolved.state.heads),
            parentNamingIds: resolved.state.heads.map((head) => head.id),
            createdAt: metadata.timestamp,
            authorKey: metadata.authorKey,
            machineLabel: metadata.machineLabel,
        });
        const events = replacementDelete ? [replacementDelete, move] : [move];
        await this.withOrdinaryNamingAppend(
            "rename naming append",
            async () => {
                await this.entries.putMany(events, { unique: true });
                for (const event of events) this.cacheLocalWrite(event);
            },
            namespaceEpoch
        );
    }

    // ------------------------------------------------------------------
    // Naming conflict surfacing and resolution
    // ------------------------------------------------------------------

    async namingConflicts(
        path?: string,
        options: { allowPartial?: boolean } = {}
    ): Promise<SharedFsNamingConflict[]> {
        this.assertNotBootstrapPartial("namingConflicts", options.allowPartial);
        const documents = await this.queryDocuments<NamingEvent>([
            new StringMatch({ key: "kind", value: "naming" }),
        ]);
        const byNode = new Map<string, NamingEvent[]>();
        for (const event of documents) {
            const list = byNode.get(event.nodeId) ?? [];
            list.push(event);
            byNode.set(event.nodeId, list);
        }
        const states = new Map<string, NodeNamingState>();
        for (const [nodeId, events] of byNode) {
            const state = computeNamingState(nodeId, events);
            if (state) {
                states.set(nodeId, state);
            }
        }
        const conflicts: SharedFsNamingConflict[] = [];
        const stateCache = states;

        // (a) multi-head: unresolved concurrent naming assertions on a node.
        for (const state of states.values()) {
            if (state.conflicted) {
                conflicts.push({
                    type: "multi-head",
                    nodeId: state.nodeId,
                    path: await this.pathForNode(state.nodeId, stateCache),
                    eventIds: state.heads.map((head) => head.id),
                });
            }
        }

        // (b) duplicate-name: multiple live claimants at one slot.
        const bySlot = new Map<string, NodeNamingState[]>();
        for (const state of states.values()) {
            if (state.winner.deleted) {
                continue;
            }
            const key = `${state.winner.parentId}\0${state.winner.name}`;
            const list = bySlot.get(key) ?? [];
            list.push(state);
            bySlot.set(key, list);
        }
        for (const claimants of bySlot.values()) {
            if (claimants.length <= 1) {
                continue;
            }
            const slot = this.pickSlotWinner(
                claimants[0].winner.parentId,
                claimants[0].winner.name,
                new Map(claimants.map((state) => [state.nodeId, state]))
            );
            if (!slot) {
                continue;
            }
            conflicts.push({
                type: "duplicate-name",
                nodeId: slot.nodeId,
                path: await this.pathForNode(slot.nodeId, stateCache),
                shadowedNodeIds: slot.shadowed,
                eventIds: [
                    ...new Set(
                        claimants.flatMap((state) =>
                            state.heads.map((head) => head.id)
                        )
                    ),
                ],
            });
        }

        // (c) delete-vs-edit: winner is a delete that did not observe all
        // current content heads — the unobserved versions are recoverable.
        const deletedFileNodes = [...states.values()].filter(
            (state) =>
                state.winner.deleted && nodeKindOf(state.nodeId) === "file"
        );
        if (deletedFileNodes.length > 0) {
            const heads = await this.headsForNodes(
                deletedFileNodes.map((state) => state.nodeId)
            );
            for (const state of deletedFileNodes) {
                const observed = new Set(
                    (state.winner as NamingEvent).observedContentHeads
                );
                const recoverable = (heads.get(state.nodeId) ?? []).filter(
                    (head) => !observed.has(head.id)
                );
                if (recoverable.length > 0) {
                    conflicts.push({
                        type: "delete-vs-edit",
                        nodeId: state.nodeId,
                        path: await this.pathForNode(state.nodeId, stateCache),
                        eventIds: state.heads.map((head) => head.id),
                        recoverableVersionIds: recoverable.map(
                            (head) => head.id
                        ),
                    });
                }
            }
        }

        // (d) unreachable: a live node whose winner parent chain never
        // reaches the root (deleted/missing parent, or a move cycle).
        for (const state of states.values()) {
            if (state.winner.deleted) {
                continue;
            }
            const visited = new Set<string>();
            let current = state.winner.parentId;
            let verdict: "reachable" | "unreachable" = "reachable";
            while (current !== ROOT_NODE_ID) {
                if (visited.has(current)) {
                    verdict = "unreachable";
                    break;
                }
                visited.add(current);
                const parent = states.get(current);
                if (!parent || parent.winner.deleted) {
                    verdict = "unreachable";
                    break;
                }
                current = parent.winner.parentId;
            }
            if (verdict === "unreachable") {
                conflicts.push({
                    type: "unreachable",
                    nodeId: state.nodeId,
                    path: await this.pathForNode(state.nodeId, stateCache),
                    eventIds: state.heads.map((head) => head.id),
                    parentId: state.winner.parentId,
                });
            }
        }

        const prefix = path ? normalizeFsPath(path) : undefined;
        const filtered =
            prefix && prefix !== "/"
                ? conflicts.filter(
                      (conflict) =>
                          conflict.path === prefix ||
                          conflict.path.startsWith(prefix + "/")
                  )
                : conflicts;
        return filtered.sort(
            (a, b) =>
                compareIds(a.nodeId, b.nodeId) || a.type.localeCompare(b.type)
        );
    }

    /**
     * Settle a naming conflict on a node. Ordinary actions append one event
     * that causally dominates every current head. `merge-directory` is an
     * explicit, bounded observed-view repair: it reparents direct children
     * without changing their ids and publishes the source tombstone last.
     * It is deliberately not a global transaction; arrivals after the final
     * local check remain ordinary recoverable naming conflicts.
     */
    async resolveNamingConflict(
        nodeId: string,
        action: ResolveNamingAction,
        options: ResolveNamingConflictOptions = {}
    ): Promise<MergeDirectoryResolutionResult | void> {
        this.assertWriteReady("resolveNamingConflict");
        if (action.type === "merge-directory") {
            this.assertSafeMaintenanceReady(
                "resolveNamingConflict merge-directory"
            );
            this.assertNotBootstrapPartial(
                "resolveNamingConflict merge-directory",
                false
            );
            if (!this.isFullReplica()) {
                throw new SharedFsError(
                    "EINVAL",
                    "merge-directory requires a full replica (replicate: { factor: 1 })"
                );
            }
        }
        let expectedConflicts: SharedFsNamingConflict[] | undefined;
        if (options.expectedConflicts !== undefined) {
            const supplied = options.expectedConflicts;
            const identifierCount = Array.isArray(supplied)
                ? supplied.reduce(
                      (total, conflict) =>
                          total +
                          (Array.isArray(conflict?.eventIds)
                              ? conflict.eventIds.length
                              : 0) +
                          (Array.isArray(conflict?.shadowedNodeIds)
                              ? conflict.shadowedNodeIds.length
                              : 0) +
                          (Array.isArray(conflict?.recoverableVersionIds)
                              ? conflict.recoverableVersionIds.length
                              : 0),
                      0
                  )
                : 0;
            let stringCodeUnits = 0;
            const boundedStrings = Array.isArray(supplied)
                ? supplied.every((conflict) => {
                      if (!isSharedFsNamingConflict(conflict)) return false;
                      const strings = [
                          conflict.nodeId,
                          conflict.path,
                          ...conflict.eventIds,
                          ...(conflict.shadowedNodeIds ?? []),
                          ...(conflict.recoverableVersionIds ?? []),
                      ];
                      return strings.every((value) => {
                          stringCodeUnits += value.length;
                          return (
                              value.length <=
                                  EXPECTED_NAMING_CONFLICT_MAX_STRING_CODE_UNITS &&
                              stringCodeUnits <=
                                  EXPECTED_NAMING_CONFLICT_MAX_TOTAL_STRING_CODE_UNITS
                          );
                      });
                  })
                : false;
            if (
                !Array.isArray(supplied) ||
                supplied.length === 0 ||
                supplied.length > 16_000 ||
                identifierCount > 16_000 ||
                !boundedStrings ||
                !supplied.every(
                    (conflict) =>
                        isSharedFsNamingConflict(conflict) &&
                        namingConflictInvolvesNode(conflict, nodeId)
                )
            ) {
                throw new SharedFsError(
                    "EINVAL",
                    "resolveNamingConflict expectedConflicts must contain 1..16000 valid conflicts involving the target node, at most 16000 identifiers, strings no longer than 4096 code units, and at most 1048576 total string code units"
                );
            }
            // Own the caller-provided view before any await so later mutation
            // of the options object cannot weaken the fence.
            expectedConflicts = canonicalNamingConflictView(supplied);
        }
        if (
            action.type === "merge-directory" &&
            expectedConflicts === undefined
        ) {
            throw new SharedFsError(
                "EINVAL",
                "merge-directory requires the exact expectedConflicts view"
            );
        }
        if (action.type === "merge-directory") {
            return this.runForegroundMutation(
                "resolveNamingConflict merge-directory",
                (context) => {
                    // Own the operation across the namespace-fence wait so
                    // close cannot tear down its stores mid-plan.
                    this.enterForegroundMutationCriticalTail(context);
                    return this.withMountNamespaceFence(() =>
                        this.mergeDirectoryConflictInner(
                            nodeId,
                            expectedConflicts!,
                            context
                        )
                    );
                }
            );
        }
        const namespaceEpoch = this.captureOrdinaryNamespaceEpoch(
            "resolveNamingConflict"
        );
        return this.runForegroundMutation("resolveNamingConflict", (context) =>
            this.resolveNamingConflictInner(
                nodeId,
                action,
                { expectedConflicts },
                namespaceEpoch,
                context
            )
        );
    }

    private async mergeDirectoryConflictInner(
        sourceNodeId: string,
        expectedConflicts: SharedFsNamingConflict[],
        context: ForegroundMutationContext
    ): Promise<MergeDirectoryResolutionResult> {
        const namespaceEpoch = this.localNamingFenceEpoch;
        if (!this.mountNamespaceFenceActive) {
            throw new SharedFsError(
                "EAGAIN",
                "merge-directory requires an active local namespace fence; retry"
            );
        }
        const expectedDuplicates = expectedConflicts.filter(
            (conflict) =>
                conflict.type === "duplicate-name" &&
                conflict.shadowedNodeIds?.includes(sourceNodeId)
        );
        if (expectedDuplicates.length !== 1) {
            throw new SharedFsError(
                "EINVAL",
                "merge-directory requires exactly one duplicate-name conflict in which the source is shadowed"
            );
        }
        const targetNodeId = expectedDuplicates[0].nodeId;
        if (
            targetNodeId === sourceNodeId ||
            nodeKindOf(sourceNodeId) !== "directory" ||
            nodeKindOf(targetNodeId) !== "directory"
        ) {
            throw new SharedFsError(
                "ENOTDIR",
                "merge-directory requires distinct shadowed and visible directory claimants"
            );
        }

        let totalNamingRowsRead = 0;
        const boundedNamingRows = async (
            query: Query[],
            requestedLimit: number,
            label: string
        ): Promise<NamingLike[]> => {
            const totalRemaining =
                DIRECTORY_MERGE_MAX_TOTAL_NAMING_ROWS - totalNamingRowsRead;
            const limit = Math.max(0, Math.min(requestedLimit, totalRemaining));
            const iterator = this.entries.index.iterate(
                { query },
                { local: true, remote: false, resolve: false }
            );
            try {
                const rows = (await iterator.next(limit + 1)) as any[];
                if (rows.length > limit) {
                    throw new SharedFsError(
                        "EINVAL",
                        `merge-directory ${label} exceeds its bounded naming-history plan; compact naming history or move the shadowed directory to a recovery path and merge it in smaller operator-controlled batches`
                    );
                }
                totalNamingRowsRead += rows.length;
                return rows.map(namingRowOf);
            } finally {
                await (iterator as any).close?.();
            }
        };
        const boundedNamingStates = async (
            nodeIds: string[],
            label: string
        ): Promise<Map<string, NodeNamingState>> => {
            const unique = [...new Set(nodeIds)];
            if (unique.length > DIRECTORY_MERGE_MAX_CANDIDATE_NODES) {
                throw new SharedFsError(
                    "EINVAL",
                    `merge-directory candidate cap (${DIRECTORY_MERGE_MAX_CANDIDATE_NODES}) exceeded while reading ${label}`
                );
            }
            const byNode = new Map<string, NamingLike[]>(
                unique.map((nodeId) => [nodeId, []])
            );
            let scanRows = 0;
            for (
                let offset = 0;
                offset < unique.length;
                offset += HEAD_QUERY_BATCH
            ) {
                const batch = unique.slice(offset, offset + HEAD_QUERY_BATCH);
                const rows = await boundedNamingRows(
                    [
                        new StringMatch({ key: "kind", value: "naming" }),
                        batch.length === 1
                            ? new StringMatch({
                                  key: "nodeId",
                                  value: batch[0],
                              })
                            : new Or(
                                  batch.map(
                                      (nodeId) =>
                                          new StringMatch({
                                              key: "nodeId",
                                              value: nodeId,
                                          })
                                  )
                              ),
                    ],
                    DIRECTORY_MERGE_MAX_NAMING_ROWS_PER_SCAN - scanRows,
                    label
                );
                scanRows += rows.length;
                for (const row of rows) {
                    byNode.get(row.nodeId)?.push(row);
                }
            }
            const states = new Map<string, NodeNamingState>();
            for (const [nodeId, events] of byNode) {
                if (
                    events.length > DIRECTORY_MERGE_MAX_NAMING_EVENTS_PER_NODE
                ) {
                    throw new SharedFsError(
                        "EINVAL",
                        `merge-directory node ${nodeId} exceeds the per-node naming-history cap (${DIRECTORY_MERGE_MAX_NAMING_EVENTS_PER_NODE}); compact naming history or repair this node separately before retrying`
                    );
                }
                const state = computeNamingState(nodeId, events);
                if (state) states.set(nodeId, state);
            }
            return states;
        };
        const boundedParentRows = (
            parentId: string,
            label: string,
            name?: string
        ): Promise<NamingLike[]> =>
            boundedNamingRows(
                [
                    new StringMatch({ key: "kind", value: "naming" }),
                    new StringMatch({ key: "parentId", value: parentId }),
                    ...(name === undefined
                        ? []
                        : [new StringMatch({ key: "name", value: name })]),
                ],
                DIRECTORY_MERGE_MAX_NAMING_ROWS_PER_SCAN,
                label
            );
        const sameHeads = (left: NamingLike[], right: NamingLike[]) =>
            left.length === right.length &&
            left.every((head, index) => head.id === right[index]?.id);
        const pathAndReachability = async (
            nodeId: string,
            knownStates: Map<string, NodeNamingState>,
            label: string
        ): Promise<{ path: string; reachable: boolean }> => {
            const names: string[] = [];
            const visited = new Set<string>();
            let current = nodeId;
            let reachable = true;
            let depth = 0;
            let first = true;
            while (current !== ROOT_NODE_ID) {
                if (
                    visited.has(current) ||
                    depth++ >= DIRECTORY_MERGE_MAX_ANCESTOR_DEPTH
                ) {
                    reachable = false;
                    break;
                }
                visited.add(current);
                let state = knownStates.get(current);
                if (!state) {
                    state = (
                        await boundedNamingStates(
                            [current],
                            `${label} ancestry`
                        )
                    ).get(current);
                    if (state) knownStates.set(current, state);
                }
                if (!state) {
                    reachable = false;
                    break;
                }
                names.unshift(state.winner.name);
                if (!first && state.winner.deleted) reachable = false;
                first = false;
                current = state.winner.parentId;
            }
            return {
                path: "/" + names.join("/"),
                reachable: reachable && current === ROOT_NODE_ID,
            };
        };
        const mismatch = (
            actualConflicts: SharedFsNamingConflict[],
            source?: NodeNamingState
        ): never => {
            throw new SharedFsExpectedNamingConflictMismatchError(
                sourceNodeId,
                expectedConflicts,
                actualConflicts,
                source?.heads.map((head) => head.id).sort(compareIds) ?? [],
                `Directory merge view changed for ${sourceNodeId}; inspect namingConflicts() and retry`
            );
        };
        const readTopology = async () => {
            const firstStates = await boundedNamingStates(
                [sourceNodeId, targetNodeId],
                "source and target histories"
            );
            const firstSource = firstStates.get(sourceNodeId);
            if (!firstSource) {
                return mismatch([], firstSource);
            }
            const parentRows = await boundedParentRows(
                firstSource.winner.parentId,
                "duplicate-slot scan",
                firstSource.winner.name
            );
            const candidateNodeIds = [
                ...new Set([
                    sourceNodeId,
                    targetNodeId,
                    ...parentRows.map((row) => row.nodeId),
                ]),
            ].sort(compareIds);
            if (candidateNodeIds.length > DIRECTORY_MERGE_MAX_CANDIDATE_NODES) {
                throw new SharedFsError(
                    "EINVAL",
                    `merge-directory duplicate-slot candidate cap (${DIRECTORY_MERGE_MAX_CANDIDATE_NODES}) exceeded; move the shadowed directory to a recovery path and merge it in smaller operator-controlled batches`
                );
            }
            const states = await boundedNamingStates(
                candidateNodeIds,
                "duplicate-slot claimant histories"
            );
            const source = states.get(sourceNodeId);
            const target = states.get(targetNodeId);
            if (!source || !target) {
                return mismatch([], source);
            }
            if (!sameHeads(firstSource.heads, source.heads)) {
                return mismatch([], source);
            }
            const knownStates = new Map(states);
            const sourceLocation = await pathAndReachability(
                sourceNodeId,
                knownStates,
                "source"
            );
            const actualConflicts: SharedFsNamingConflict[] = [];
            if (source.conflicted) {
                actualConflicts.push({
                    type: "multi-head",
                    nodeId: sourceNodeId,
                    path: sourceLocation.path,
                    eventIds: source.heads.map((head) => head.id),
                });
            }
            let duplicate:
                | {
                      nodeId: string;
                      state: NodeNamingState;
                      shadowed: string[];
                  }
                | undefined;
            if (!source.winner.deleted) {
                duplicate = this.pickSlotWinner(
                    source.winner.parentId,
                    source.winner.name,
                    states
                );
                if (duplicate && duplicate.shadowed.length > 0) {
                    const claimants = [...states.values()].filter(
                        (state) =>
                            !state.winner.deleted &&
                            state.winner.parentId === source.winner.parentId &&
                            state.winner.name === source.winner.name
                    );
                    const winnerLocation = await pathAndReachability(
                        duplicate.nodeId,
                        knownStates,
                        "duplicate winner"
                    );
                    actualConflicts.push({
                        type: "duplicate-name",
                        nodeId: duplicate.nodeId,
                        path: winnerLocation.path,
                        shadowedNodeIds: duplicate.shadowed,
                        eventIds: [
                            ...new Set(
                                claimants.flatMap((state) =>
                                    state.heads.map((head) => head.id)
                                )
                            ),
                        ],
                    });
                }
                if (!sourceLocation.reachable) {
                    actualConflicts.push({
                        type: "unreachable",
                        nodeId: sourceNodeId,
                        path: sourceLocation.path,
                        eventIds: source.heads.map((head) => head.id),
                    });
                }
            }
            const canonicalActual =
                canonicalNamingConflictView(actualConflicts);
            if (!sameNamingConflictView(expectedConflicts, canonicalActual)) {
                return mismatch(canonicalActual, source);
            }
            const targetLocation = await pathAndReachability(
                targetNodeId,
                knownStates,
                "target"
            );
            if (
                source.heads.length !== 1 ||
                target.heads.length !== 1 ||
                source.conflicted ||
                target.conflicted ||
                !sourceLocation.reachable ||
                !targetLocation.reachable
            ) {
                throw new SharedFsError(
                    "EINVAL",
                    "merge-directory requires reachable directory claimants with one settled naming head each; resolve multi-head or unreachable conflicts first"
                );
            }
            if (
                source.winner.deleted ||
                target.winner.deleted ||
                duplicate?.nodeId !== targetNodeId ||
                !duplicate.shadowed.includes(sourceNodeId) ||
                source.winner.parentId !== target.winner.parentId ||
                source.winner.name !== target.winner.name
            ) {
                return mismatch(canonicalActual, source);
            }
            return { actualConflicts: canonicalActual, source, target };
        };
        const readChildren = async (sourceHeads: NamingLike[]) => {
            const rows = await boundedParentRows(
                sourceNodeId,
                "source direct-child scan"
            );
            const candidateNodeIds = [
                ...new Set(rows.map((row) => row.nodeId)),
            ].sort(compareIds);
            if (candidateNodeIds.length > DIRECTORY_MERGE_MAX_CANDIDATE_NODES) {
                throw new SharedFsError(
                    "EINVAL",
                    `merge-directory candidate cap (${DIRECTORY_MERGE_MAX_CANDIDATE_NODES}) exceeded; move the shadowed directory to a recovery path and merge it in smaller operator-controlled batches`
                );
            }
            const states = await boundedNamingStates(
                candidateNodeIds,
                "source direct-child histories"
            );
            for (const state of states.values()) {
                const hasCurrentSourceHead = state.heads.some(
                    (head) => head.parentId === sourceNodeId
                );
                if (
                    hasCurrentSourceHead &&
                    (state.heads.length !== 1 || state.conflicted)
                ) {
                    throw new SharedFsError(
                        "EINVAL",
                        `merge-directory child ${state.nodeId} has multiple naming heads; resolve it before merging the parent directory`
                    );
                }
            }
            const live = [...states.values()]
                .filter(
                    (state) =>
                        !state.winner.deleted &&
                        state.winner.parentId === sourceNodeId
                )
                .sort((left, right) => compareIds(left.nodeId, right.nodeId));
            if (live.length > DIRECTORY_MERGE_MAX_LIVE_CHILDREN) {
                throw new SharedFsError(
                    "EINVAL",
                    `merge-directory live-child cap (${DIRECTORY_MERGE_MAX_LIVE_CHILDREN}) exceeded; move the shadowed directory to a recovery path and merge it in smaller operator-controlled batches`
                );
            }
            for (const state of live) {
                if (
                    state.nodeId === sourceNodeId ||
                    state.nodeId === targetNodeId
                ) {
                    throw new SharedFsError(
                        "EINVAL",
                        "merge-directory rejected a cyclic direct-child topology"
                    );
                }
                if (state.heads.length !== 1 || state.conflicted) {
                    throw new SharedFsError(
                        "EINVAL",
                        `merge-directory child ${state.nodeId} has multiple naming heads; resolve it before merging the parent directory`
                    );
                }
            }
            const parentRefs =
                sourceHeads.length +
                live.reduce((total, state) => total + state.heads.length, 0);
            if (parentRefs > DIRECTORY_MERGE_MAX_PARENT_REFS) {
                throw new SharedFsError(
                    "EINVAL",
                    `merge-directory causal-reference cap (${DIRECTORY_MERGE_MAX_PARENT_REFS}) exceeded; resolve child naming heads before retrying`
                );
            }
            const fingerprint = JSON.stringify(
                live.map((state) => ({
                    nodeId: state.nodeId,
                    heads: state.heads
                        .map((head) => ({
                            id: head.id,
                            parentId: head.parentId,
                            name: head.name,
                            deleted: head.deleted,
                            causalDepth: String(head.causalDepth),
                        }))
                        .sort((left, right) => compareIds(left.id, right.id)),
                }))
            );
            return { live, fingerprint };
        };

        const initial = await readTopology();
        const observedChildren = await readChildren(initial.source.heads);

        // Re-read the physical child set, then make the exact conflict/head
        // check the final awaited planning read. The local namespace fence
        // excludes local mutations; a remote arrival after this point remains
        // a normal multi-head/unreachable conflict.
        const fencedChildren = await readChildren(initial.source.heads);
        if (observedChildren.fingerprint !== fencedChildren.fingerprint) {
            mismatch(initial.actualConflicts, initial.source);
        }
        const fenced = await readTopology();

        if (
            !this.mountNamespaceFenceActive ||
            this.localNamingFenceEpoch !== namespaceEpoch
        ) {
            throw new SharedFsError(
                "EAGAIN",
                "merge-directory lost its local namespace fence before planning; inspect conflicts and retry"
            );
        }
        for (const state of [...fencedChildren.live, fenced.source]) {
            this.assertStoredName(state.winner.name);
        }

        const metadata = this.signedMetadata();
        const moves = fencedChildren.live.map(
            (child) =>
                new NamingEvent({
                    id: createId("naming"),
                    nodeId: child.nodeId,
                    parentId: targetNodeId,
                    name: child.winner.name,
                    causalDepth: maxDepth(child.heads),
                    parentNamingIds: child.heads.map((head) => head.id),
                    createdAt: metadata.timestamp,
                    authorKey: metadata.authorKey,
                    machineLabel: metadata.machineLabel,
                })
        );
        const sourceTombstone = new NamingEvent({
            id: createId("naming"),
            nodeId: sourceNodeId,
            parentId: fenced.source.winner.parentId,
            name: fenced.source.winner.name,
            deleted: true,
            causalDepth: maxDepth(fenced.source.heads),
            parentNamingIds: fenced.source.heads.map((head) => head.id),
            createdAt: metadata.timestamp,
            authorKey: metadata.authorKey,
            machineLabel: metadata.machineLabel,
        });
        // The source tombstone is last in the one locally planned append
        // batch. These entries are independent: a remote may ingest the
        // tombstone before one or more child moves, which is why this API is
        // explicitly an observed-view repair rather than a global transaction.
        const events = [...moves, sourceTombstone];
        this.throwIfForegroundMutationInactive(context);
        if (
            !this.mountNamespaceFenceActive ||
            this.localNamingFenceEpoch !== namespaceEpoch
        ) {
            throw new SharedFsError(
                "EAGAIN",
                "merge-directory lost its local namespace fence before publication; inspect conflicts and retry"
            );
        }
        await this.entries.putMany(events, { unique: true });
        for (const event of events) this.cacheLocalWrite(event);
        return {
            type: "directory-merged",
            sourceNodeId,
            targetNodeId,
            movedNodeIds: moves.map((event) => event.nodeId),
            eventIds: events.map((event) => event.id),
        };
    }

    private async resolveNamingConflictInner(
        nodeId: string,
        action: Exclude<ResolveNamingAction, { type: "merge-directory" }>,
        options: ResolveNamingConflictOptions,
        namespaceEpoch: number,
        context: ForegroundMutationContext
    ) {
        let deleteContentHeadIds: string[] | undefined;
        let restoreContentSnapshot:
            | { heads: FileVersion[]; visible: FileVersion }
            | undefined;
        if (nodeKindOf(nodeId) === "file") {
            if (action.type === "delete") {
                deleteContentHeadIds = (await this.headsForNode(nodeId))
                    .map((head) => head.id)
                    .sort(compareIds);
            } else if (action.type === "restore") {
                const documents = await this.versionDocumentsForNode(nodeId);
                if (documents.length === 0) {
                    // Never produce a contentless ghost: if every version of
                    // this node has been reclaimed, say so before publishing
                    // the naming assertion.
                    throw new SharedFsError(
                        "ENOENT",
                        "no recoverable content survives for this node"
                    );
                }
                const heads = this.contentHeads(documents);
                const visible = heads[0];
                if (!(visible instanceof FileVersion)) {
                    throw new SharedFsError(
                        "EIO",
                        "restored node's winning version document is unavailable"
                    );
                }
                restoreContentSnapshot = { heads, visible };
            }
        }
        // Content is deliberately snapshotted before this final topology
        // check. A head visible by the check changes delete-vs-edit topology
        // and rejects a stale action; a head arriving afterwards is never
        // added to the delete acknowledgement or restore parents and remains
        // concurrent/recoverable.
        const actualConflicts = options.expectedConflicts
            ? canonicalNamingConflictView(
                  (await this.namingConflicts()).filter((conflict) =>
                      namingConflictInvolvesNode(conflict, nodeId)
                  )
              )
            : undefined;
        const state = await this.namingStateForNode(nodeId);
        if (!state) {
            throw new SharedFsError("ENOENT", `Unknown node: ${nodeId}`);
        }
        if (options.expectedConflicts !== undefined) {
            const expectedEventIds = new Set(
                options.expectedConflicts.flatMap(
                    (conflict) => conflict.eventIds
                )
            );
            const actualHeadEventIds = state.heads
                .map((head) => head.id)
                .sort(compareIds);
            if (
                !sameNamingConflictView(
                    options.expectedConflicts,
                    actualConflicts ?? []
                ) ||
                actualHeadEventIds.some((id) => !expectedEventIds.has(id))
            ) {
                throw new SharedFsExpectedNamingConflictMismatchError(
                    nodeId,
                    options.expectedConflicts,
                    actualConflicts ?? [],
                    actualHeadEventIds
                );
            }
        }
        let payload: {
            parentId: string;
            name: string;
            deleted: boolean;
            observedContentHeads?: string[];
        };
        switch (action.type) {
            case "keep": {
                payload = {
                    parentId: state.winner.parentId,
                    name: state.winner.name,
                    deleted: state.winner.deleted,
                };
                break;
            }
            case "restore": {
                payload = {
                    parentId: state.winner.parentId,
                    name: state.winner.name,
                    deleted: false,
                };
                break;
            }
            case "delete": {
                payload = {
                    parentId: state.winner.parentId,
                    name: state.winner.name,
                    deleted: true,
                    observedContentHeads: deleteContentHeadIds ?? [],
                };
                break;
            }
            case "move": {
                const toPath = normalizeFsPath(action.to);
                this.assertWritableName(basename(toPath), nodeKindOf(nodeId));
                const parentId = await this.resolveParent(toPath);
                if (
                    nodeKindOf(nodeId) === "directory" &&
                    (parentId === nodeId ||
                        (await this.isWithinSubtree(parentId, nodeId)))
                ) {
                    throw new SharedFsError(
                        "EINVAL",
                        `Cannot move a directory into its own subtree: ${toPath}`
                    );
                }
                payload = {
                    parentId,
                    name: basename(toPath),
                    deleted: false,
                };
                break;
            }
        }
        let settled =
            state.heads.length === 1 &&
            state.winner.parentId === payload.parentId &&
            state.winner.name === payload.name &&
            state.winner.deleted === payload.deleted;
        if (
            settled &&
            action.type === "delete" &&
            nodeKindOf(nodeId) === "file"
        ) {
            const winner = await this.getDocument<SharedFsEntry>(
                state.winner.id
            );
            const alreadyObserved =
                winner instanceof NamingEvent
                    ? new Set(winner.observedContentHeads)
                    : new Set<string>();
            settled = (payload.observedContentHeads ?? []).every((id) =>
                alreadyObserved.has(id)
            );
        }
        if (settled) {
            return;
        }
        await this.appendNamingEvent({
            nodeId,
            parentId: payload.parentId,
            name: payload.name,
            deleted: payload.deleted,
            parentHeads: state.heads,
            observedContentHeads: payload.observedContentHeads,
            expectedNamespaceEpoch: namespaceEpoch,
            enterCriticalTail: () =>
                this.enterForegroundMutationCriticalTail(context),
        });
        if (action.type === "restore" && nodeKindOf(nodeId) === "file") {
            // A restore must carry content: append a resolution version
            // re-referencing the visible head and re-put/touch its chunks,
            // so the restored file is race-proof against a concurrent chunk
            // sweep exactly like a fresh edit is.
            const { heads, visible } = restoreContentSnapshot!;
            {
                const chunkDocs: FileChunk[] = [];
                for (const chunkId of new Set(visible.chunkIds)) {
                    const chunk = await this.getDocument<FileChunk>(chunkId);
                    if (chunk instanceof FileChunk) {
                        chunkDocs.push(chunk);
                    }
                }
                await this.touchChunks(chunkDocs, "off");
                // The metadata the file showed, merged as in headMeta.
                const resolution = this.copyVersion(
                    visible,
                    heads,
                    (await this.headMeta(heads)) ?? visible,
                    true
                );
                await this.entries.put(resolution, { unique: true });
                this.cacheLocalWrite(resolution);
            }
        }
    }

    // ------------------------------------------------------------------
    // Cold-start bootstrap
    // ------------------------------------------------------------------

    private assertWriteReady(operation: string) {
        if (!this.writesReady || this.writeReadinessLifecycleBlocked) {
            throw new SharedFsWritePendingError(operation, this.bootstrapPhase);
        }
    }

    private assertSafeMaintenanceReady(operation: string) {
        this.assertWriteReady(operation);
        if (this.partialWriteOverride) {
            throw new SharedFsError(
                "EAGAIN",
                `${operation} requires proven full-replica write readiness; allowPartialWrites permits namespace recovery writes only`
            );
        }
    }

    private currentMaintenanceContext(operation: string): MaintenanceContext {
        const controller = this.maintenanceAbortController;
        if (controller?.signal.aborted) {
            throw (
                controller.signal.reason ??
                new SharedFsError(
                    "ECLOSED",
                    operation + " was interrupted by filesystem close"
                )
            );
        }
        if (!controller || this.writeReadinessLifecycleBlocked) {
            throw new SharedFsError(
                "ECLOSED",
                operation + " cannot run outside an open filesystem lifecycle"
            );
        }
        return {
            generation: this.openGeneration,
            signal: controller.signal,
        };
    }

    private maintenanceContextIfActive(): MaintenanceContext | undefined {
        const controller = this.maintenanceAbortController;
        if (
            !controller ||
            controller.signal.aborted ||
            this.writeReadinessLifecycleBlocked
        ) {
            return undefined;
        }
        return {
            generation: this.openGeneration,
            signal: controller.signal,
        };
    }

    private maintenanceContextActive(context: MaintenanceContext): boolean {
        return (
            !context.signal.aborted &&
            !this.writeReadinessLifecycleBlocked &&
            context.generation === this.openGeneration &&
            this.maintenanceAbortController?.signal === context.signal
        );
    }

    private throwIfMaintenanceInactive(context: MaintenanceContext) {
        if (this.maintenanceContextActive(context)) {
            return;
        }
        throw (
            context.signal.reason ??
            new SharedFsError(
                "ECLOSED",
                "filesystem lifecycle ended while maintenance was running"
            )
        );
    }

    /** Enroll before the first await so close/reopen can deterministically join. */
    private trackMaintenanceTask<T>(task: Promise<T>): Promise<T> {
        this.maintenanceTasks ??= new Set();
        this.maintenanceTasks.add(task);
        void task.then(
            () => this.maintenanceTasks.delete(task),
            () => this.maintenanceTasks.delete(task)
        );
        return task;
    }

    /**
     * Hold the instance-local snapshot block-store fence for one whole
     * publisher or reaper operation. Callers that also touch the segment
     * ledger must acquire this chain first and the ledger chain second.
     */
    private queueSnapshotBlockStoreTask<T>(task: () => Promise<T>): Promise<T> {
        this.snapshotBlockStoreChain ??= Promise.resolve();
        const run = this.snapshotBlockStoreChain.then(task);
        this.snapshotBlockStoreChain = run.then(
            () => undefined,
            () => undefined
        );
        return this.trackMaintenanceTask(run);
    }

    private async drainMaintenanceTasks(): Promise<void> {
        this.maintenanceTasks ??= new Set();
        this.snapshotBlockStoreChain ??= Promise.resolve();
        this.segmentLedgerChain ??= Promise.resolve();
        for (;;) {
            const tasks = [...this.maintenanceTasks];
            const blockStore = this.snapshotBlockStoreChain;
            const ledger = this.segmentLedgerChain;
            await Promise.allSettled([...tasks, blockStore, ledger]);
            if (
                this.maintenanceTasks.size === 0 &&
                blockStore === this.snapshotBlockStoreChain &&
                ledger === this.segmentLedgerChain
            ) {
                return;
            }
        }
    }

    private foregroundMutationContextActive(
        context: ForegroundMutationContext
    ): boolean {
        return (
            context.generation === this.openGeneration &&
            context.owner === this.foregroundMutationTasks &&
            (context.criticalTailEntered ||
                !this.writeReadinessLifecycleBlocked)
        );
    }

    private throwIfForegroundMutationInactive(
        context: ForegroundMutationContext
    ) {
        if (this.foregroundMutationContextActive(context)) return;
        throw new SharedFsError(
            "ECLOSED",
            "filesystem lifecycle ended while an admitted mutation was running"
        );
    }

    /** Enroll the operation's deferred lease immediately before publication. */
    private enterForegroundMutationCriticalTail(
        context: ForegroundMutationContext
    ) {
        if (context.criticalTailEntered) return;
        this.throwIfForegroundMutationInactive(context);
        context.criticalTailEntered = true;
        context.owner.add(context.criticalTail);
    }

    /**
     * Acquire synchronously at a public mutation boundary. The captured set
     * is intentional: cleanup from an older open must never delete ownership
     * from the fresh set installed by a later open.
     */
    private runForegroundMutation<T>(
        operation: string,
        mutation: (context: ForegroundMutationContext) => Promise<T>
    ): Promise<T> {
        const admission = this.currentMaintenanceContext(operation);
        const owner = (this.foregroundMutationTasks ??= new Set());
        let settleCriticalTail!: () => void;
        const criticalTail = new Promise<void>((resolve) => {
            settleCriticalTail = resolve;
        });
        const context: ForegroundMutationContext = {
            generation: admission.generation,
            owner,
            criticalTail,
            settleCriticalTail,
            criticalTailEntered: false,
        };
        let task: Promise<T>;
        try {
            task = mutation(context);
        } catch (error) {
            if (context.criticalTailEntered) {
                owner.delete(criticalTail);
                settleCriticalTail();
            }
            throw error;
        }
        const settled = () => {
            if (context.criticalTailEntered) {
                owner.delete(criticalTail);
                settleCriticalTail();
            }
        };
        void task.then(settled, settled);
        return task;
    }

    private async drainForegroundMutationTasks(): Promise<void> {
        this.foregroundMutationTasks ??= new Set();
        for (;;) {
            const tasks = [...this.foregroundMutationTasks];
            if (tasks.length === 0) return;
            await Promise.allSettled(tasks);
        }
    }

    /**
     * Join every owner admitted before beginLifecycleRequest fenced the old
     * lifecycle. This is shared by close and reopen so neither path can reset
     * counters/chains while their old-generation finally blocks are pending.
     */
    private async drainAdmittedMutationWork(): Promise<void> {
        this.mountNamespaceMutationChain ??= Promise.resolve();
        this.writeBatchChain ??= Promise.resolve();
        this.guardIngestTasks ??= new Set();
        this.pendingGuardVersions ??= new Map();
        this.pendingGuardNaming ??= new Map();
        this.ordinaryNamingAppendsInFlight ??= 0;
        this.ordinaryNamingDrainWaiters ??= [];

        await this.drainForegroundMutationTasks();
        await this.mountNamespaceMutationChain.catch(() => {});
        await this.writeBatchChain.catch(() => {});

        // No new guard work is accepted after lifecycle admission closes.
        // Join both ingest and flush generations; an interrupted naming flush
        // requeues its private batch so the required close-time flush below
        // can durably finish it.
        for (;;) {
            const ingest = [...this.guardIngestTasks];
            if (ingest.length > 0) {
                await Promise.allSettled(ingest);
            }
            const flush = this.guardFlushPromise;
            if (flush) await flush.catch(() => {});
            if (this.guardIngestTasks.size === 0 && !this.guardFlushPromise) {
                break;
            }
        }
        if (this.guardFlushTimer) {
            clearTimeout(this.guardFlushTimer);
            this.guardFlushTimer = undefined;
        }
        if (this.ordinaryNamingAppendsInFlight > 0) {
            await new Promise<void>((resolve) =>
                this.ordinaryNamingDrainWaiters.push(resolve)
            );
        }
        if (
            this.pendingGuardVersions.size > 0 ||
            this.pendingGuardNaming.size > 0
        ) {
            await this.startGuardFlush(true);
        }
        if (
            this.pendingGuardVersions.size > 0 ||
            this.pendingGuardNaming.size > 0
        ) {
            // Do not reset away safety work this replica still owns. A failed
            // close remains retryable and a queued open is rejected by the
            // lifecycle transition chain.
            throw new SharedFsError(
                "EIO",
                "filesystem resurrection guard could not finish required safety work before lifecycle transition"
            );
        }
    }

    private async maintenanceDelay(
        delayMs: number,
        context: MaintenanceContext
    ): Promise<void> {
        this.throwIfMaintenanceInactive(context);
        await new Promise<void>((resolve, reject) => {
            const cleanup = () => {
                clearTimeout(timer);
                context.signal.removeEventListener("abort", onAbort);
            };
            const onAbort = () => {
                cleanup();
                reject(
                    context.signal.reason ??
                        new SharedFsError(
                            "ECLOSED",
                            "filesystem closed during maintenance delay"
                        )
                );
            };
            const timer = setTimeout(
                () => {
                    cleanup();
                    resolve();
                },
                Math.max(0, delayMs)
            );
            (timer as any)?.unref?.();
            context.signal.addEventListener("abort", onAbort, { once: true });
            if (context.signal.aborted) onAbort();
        });
        this.throwIfMaintenanceInactive(context);
    }

    /**
     * Whether an unchanged save over `heads` (every head holds the saved
     * bytes and the file shows the saved metadata) mints nothing: only when
     * this replica already wrote these bytes, as one of the heads or as a
     * version the heads copy: through each recorded copy, its stored parents
     * holding the same bytes, down to versions that are not copies. A change
     * it has not received was then made either concurrently with that write
     * (already a conflict) or after seeing it (a three-way merge in which
     * this save changed nothing). Otherwise the save is recorded as a copy
     * (see writeFile), so a change made elsewhere that this replica has not
     * received becomes a listed conflict instead of silently winning. The
     * copy chain makes repeated saves free for every replica that took part,
     * including replicas taking turns: at most one copy per replica while
     * GC keeps it. The walk stops at the first version this replica wrote,
     * so it passes only the copies other replicas recorded since this
     * replica's own; every copy lists the version its run repeats (see
     * copyParentIds), so that one is a step from any copy of the run. A
     * native-mount save of these bytes publishes unless its mtime is the
     * one the file shows. writeFile records it as a copy when the mtime
     * came from a write (mtimeFromWrite), whoever wrote the bytes; when a
     * utimens set it, as a touch over bytes this replica authored (wroteAny
     * with `authored`), else as a copy.
     *
     * "This replica" is the signing key plus the machine label, so two
     * machines sharing one writer key (or a cloned store directory) count
     * as two replicas while their labels differ; the CLI labels by host
     * name. A changed key or label only costs one recorded copy per file.
     */
    private async unchangedSaveIsNoOp(
        nodeId: string,
        heads: VersionLike[]
    ): Promise<boolean> {
        if (this.wroteAny(heads)) {
            return true;
        }
        const copies = heads.filter(isRecordedCopy);
        if (copies.length === 0) {
            return false;
        }
        const rowOf = await this.versionRowLookup(nodeId);
        const seen = new Set(heads.map((head) => head.id));
        for (let copy = copies.pop(); copy; copy = copies.pop()) {
            for (const id of copy.parentVersionIds) {
                const parent = rowOf(id);
                if (
                    seen.has(id) ||
                    !parent ||
                    parent.contentHash !== copy.contentHash
                ) {
                    continue;
                }
                if (this.wroteAny([parent])) {
                    return true;
                }
                seen.add(id);
                if (isRecordedCopy(parent)) {
                    copies.push(parent);
                }
            }
        }
        return false;
    }

    /**
     * Whether this replica (its signing key and machine label) wrote one of
     * `versions`. With `authored`, its recorded copies do not count: a copy
     * repeats another version's bytes.
     */
    private wroteAny(versions: VersionLike[], authored = false) {
        const authorKey = this.authorKey();
        return versions.some(
            (version) =>
                version.authorKey === authorKey &&
                version.machineLabel === this.machineLabel &&
                !(authored && isRecordedCopy(version))
        );
    }

    /**
     * `versions` and, for each recorded copy among them, its stored parents
     * holding the same bytes: the version the copy repeats (every copy lists
     * it, see copyParentIds) and the versions it was saved over. One step,
     * so the cost does not grow with a run of copies.
     */
    private async copiedVersions(
        nodeId: string,
        versions: VersionLike[]
    ): Promise<VersionLike[]> {
        const copies = versions.filter(isRecordedCopy);
        if (copies.length === 0) {
            return versions;
        }
        const rowOf = await this.versionRowLookup(nodeId);
        const chain = new Map(versions.map((version) => [version.id, version]));
        for (const copy of copies) {
            for (const id of copy.parentVersionIds) {
                const parent = rowOf(id);
                if (
                    parent &&
                    !chain.has(id) &&
                    parent.contentHash === copy.contentHash
                ) {
                    chain.set(id, parent);
                }
            }
        }
        return [...chain.values()];
    }

    /**
     * The stored version rows of a file node by id (read view): the cached
     * rows when present, so a lookup does not copy every row of the node.
     */
    private async versionRowLookup(
        nodeId: string
    ): Promise<(id: string) => VersionLike | undefined> {
        const cached = this.versionRowCache.get(nodeId);
        if (!cached) {
            const rows = await this.versionRowsFor(nodeId);
            return (id) => rows.get(id);
        }
        const overlay =
            this.bootstrapPhase === "overlay-active"
                ? this.overlayVersions.get(nodeId)
                : undefined;
        return (id) => cached.get(id) ?? overlay?.get(id);
    }

    private serializeWriteReadinessTransition<T>(
        transition: () => Promise<T>
    ): Promise<T> {
        this.writeReadinessTransitionChain ??= Promise.resolve();
        const run = this.writeReadinessTransitionChain.then(transition);
        this.writeReadinessTransitionChain = run.then(
            () => undefined,
            () => undefined
        );
        return run;
    }

    /**
     * The decision (design 4.8): inside the serialized readiness
     * transition, the predicate and its proof are read at one synchronous
     * point, then committed. Called by the coordinator after a satisfied
     * evaluation; a rejection (the sidecar write failed) leaves J gated
     * and the next trigger retries (M9).
     */
    private markWriteReady(generation: number): Promise<void> {
        return this.serializeWriteReadinessTransition(async () => {
            if (
                this.writeReadinessLifecycleBlocked ||
                generation !== this.openGeneration ||
                !this.writeReadinessRequired ||
                this.writesReady
            ) {
                return;
            }
            // Design 2.2(2), "at the moment of the decision": the predicate
            // (phase clause included) and the proof of the same records.
            const proof = this.readinessRuntime?.proofIfSatisfied();
            if (!proof) {
                return;
            }
            await this.commitWriteReady(generation, "reconciled", proof);
        });
    }

    /**
     * The flip to writable, inside the serialized readiness transition and
     * after its decision: the sidecar records `source` (and the decision's
     * proof, with its `hlcProved`) durably first, then memory, Guard D,
     * telemetry, the readiness runtime (its coordinator finishes and READY
     * notices go out, carrying the new provenance), the `write:ready` event
     * and the waiters. markWriteReady() and assumeComplete() share it;
     * neither runs under allowPartialWrites, so the view is proven. An
     * unverified posture ends here too (endUnverifiedPosture): the same
     * sidecar write clears its marker. One the quiescence checker already
     * ended (`converged`, unverified) moves to `off` as well.
     *
     * `keepProof` (M2, the requireFreshOnReopen flip of a warm open, with
     * the source it persisted, `creator` included): `proof` and
     * `hlcProved` stay out of the patch, so the sidecar keeps the proof
     * that made the open warm instead of losing it to `proof: null`.
     */
    private async commitWriteReady(
        generation: number,
        source: WriteReadinessSource,
        proof?: Proof,
        options: { keepProof?: boolean } = {}
    ) {
        const drops = this.dropRequests;
        await this.writeBootstrapState(
            {
                writeReady: true,
                writeReadySource: source,
                bootstrap: null,
                ...(options.keepProof
                    ? {}
                    : {
                          proof: proof ?? null,
                          ...(proof ? { hlcProved: hlcProvedOf(proof) } : {}),
                      }),
            },
            generation,
            true
        );
        if (this.dropRequests !== drops) {
            // drop() began while the sidecar write ran: the store goes, so
            // the flip never happens, and drop() then writes the gate.
            // drop() already failed the waiters with ECLOSED.
            return;
        }
        // open()/close() block and drain this entire transition before
        // changing generations. Keeping the memory update in the same
        // serialization slot also keeps the on-disk and status()
        // provenance from diverging.
        this.writesReady = true;
        this.writeReadinessRequired = false;
        this.viewProven = true;
        this.setGuardArmed(true);
        this.writeReadinessSource = source;
        if (this.bootstrapPhase === "unverified") {
            // Before the READY notices, so they carry phase `off`.
            this.endUnverifiedPosture();
        } else if (
            this.bootstrapPhase === "converged" &&
            !this.bootstrapVerified
        ) {
            // The quiescence checker ended the posture before this commit
            // (until PR-6 deletes it) and ran its end actions; the proven
            // open lands in `off` all the same.
            this.setBootstrapPhase("off");
        }
        this.emitWriteReadyOnce(source, () => {
            if (proof) {
                return {
                    contained: new Set(proof.contained.map(({ peer }) => peer))
                        .size,
                    excluded: proof.excluded.length,
                    gaps: proof.gaps.length,
                };
            }
            // A warm open's flip counts its freshness check.
            const readiness =
                this.readinessStatus() ??
                this.readinessRuntime?.freshnessStatus();
            return {
                contained: readiness?.contained.length ?? 0,
                excluded: readiness?.excluded.length ?? 0,
                gaps: readiness?.gaps.length ?? 0,
            };
        });
        this.readinessRuntime?.markReady();
        this.dispatchWriteReadyOnce();
        const waiters = this.writeReadinessWaiters.splice(0);
        for (const waiter of waiters) {
            waiter.resolve();
        }
        this.reportWritersUnheard();
    }

    /**
     * Ends the unverified posture on this open's write readiness (a join's
     * proof or assumeComplete()), from commitWriteReady after its sidecar
     * write, in the same serialized slot. The proof covers the store and
     * never an overlay, and the posture holds none, so the open lands in
     * `off`, as a plain join that reconciled: it may publish snapshots and
     * certify disposal like one. A crash before that write leaves the
     * marker, and the next open is gated again. Then the quiescence path's
     * end actions; `bootstrap:converged` goes out after the phase change,
     * because the ignore policy reads the phase in its listener.
     */
    private endUnverifiedPosture() {
        if (this.quiescenceTimer) {
            clearInterval(this.quiescenceTimer);
            this.quiescenceTimer = undefined;
        }
        this.setBootstrapPhase("off");
        this.events.dispatchEvent(
            new CustomEvent("bootstrap:converged", {
                detail: { verified: false },
            })
        );
        this.resolveBootstrapWaiters({ verified: false });
        this.watchHub?.resyncAll("overlay-timeout", "bootstrap:end");
        this.emitNamespaceReset();
        this.changesetHub?.overlayRetired();
    }

    /**
     * Starts this fresh full address-open's readiness join (design 4.7-4.9):
     * the coordinator asks every visible peer for its set and decides
     * through markWriteReady() when design 4.8's predicate holds. No timer,
     * no poll: every trigger is an event (design 4.9), a phase change and
     * the bootstrap decision included (setBootstrapPhase,
     * settleWriteReadinessDecision). Never on a warm open, which a
     * requireFreshOnReopen open leaves gated: its freshness check holds the
     * coordinator slot and has no donor clause, so two such peers never
     * wait for each other (startReadinessFreshness).
     */
    private startReadinessJoin(generation: number, hlcProved: bigint) {
        if (
            generation !== this.openGeneration ||
            !this.writeReadinessRequired ||
            this.readinessWarmOpen
        ) {
            return;
        }
        this.readinessRuntime?.startJoin({
            ...this.readinessCoordinatorPorts(generation),
            hlcProved,
            phaseSettled: () => this.readinessPhaseSettled(),
            onComplete: () => this.onReadinessComplete(generation),
            // Looked up at call time, so a test can hold the decision
            // (readiness-flip-hold.ts) without touching this closure.
            onSatisfied: () => this.markWriteReady(generation),
            onSession: (record) => {
                if (generation === this.openGeneration) {
                    this.emitReadinessSession(record);
                }
            },
            requestTimeoutMs: this.readinessRequestTimeoutMs,
            onProgress: (changed) => {
                if (generation === this.openGeneration) {
                    this.onReadinessProgress(changed);
                }
            },
        });
    }

    /**
     * The transport of this open's readiness coordinator (a join or a
     * freshness check) and, in an access-controlled store, its trust port:
     * it reads this open's trust graph, and once the open is gone it
     * rejects, which gates (a join) or keeps the check from holding.
     */
    private readinessCoordinatorPorts(generation: number) {
        return {
            transport: () =>
                new PeerbitTransport(this.node, {
                    topic: this.readiness.topic,
                    log: this.entries.log,
                }),
            ...(this.trustGraph
                ? {
                      trust: {
                          isTrusted: async (key: PublicSignKey) => {
                              const trustGraph = this.trustGraph;
                              if (
                                  !trustGraph ||
                                  generation !== this.openGeneration
                              ) {
                                  throw new Error(
                                      "readiness: this open's trust graph is gone"
                                  );
                              }
                              return trustGraph.isTrusted(key);
                          },
                      },
                  }
                : {}),
        };
    }

    /**
     * Starts this warm full-replica open's freshness check (M2, README
     * "Warm freshness"): the join's coordinator in its freshness purpose,
     * with the sidecar's `hlcProved`, so the same sessions, pull queue,
     * explainer, trust-first rule and departure decide whether this reopen
     * contains every peer it sees. No donor clause, no phase clause, no
     * timer; once it held, only a late peer is asked (PR-5a). `start`:
     * the CLI's one-shot commands wait for a peer to ask (O15);
     * requireFreshOnReopen starts at once whatever the default.
     */
    private startReadinessFreshness(
        generation: number,
        warm: {
            hlcProved: bigint;
            source: WriteReadinessSource;
            start?: FreshnessStart;
        }
    ) {
        if (
            generation !== this.openGeneration ||
            !this.readinessWarmOpen ||
            this.partialWriteOverride
        ) {
            return;
        }
        const start: FreshnessStart | undefined = this.requireFreshOnReopen
            ? "eager"
            : warm.start === "eager" || warm.start === "on-demand"
              ? warm.start
              : undefined;
        this.readinessRuntime?.startFreshness({
            ...this.readinessCoordinatorPorts(generation),
            hlcProved: warm.hlcProved,
            requestTimeoutMs: this.readinessRequestTimeoutMs,
            ...(start ? { start } : {}),
            onFresh: () => this.onReadinessFresh(generation, warm),
            onProgress: () => {
                if (generation === this.openGeneration) {
                    this.noteFreshnessChange();
                }
            },
        });
        // A fault (no readiness state, scope or transport) shows at once.
        this.noteFreshnessChange();
    }

    /**
     * The freshness check held (the runtime asks after a satisfied
     * evaluation), in the serialized readiness transition. The label
     * first (`noteFresh`, which reads the predicate again), so every
     * notice from here on carries `warm-fresh` (the flip's READY notices
     * included) and `write:ready` reads `fresh`; under requireFreshOnReopen
     * then the flip, with the persisted source and proof kept, the only
     * step that can reject (the label goes and the next readiness event
     * retries); then the runtime's WARM_FRESH notices, `freshness:change`
     * and telemetry; last a best-effort `hlcProved` patch, the next check's
     * gap estimate, only forward (a check that contained only older peers
     * keeps the newer hint), never retried and never waited for. `proof`,
     * `writeReady` and the source stay as they are. A label after a wake
     * (PR-5a) never gates writes again: only the label moved.
     */
    private onReadinessFresh(
        generation: number,
        warm: { hlcProved: bigint; source: WriteReadinessSource }
    ): Promise<void> {
        return this.serializeWriteReadinessTransition(async () => {
            const runtime = this.readinessRuntime;
            if (
                this.writeReadinessLifecycleBlocked ||
                generation !== this.openGeneration ||
                !runtime?.noteFresh()
            ) {
                return;
            }
            if (!this.writesReady && this.writeReadinessRequired) {
                try {
                    await this.commitWriteReady(
                        generation,
                        warm.source,
                        undefined,
                        {
                            keepProof: true,
                        }
                    );
                } catch (error) {
                    runtime.withdrawFresh();
                    throw error;
                }
            }
            const hlcProved = runtime.freshnessHlcProved();
            runtime.markFresh();
            this.noteFreshnessChange(true);
            if (hlcProved !== undefined && hlcProved > warm.hlcProved) {
                void this.writeBootstrapState({ hlcProved }, generation).catch(
                    () => {}
                );
            }
        });
    }

    /**
     * `freshness:change` (detail: state, contained peers, `ms` once fresh)
     * and the `freshness` telemetry event, when the check's state differs
     * from the last one reported (`unchecked` before the first). Called at
     * the start, after each evaluation that changed a record, and at the
     * label (`atLabel`), which alone reports `fresh`: the state says so
     * before the flip, the event follows it. A read; never throws.
     */
    private noteFreshnessChange(atLabel = false) {
        let freshness: FreshnessStatus | undefined;
        try {
            freshness = this.readinessRuntime?.freshnessStatus();
        } catch {
            return;
        }
        if (
            !freshness ||
            freshness.state ===
                (this.readinessFreshnessReported ?? "unchecked") ||
            (freshness.state === "fresh" && !atLabel)
        ) {
            return;
        }
        this.readinessFreshnessReported = freshness.state;
        const { state, contained, excluded, gaps, unconfirmed, ms, requests } =
            freshness;
        if (this.bootstrapTelemetry) {
            this.emitBootstrapTelemetry({
                type: "freshness",
                atMs: this.bootstrapTelemetryElapsed(
                    this.bootstrapTelemetryNow!()
                ),
                state,
                contained: contained.length,
                excluded: excluded.length,
                gaps: gaps.length,
                unconfirmed: unconfirmed.length,
                ...(ms !== undefined ? { ms } : {}),
                requests,
            });
        }
        this.events.dispatchEvent(
            new CustomEvent("freshness:change", {
                detail: {
                    state,
                    contained: contained.length,
                    ...(ms !== undefined ? { ms } : {}),
                },
            })
        );
    }

    /**
     * The predicate's phase clause (design 4.8 line 2): this open's
     * bootstrap decision settled and the phase `off`, `converged` or
     * `unverified`. The proof covers the store, never an overlay, and the
     * unverified posture holds none (the overlay is dropped before the
     * phase changes), so the proof decides there and its commit ends the
     * posture. `fetching` and `overlay-active` still gate.
     */
    private readinessPhaseSettled() {
        return (
            this.writeReadinessDecisionSettled &&
            (this.bootstrapPhase === "off" ||
                this.bootstrapPhase === "converged" ||
                this.bootstrapPhase === "unverified")
        );
    }

    /**
     * Every bootstrap phase change after open()'s reset: a design 4.9
     * trigger (M8), so a joiner whose peers are accounted for turns ready
     * when its overlay retires or its bootstrap falls back, with no other
     * event. evaluate() is a coalesced microtask and never throws.
     */
    private setBootstrapPhase(phase: BootstrapPhase) {
        this.bootstrapPhase = phase;
        this.readinessRuntime?.evaluate();
    }

    /**
     * The bootstrap cut (M2 PR-2): the coordinator found every clause of the
     * predicate but the phase clause true, so every Required peer is
     * contained (or left, or excluded) with a qualified donor, and no
     * snapshot from those peers can add a row this replica lacks. While the
     * bootstrap is still `fetching` (no overlay was made visible: overlay
     * reads gate on `overlay-active`), end its discovery; startBootstrap
     * then falls back to a plain join, a phase change that lets the next
     * evaluation decide. Never after `overlay-active` (retirement keeps its
     * own tracking, O9) and never in mode "require", whose open awaits a
     * snapshot (O8; its join starts after the bootstrap in any case).
     * Called on every complete evaluation; idempotent.
     */
    private onReadinessComplete(generation: number) {
        if (
            generation !== this.openGeneration ||
            this.bootstrapCut ||
            this.bootstrapPhase !== "fetching" ||
            this.bootstrapConfig.mode === "require" ||
            !this.discoveryAbortController
        ) {
            return;
        }
        this.bootstrapCut = true;
        this.discoveryAbortController.abort();
    }

    /**
     * Publishes a background bootstrap decision and settles write readiness
     * when it finishes, either way.
     */
    private trackBootstrapDecision(
        run: Promise<void>,
        openGeneration: number,
        lifecycleRequestGeneration: number
    ) {
        this.bootstrapDecision = run;
        const settled = () =>
            this.settleWriteReadinessDecision(
                openGeneration,
                lifecycleRequestGeneration
            );
        void run.then(settled, settled);
    }

    /**
     * Records that this open's bootstrap decision settled and re-evaluates
     * the readiness predicate (the #403 hook; design 4.9).
     */
    private settleWriteReadinessDecision(
        openGeneration: number,
        lifecycleRequestGeneration: number
    ) {
        if (
            this.openGeneration !== openGeneration ||
            this.lifecycleRequestGeneration !== lifecycleRequestGeneration
        ) {
            return;
        }
        this.writeReadinessDecisionSettled = true;
        this.readinessRuntime?.evaluate();
        // The policy layer concludes nothing while the decision is
        // outstanding (bootstrapDecisionPending): its cue to look again.
        this.events.dispatchEvent(new CustomEvent("bootstrap:decided"));
    }

    /**
     * Whether this open's bootstrap decision is still outstanding. The phase
     * reads "off" from the open until the bootstrap starts fetching (after
     * its content probe), and again from a fallback until the decision
     * settles, so "off" alone does not mean the store is settled. The
     * policy layer reads it; settling dispatches bootstrap:decided.
     */
    get bootstrapDecisionPending(): boolean {
        return this.writeReadinessDecisionSettled === false;
    }

    private clearBootstrapTimers() {
        // Borsh bypasses field initializers on address-opened programs;
        // this also runs from open() before per-instance re-init.
        for (const timer of this.bootstrapTimers ?? []) {
            clearTimeout(timer);
        }
        this.bootstrapTimers = [];
        if (this.supersessionTimer) {
            clearInterval(this.supersessionTimer);
            this.supersessionTimer = undefined;
        }
        if (this.verifiedRetirementTimer) {
            clearTimeout(this.verifiedRetirementTimer);
            this.verifiedRetirementTimer = undefined;
        }
        if (this.quiescenceTimer) {
            clearInterval(this.quiescenceTimer);
            this.quiescenceTimer = undefined;
        }
        if (this.snapshotTimer) {
            clearInterval(this.snapshotTimer);
            this.snapshotTimer = undefined;
        }
        this.deferredSnapshotTick = undefined;
        if (this.gcTimer) {
            clearTimeout(this.gcTimer);
            this.gcTimer = undefined;
        }
        if (this.gcFollowUpTimer) {
            clearTimeout(this.gcFollowUpTimer);
            this.gcFollowUpTimer = undefined;
        }
    }

    async close(from?: any): Promise<boolean> {
        const requestGeneration = this.beginLifecycleRequest("close");
        this.lifecycleRequestedState = "closing";
        try {
            const closed = await this.enqueueLifecycleTransition(
                () => this.closeLifecycleTransition(from),
                false
            );
            if (this.lifecycleRequestGeneration === requestGeneration) {
                this.lifecycleRequestedState = "closed";
            }
            return closed;
        } catch (error) {
            if (this.lifecycleRequestGeneration === requestGeneration) {
                // Required safety work remains owned by this open. Only a
                // later close retry may proceed; direct open stays rejected.
                this.lifecycleRequestedState = "open";
            }
            throw error;
        }
    }

    /**
     * Program.drop ends the stores without close(): stop this open's
     * background work and release its readiness state here (lane sets on
     * the process-wide anchor host, the taps' listeners), as close() does
     * whatever Program.close returns. Readiness structures are never
     * persisted (the open removed the file), and the sidecar goes back to
     * the gate before the store goes: it vouched for rows this directory no
     * longer holds. A write-ready flip in flight when the drop begins never
     * flips, and the drop returns only after it and every queued sidecar
     * write landed.
     */
    async drop(from?: any): Promise<boolean> {
        // close()'s synchronous half: the readiness runtime blocks (its
        // coordinator and sessions stop, their timers cleared), readiness
        // waiters fail with ECLOSED, and the snapshot, gc and bootstrap
        // timers stop with their owners aborted.
        this.beginLifecycleRequest("close");
        // The block above stops new write-ready decisions, not one already
        // made: its flip sees this after its sidecar write and stops.
        this.dropRequests = (this.dropRequests ?? 0) + 1;
        const readinessRuntime = this.readinessRuntime;
        try {
            // As close() does: join that flip and every sidecar write queued
            // behind it, so none lands (or dispatches) after drop returned.
            this.writeReadinessTransitionChain ??= Promise.resolve();
            this.stateWriteChain ??= Promise.resolve();
            await this.writeReadinessTransitionChain;
            let pendingStateWrites: Promise<unknown>;
            do {
                pendingStateWrites = this.stateWriteChain;
                await pendingStateWrites;
            } while (pendingStateWrites !== this.stateWriteChain);
            if (!this.closed) {
                // Durable first, no hint kept; a failure fails the drop. A
                // closed program refuses it, or retries one that ran this.
                await this.writeBootstrapState(
                    {
                        writeReady: false,
                        writeReadySource: null,
                        proof: null,
                        hlcProved: null,
                    },
                    undefined,
                    true
                );
            }
            // The readiness pulls block() aborted must settle first: a log
            // refuses to drop while one of their commits runs.
            await readinessRuntime?.whenPullsSettled();
            return await super.drop(from);
        } finally {
            if (this.readinessRuntime === readinessRuntime) {
                this.readinessRuntime = undefined;
            }
            readinessRuntime?.disposeWithoutPersist();
        }
    }

    private async closeLifecycleTransition(from?: any): Promise<boolean> {
        // The public wrapper synchronously stopped admission and aborted
        // background work. The serialized transition now joins every owner
        // before closing stores or allowing a queued reopen to begin.
        const lifecycleError = new SharedFsError(
            "ECLOSED",
            "filesystem closed while background work was running"
        );
        const maintenanceAbortController = this.maintenanceAbortController;
        const bootstrapAbortController = this.bootstrapAbortController;
        bootstrapAbortController?.abort(lifecycleError);
        if (
            bootstrapAbortController &&
            (this.bootstrapPhase === "fetching" ||
                this.bootstrapPhase === "overlay-active")
        ) {
            this.emitBootstrapAbortedOnce(
                this.openGeneration,
                bootstrapAbortController.signal
            );
        }
        this.bootstrapAbortController = undefined;
        if (this.changeListener) {
            this.entries.events.removeEventListener(
                "change",
                this.changeListener
            );
            this.changeListener = undefined;
        }
        this.namespaceListeners?.clear();
        this.namespaceLookupQueue?.clear();
        this.clearBootstrapTimers();
        const readinessError = new SharedFsError(
            "ECLOSED",
            "filesystem closed while awaiting write readiness"
        );
        const writeWaiters = this.writeReadinessWaiters.splice(0);
        for (const waiter of writeWaiters) {
            waiter.reject(readinessError);
        }
        // Abort makes remote query/block waits return promptly; joining the
        // task is what guarantees no late fallback can recreate state or arm
        // timers after close has returned.
        this.bootstrapDecision ??= Promise.resolve();
        await this.bootstrapDecision.catch(() => {});
        await this.drainMaintenanceTasks();
        this.clearBootstrapTimers();
        if (this.maintenanceAbortController === maintenanceAbortController) {
            this.maintenanceAbortController = undefined;
        }
        this.writeReadinessTransitionChain ??= Promise.resolve();
        this.stateWriteChain ??= Promise.resolve();
        await this.writeReadinessTransitionChain;
        let pendingStateWrites: Promise<unknown>;
        do {
            pendingStateWrites = this.stateWriteChain;
            await pendingStateWrites;
        } while (pendingStateWrites !== this.stateWriteChain);
        await this.drainAdmittedMutationWork();
        // The diagnostic callback belongs to this open only. Release the
        // caller's closure once every old-generation task and transition has
        // drained; a later reopen installs its own callback, if any.
        this.bootstrapTelemetry = undefined;
        this.bootstrapTelemetryNow = undefined;
        // A later reopen creates a fresh generation only after all old state
        // writes have drained, so it cannot race a stale marker onto disk.
        this.detachTrustChangeListener();
        this.openGeneration = (this.openGeneration || 0) + 1;
        // Change events stopped with the listener above, so the slot caches
        // are no longer maintained. Release them here. open() replaces both
        // again, discarding anything a late fill installed in between.
        this.slotSweepCache = new Map();
        this.slotPointCache = new BoundedSlotPointCache();
        this.writesReady = false;
        this.writeReadinessRequired = false;
        this.viewProven = false;
        this.watchHub?.closeAll();
        this.changesetHub?.close();
        // A reopened instance gets fresh hubs: bootstrap resync latches
        // must not persist across open generations.
        this.watchHub = undefined;
        this.changesetHub = undefined;
        this.resolveBootstrapWaiters({ verified: false });
        const readinessRuntime = this.readinessRuntime;
        this.readinessRuntime = undefined;
        // Writes have drained: let queued replace verifies finish, run the
        // shadow check (tests only) and seal the readiness taps before the
        // stores close under them.
        await readinessRuntime?.prepareClose(this);
        let closed: boolean;
        try {
            closed = await super.close(from);
        } catch (error) {
            readinessRuntime?.disposeWithoutPersist();
            throw error;
        }
        // Persist only when the stores really closed: with another parent
        // still holding the program, entries stays open and keeps emitting,
        // so a snapshot taken now could be stale by the next open.
        if (closed) {
            await readinessRuntime?.persistAndDispose();
        } else {
            readinessRuntime?.disposeWithoutPersist();
        }
        return closed;
    }

    /**
     * Subscribe to filesystem-shaped change events for a path or subtree.
     * Events describe transitions of the view this program's read API
     * serves; see the README's watch section for the delivery contract.
     */
    watch(path = "/", options?: FsWatchOptions): FsWatcher {
        this.watchHub ??= new WatchHub(this.watchHost());
        return this.watchHub.watch(path, options);
    }

    private watchHost(): WatchHost {
        return {
            resolvePathDetailed: (path) => this.resolvePathDetailed(path),
            listByParentId: (parentId) => this.listByParentId(parentId),
            headsForNodes: (nodeIds) => this.headsForNodes(nodeIds),
            namingStatesForNodes: (nodeIds) =>
                this.namingStatesForNodes(nodeIds),
            localAuthorKey: () => this.authorKey(),
            clock: () => this.clock(),
            guardPendingFor: (nodeId) =>
                this.guardFlushBusy ||
                this.pendingGuardVersions.has(nodeId) ||
                this.pendingGuardNaming.has(nodeId),
            makeError: (code, message) =>
                new SharedFsError(code as SharedFsErrorCode, message),
            nodeKindOf: (nodeId) => nodeKindOf(nodeId),
        };
    }

    /**
     * Resolve when every member of changeset X (per its admitted
     * manifests, scoped by manifestId/authors) has been observed admitted
     * on this replica. See the README's write-set barrier section for the
     * exact contract, including the unscoped-reuse exposure and the
     * collected-or-incomplete verdict for historic turns.
     */
    awaitChangeset(
        changesetId: string,
        options?: AwaitChangesetOptions
    ): Promise<ChangesetStatus> {
        if (!validChangesetId(changesetId)) {
            return Promise.reject(
                new SharedFsError("EINVAL", "changesetId must be 1-256 chars")
            );
        }
        this.changesetHub ??= new ChangesetBarrierHub(this.changesetHost());
        return this.changesetHub.await(changesetId, options);
    }

    /** Instant per-replica snapshot of a changeset's arrival state. */
    async changesetStatus(
        changesetId: string,
        options: { allowPartial?: boolean } = {}
    ): Promise<ChangesetStatus> {
        this.assertNotBootstrapPartial("changesetStatus", options.allowPartial);
        this.changesetHub ??= new ChangesetBarrierHub(this.changesetHost());
        await this.changesetHub.ensure(changesetId);
        return this.changesetHub.status(changesetId);
    }

    /** Subscribe to manifest arrivals and turn completions. */
    watchChangesets(options?: {
        changesetId?: string;
        signal?: AbortSignal;
    }): ChangesetWatcher {
        this.changesetHub ??= new ChangesetBarrierHub(this.changesetHost());
        return this.changesetHub.watch(options);
    }

    private changesetHost(): ChangesetHost {
        return {
            manifestsFor: async (changesetId) => {
                const rows = await this.queryRows([
                    new StringMatch({
                        key: "kind",
                        value: "changeset-manifest",
                    }),
                    new StringMatch({ key: "changesetId", value: changesetId }),
                ]);
                const out: {
                    manifest: ChangesetManifest;
                    localArrivalMs?: number;
                }[] = [];
                for (const row of rows) {
                    const doc = await this.getDocument<ChangesetManifest>(
                        row.id
                    );
                    if (doc instanceof ChangesetManifest) {
                        out.push({
                            manifest: doc,
                            localArrivalMs: this.contextModifiedMs(
                                row.__context
                            ),
                        });
                    }
                }
                return out;
            },
            arrivedMemberIds: async (changesetId) => {
                const ids = new Set<string>();
                for (const kind of ["file-version", "naming"]) {
                    const rows = await this.queryRows([
                        new StringMatch({ key: "kind", value: kind }),
                        new StringMatch({
                            key: "changesetId",
                            value: changesetId,
                        }),
                    ]);
                    for (const row of rows) ids.add(row.id as string);
                }
                return ids;
            },
            hasDocumentId: (id) => this.hasDocument(id),
            bootstrapPhase: () => this.bootstrapPhase,
            overlayActive: () => this.bootstrapPhase === "overlay-active",
            awaitBootstrapConverged: () => this.awaitBootstrapConverged(),
            clock: () => this.clock(),
            makeError: (code, message) =>
                new SharedFsError(code as SharedFsErrorCode, message),
        };
    }

    /**
     * Path of this address's local bootstrap/readiness sidecar
     * (`<directory>/shared-fs-bootstrap/<address>.json`), durably creating
     * its directory on first use. Undefined for in-memory nodes.
     */
    private async bootstrapStatePath(): Promise<string | undefined> {
        const directory = (this.node as any)?.directory as string | undefined;
        if (!directory) {
            return undefined;
        }
        const fs = await import("node:fs/promises");
        const { join } = await import("node:path");
        const dir = join(directory, "shared-fs-bootstrap");
        const created = await fs.mkdir(dir, { recursive: true });
        // Persist creation of the side-state directory itself before a marker
        // inside it is allowed to protect an address-open. Without the parent
        // sync, a power loss after the first marker could drop the whole child
        // directory and make ENOENT look like a fresh store.
        if (created !== undefined) {
            for (const durableDirectory of [dir, directory]) {
                try {
                    const handle = await fs.open(durableDirectory, "r");
                    try {
                        await handle.sync();
                    } finally {
                        await handle.close();
                    }
                } catch (error) {
                    // Directory fsync is unavailable on some supported
                    // platforms. The readiness-critical existing-file path
                    // does not depend on this sync; malformed JSON still
                    // fails closed on read.
                    if (!directorySyncUnsupported(error)) {
                        throw error;
                    }
                }
            }
        }
        return join(dir, `${this.address?.toString() ?? "unaddressed"}.json`);
    }

    /**
     * Persisted per-address open state: the durable write-readiness marker
     * (`writeReady` plus its provenance, and the readiness proof of a
     * `reconciled` decision), the `hlcProved` hint, and the bootstrap
     * marker that keeps Guard D disarmed and GC gated across a crash. A
     * missing file is gated (never write-ready). An UNREADABLE or malformed
     * file (not merely absent) fails SAFE: treated as an interrupted
     * bootstrap without a readiness proof. A proof is checked for shape
     * only, and nothing re-reads it to decide readiness (design 4.10).
     * `hlcProved` is a hint for the gap estimate: a bad value reads as 0
     * and never makes the file malformed. Keys this reader does not
     * validate (for example the retired `openedBefore` and
     * `legacyUnproven`) are ignored; only the fields checked here decide
     * readiness.
     */
    private async readBootstrapState(): Promise<{
        bootstrap?: "active" | "unverified";
        writeReady: boolean;
        writeReadySource?: WriteReadinessSource;
        proof?: Proof;
        /**
         * A hint for the gap estimate (design 4.5 step 4): 0 when absent or
         * malformed.
         */
        hlcProved: bigint;
    }> {
        const path = await this.bootstrapStatePath();
        if (!path) {
            return { writeReady: false, hlcProved: 0n };
        }
        try {
            const { readFile } = await import("node:fs/promises");
            const parsed = JSON.parse(await readFile(path, "utf8"));
            const record =
                parsed !== null &&
                typeof parsed === "object" &&
                !Array.isArray(parsed);
            const hasWriteReady = Object.prototype.hasOwnProperty.call(
                parsed ?? {},
                "writeReady"
            );
            const hasBootstrap = Object.prototype.hasOwnProperty.call(
                parsed ?? {},
                "bootstrap"
            );
            const hasWriteReadySource = Object.prototype.hasOwnProperty.call(
                parsed ?? {},
                "writeReadySource"
            );
            const bootstrap =
                parsed?.bootstrap === "active" ||
                parsed?.bootstrap === "unverified"
                    ? parsed.bootstrap
                    : undefined;
            // Design 4.10: the accepted sources. Any other, a retired one
            // included, is malformed (an interrupted bootstrap).
            const writeReadySource = [
                "creator",
                "reconciled",
                "operator",
            ].includes(parsed?.writeReadySource)
                ? parsed.writeReadySource
                : undefined;
            // Absent or null: no proof. Anything else must have its shape.
            const proofValue = record ? parsed.proof : undefined;
            const proof =
                proofValue === undefined || proofValue === null
                    ? undefined
                    : validateProof(proofValue);
            const malformed =
                !record ||
                (hasWriteReady && typeof parsed.writeReady !== "boolean") ||
                (hasBootstrap && bootstrap === undefined) ||
                (hasWriteReadySource && writeReadySource === undefined) ||
                (parsed?.writeReady === true &&
                    writeReadySource === undefined) ||
                (parsed?.writeReady !== true &&
                    writeReadySource !== undefined) ||
                (proof !== undefined && !proof.ok);
            if (malformed) {
                return {
                    bootstrap: "active",
                    writeReady: false,
                    hlcProved: 0n,
                };
            }
            return {
                writeReady: parsed?.writeReady === true,
                bootstrap,
                writeReadySource,
                ...(proof?.ok ? { proof: proof.proof } : {}),
                hlcProved: parseHlcProved(parsed?.hlcProved),
            };
        } catch (error: any) {
            if (error?.code === "ENOENT") {
                return { writeReady: false, hlcProved: 0n };
            }
            return {
                bootstrap: "active",
                writeReady: false,
                hlcProved: 0n,
            };
        }
    }

    /**
     * Durably overwrite an existing sidecar on the same inode before allowing
     * ingest. This avoids depending on directory-rename durability for the
     * critical old-ready -> gated transition. A crash before sync cannot pass
     * the caller's await; the old proof is still valid because ingest has not
     * started, while any torn JSON parses fail closed. A missing first sidecar
     * may be lost with its directory entry, but missing state is itself gated
     * and is never accepted as early replay evidence.
     */
    private async replaceBootstrapState(path: string, contents: string) {
        const fs = await import("node:fs/promises");
        let file: Awaited<ReturnType<typeof fs.open>> | undefined;
        try {
            try {
                file = await fs.open(path, "r+");
                await file.truncate(0);
            } catch (error) {
                if ((error as { code?: string })?.code !== "ENOENT") {
                    throw error;
                }
                file = await fs.open(path, "wx", 0o600);
            }
            await file.writeFile(contents, "utf8");
            await file.sync();
            await file.close();
            file = undefined;
        } catch (error) {
            await file?.close().catch(() => {});
            throw error;
        }
    }

    /**
     * Serialized read-merge-write so concurrent patches never clobber. A key
     * the patch does not name is carried, `proof` and `hlcProved` included
     * (S6); null deletes it. A proof is kept only beside `writeReady: true`
     * from a `reconciled` decision, so no write leaves one beside another
     * state; `hlcProved` 0 is written as no key.
     */
    private writeBootstrapState(
        patch: {
            bootstrap?: "active" | "unverified" | null;
            writeReady?: boolean;
            writeReadySource?: WriteReadinessSource | null;
            proof?: Proof | null;
            hlcProved?: bigint | null;
        },
        generation?: number,
        failOnError = false
    ): Promise<void> {
        const run = this.stateWriteChain.then(async () => {
            if (
                generation !== undefined &&
                generation !== this.openGeneration
            ) {
                return;
            }
            const path = await this.bootstrapStatePath();
            if (!path) {
                return;
            }
            try {
                const current = await this.readBootstrapState();
                const writeReady =
                    patch.writeReady ?? current.writeReady ?? false;
                const writeReadySource =
                    patch.writeReadySource === null
                        ? undefined
                        : (patch.writeReadySource ?? current.writeReadySource);
                const proof =
                    patch.proof === null
                        ? undefined
                        : (patch.proof ?? current.proof);
                const hlcProved =
                    patch.hlcProved === null
                        ? 0n
                        : (patch.hlcProved ?? current.hlcProved);
                const next: any = {
                    writeReady,
                    writeReadySource,
                    bootstrap:
                        patch.bootstrap === null
                            ? undefined
                            : (patch.bootstrap ?? current.bootstrap),
                    ...(proof &&
                    writeReady === true &&
                    writeReadySource === "reconciled"
                        ? { proof }
                        : {}),
                    ...(hlcProved > 0n
                        ? { hlcProved: formatHlc(hlcProved) }
                        : {}),
                };
                if (
                    generation !== undefined &&
                    generation !== this.openGeneration
                ) {
                    return;
                }
                await this.replaceBootstrapState(path, JSON.stringify(next));
            } catch (error) {
                if (failOnError) {
                    throw new SharedFsError(
                        "EIO",
                        `failed to persist fail-closed bootstrap state: ${error instanceof Error ? error.message : String(error)}`
                    );
                }
                // In-memory or read-only peers proceed without crash
                // safety; an interrupted bootstrap there restarts from an
                // empty store.
            }
        });
        this.stateWriteChain = run.then(
            () => undefined,
            () => undefined
        );
        return run;
    }

    /**
     * Decide and run the cold-start bootstrap. Eligibility: an empty local
     * store, or a persisted marker from an interrupted bootstrap (which
     * also keeps Guard D disarmed and GC gated across the reopen — a
     * partial store must never resurrect retired history network-wide).
     * A failure over a fresh empty store falls back to today's plain
     * join; a failure over a resumed partial store takes the unverified
     * posture instead — guard down and GC gated until the store settles.
     */
    private async startBootstrap(
        marker: "active" | "unverified" | undefined,
        generation: number,
        signal: AbortSignal
    ) {
        const active = () =>
            generation === this.openGeneration && !signal.aborted;
        if (!active()) {
            this.emitBootstrapAbortedOnce(generation, signal);
            return;
        }
        if (marker === "unverified") {
            // A previous bootstrap retired on timeout: no overlay, but
            // Guard D stays disarmed and GC gated until this open's
            // readiness proof or, failing one, quiescence.
            this.setBootstrapPhase("unverified");
            this.setGuardArmed(false);
            this.emitBootstrapFallbackOnce(
                "unverified",
                "resuming a previously unverified bootstrap"
            );
            this.startQuiescenceChecker(generation, signal);
            return;
        }
        // A store holding nothing but another author's manifest still needs
        // the bootstrap. Under a marker, only content stored before this open
        // counts (see contentStoredBeforeOpen).
        const empty = !(await this.contentStoredBeforeOpen(generation));
        if (!active()) {
            this.emitBootstrapAbortedOnce(generation, signal);
            return;
        }
        if (!empty && !marker) {
            return;
        }
        // A resumed bootstrap (a marker over content stored before this
        // open) holds a PARTIAL doc set: its failure path must never arm
        // the guard.
        const resumed = marker !== undefined && !empty;
        // Before the phase change, which is itself an evaluation: a donor
        // contained while the phase was still "off" cuts on it.
        const discovery = new AbortController();
        this.discoveryAbortController = discovery;
        this.setBootstrapPhase("fetching");
        this.setGuardArmed(false);
        if (!this.viewProven) {
            // Only an unproven view persists the crash marker (every other
            // open wrote or read it already). A warm reopen keeps its
            // proof: the overlay is in memory and the proof covers the
            // store, as when one with content stops mid-sync.
            await this.writeBootstrapState(
                { bootstrap: "active" },
                generation,
                true
            );
        }
        if (!active()) {
            this.emitBootstrapAbortedOnce(generation, signal);
            return;
        }
        let installed = false;
        let failure: unknown;
        try {
            installed = await this.fetchAndInstallOverlay(
                signal,
                discovery.signal
            );
        } catch (error) {
            failure = error;
        }
        if (!active()) {
            this.emitBootstrapAbortedOnce(generation, signal);
            return;
        }
        if (this.bootstrapCut) {
            // Read whether or not the overlay was installed: a cut can land
            // between the install's last check and this line, and the
            // overlay is still invisible ("fetching"). A resumed store keeps
            // its marker until the proof's sidecar write clears it
            // (commitWriteReady): a crash in between reopens gated. The
            // advisory watch takes a manifest held now before the phase
            // change, and later ones without holding it up.
            await this.watchAdvisoryIgnorePatterns(generation).catch(() => {});
            if (!active()) {
                if (this.advisoryIgnoreWatch?.generation === generation) {
                    this.stopAdvisoryIgnoreWatch();
                }
                this.emitBootstrapAbortedOnce(generation, signal);
                return;
            }
            this.bootstrapFailure = BOOTSTRAP_CUT_REASON;
            this.abandonBootstrap(generation, BOOTSTRAP_CUT_REASON, {
                keepMarker: resumed,
            });
            return;
        }
        if (!installed) {
            const reason =
                this.bootstrapFailure ??
                (failure instanceof Error
                    ? failure.message
                    : failure === undefined
                      ? "no usable snapshot manifest was found in time"
                      : String(failure));
            if (resumed) {
                this.enterUnverified(generation, reason);
            } else {
                this.abandonBootstrap(generation, reason);
            }
            if (this.bootstrapConfig.mode === "require") {
                throw (
                    failure ??
                    new SharedFsError(
                        "EIO",
                        `cold-start bootstrap failed: ${this.bootstrapFailure ?? "no usable snapshot manifest was found in time"}`
                    )
                );
            }
            return;
        }
        this.setBootstrapPhase("overlay-active");
        if (this.bootstrapTelemetry) {
            const clockMs = this.bootstrapTelemetryNow!();
            this.bootstrapTelemetryOverlayReadyAtMs = clockMs;
            this.emitBootstrapTelemetry({
                type: "overlay-ready",
                atMs: this.bootstrapTelemetryElapsed(clockMs),
                durationMs: this.bootstrapTelemetryDuration(
                    this.bootstrapTelemetryOverlayInstallStartedAtMs ?? clockMs,
                    clockMs
                ),
                documents: this.overlayDocs.size,
                pendingDocuments: this.overlayPending.size,
            });
        }
        this.events.dispatchEvent(
            new CustomEvent("bootstrap:ready", {
                detail: this.bootstrapStatus(),
            })
        );
        // The overlay union switches on with zero feed traffic; watchers
        // attached earlier must re-snapshot or they serve a near-empty view
        // for the whole overlay window.
        this.watchHub?.resyncAll("snapshot", "bootstrap:ready");
        this.emitNamespaceReset();
        this.startRetirementTracking(generation, signal);
    }

    /**
     * Fall back to a plain join over a FRESH store; clears any partial
     * overlay state and re-arms the guard on a proven view. A failure over
     * a resumed partial store takes enterUnverified() instead; only the
     * bootstrap cut falls back over one, with `keepMarker` (the marker
     * stays until the readiness proof's sidecar write, and the guard stays
     * down on its unproven view).
     */
    private abandonBootstrap(
        generation: number = this.openGeneration,
        reason: string = this.bootstrapFailure ??
            "no usable snapshot manifest was found",
        options: { keepMarker?: boolean } = {}
    ) {
        if (generation !== this.openGeneration) {
            return;
        }
        this.overlayNaming = new Map();
        this.overlayVersions = new Map();
        this.overlaySweep = new Map();
        this.overlayDocs = new Map();
        this.overlayPending = new Map();
        this.bootstrapManifestMeta = undefined;
        this.setBootstrapPhase("off");
        this.setGuardArmed(this.viewProven);
        this.emitBootstrapFallbackOnce("plain-join", reason);
        if (!options.keepMarker) {
            void this.writeBootstrapState(
                { bootstrap: null },
                generation
            ).catch(() => {});
        }
        this.resolveBootstrapWaiters({ verified: false });
    }

    /**
     * The safety posture for any partial store that cannot verify: guard
     * disarmed, GC gated, marker persisted. A join's proof ends it
     * (endUnverifiedPosture); failing one, the quiescence checker arms.
     */
    private enterUnverified(
        generation: number = this.openGeneration,
        reason: string = this.bootstrapFailure ??
            "bootstrap verification did not complete"
    ) {
        if (generation !== this.openGeneration) {
            return;
        }
        this.overlayNaming = new Map();
        this.overlayVersions = new Map();
        this.overlaySweep = new Map();
        this.overlayDocs = new Map();
        this.overlayPending = new Map();
        this.bootstrapManifestMeta = undefined;
        this.setBootstrapPhase("unverified");
        this.setGuardArmed(false);
        this.emitBootstrapFallbackOnce("unverified", reason);
        void this.writeBootstrapState(
            { bootstrap: "unverified" },
            generation
        ).catch(() => {});
        this.startQuiescenceChecker(generation);
        this.resolveBootstrapWaiters({ verified: false });
    }

    /**
     * Collect bootstrap manifests from the local index and from remote
     * peers, with one query per peer and one deadline (timeoutMs) for the
     * whole discovery. A peer that never answers costs that deadline once;
     * iterate() waited it out three times (15 s by default).
     *
     * Asked: the peers this run's own readiness transport lists
     * (PeerbitTransport.filesystemPeers, M2 PR-3): the readiness topic's
     * subscribers, and the namespace log's replicators that are not among
     * them, both filtered by A'. A peer that does not run this filesystem
     * (a relay peer.bootstrap() dials) is in neither list and is never
     * asked. The transport is discovery's own, not the readiness join's:
     * mode "require" bootstraps before a join exists, and a warm empty
     * store bootstraps with no join (#415). Every exit disposes it.
     *
     * Discovery ends before the deadline in two cases only:
     * - every peer asked has answered (an answer with nothing counts). A
     *   replicator-only row holds this exit only until every readiness
     *   subscriber asked has returned a manifest (a zero-document one
     *   counts): a row can outlive its peer (A' reads a dead ex-member
     *   reachable while its route stays in the table), while a subscriber
     *   that answers with nothing (an observer, another fresh joiner) may
     *   leave a donor visible only by its row (U-1) as the one to wait
     *   for. In mode "require", which fails the open without a snapshot,
     *   this exit also needs a manifest found, locally or remotely: answers
     *   with nothing then leave the donor's subscribe or replicator event
     *   time to add it, until the deadline;
     * - a remote peer returned a manifest `usable` accepts, and every
     *   readiness subscriber asked has answered. A replicator-only row is
     *   asked but never holds this exit, for the same reason. The queries
     *   still waiting are cancelled: the joiner has a snapshot to install,
     *   and a silent peer could at most hold a newer one.
     * Otherwise discovery waits for the deadline, unless `cut` aborts (the
     * bootstrap cut, onReadinessComplete): it then ends at once with what
     * arrived so far and no error, and the caller does not use that
     * partial result. Nothing tells a donor whose answer is still on its
     * way from a peer that will not answer, so an empty or zero-document
     * answer from one peer never cancels the query to a readiness
     * subscriber, and an empty one never the query to a replicator-only
     * row.
     *
     * The transport's events (a readiness subscribe, a replicator join or
     * change, a peer turning reachable) re-evaluate the targets until
     * discovery ends. A peer's readiness RPC subscribes beside its store,
     * so a peer asked while its store still opens may drop the query; its
     * replicator announcement comes after its index opened (Documents
     * opens the index before the log), so a peer still pending then is
     * asked again, once. Every peer still silent at half the deadline is
     * asked once more, as iterate()'s retry did. The deadline and that
     * retry are a give-up bound and a retry, never evidence.
     *
     * Still missed: a donor that is neither a readiness subscriber nor a
     * replicator J reaches, one that answers after the deadline, one
     * visible only by its row once every subscriber returned a manifest it
     * would not install (a genesis creator's zero-document one, say), and,
     * outside mode "require", one that becomes visible only after every
     * peer asked has answered with nothing. A fresh joiner then takes the
     * plain-join fallback (it replicates the log in full; only the
     * snapshot speed-up is lost), a resumed partial store takes the
     * unverified posture, and mode "require" fails the open.
     */
    private async discoverManifests(
        signal: AbortSignal,
        timeoutMs: number,
        usable: (found: unknown[]) => Promise<boolean> = async () => false,
        cut?: AbortSignal
    ): Promise<{ results: unknown[]; targets: number }> {
        const query = {
            query: [
                new StringMatch({
                    key: "kind",
                    value: "bootstrap-manifest",
                }),
            ],
        };
        const results: unknown[] = await this.entries.index
            .iterate(query, { local: true, remote: false, resolve: true })
            .all();
        if (signal.aborted) {
            throw (
                signal.reason ??
                new SharedFsError("ECLOSED", "bootstrap was aborted")
            );
        }
        // Mode "require" fails the open without a snapshot, so answers with
        // nothing never end its discovery while nothing was found.
        const untilFound = this.bootstrapConfig.mode === "require";
        return new Promise((resolve, reject) => {
            // Aborting this cancels the queries still pending.
            const discovery = new AbortController();
            const transport = new PeerbitTransport(this.node, {
                topic: this.readiness.topic,
                log: this.entries.log,
            });
            // settled: timed out, failed or answered with nothing.
            // subscriber: listed as a readiness subscriber (holds the
            // usable exit). replicator: asked after its log opened.
            const queries = new Map<
                string,
                {
                    state: "pending" | "settled" | "answered";
                    subscriber: boolean;
                    replicator: boolean;
                    token: object;
                }
            >();
            let usableFound = false;
            let settled = false;
            let evaluating = false;
            let dirty = false;
            const onAbort = () =>
                finish(
                    signal.reason ??
                        new SharedFsError("ECLOSED", "bootstrap was aborted")
                );
            const onCut = () => finish();
            const finish = (error?: unknown) => {
                if (settled) {
                    return;
                }
                settled = true;
                clearTimeout(timer);
                clearTimeout(retry);
                signal.removeEventListener("abort", onAbort);
                cut?.removeEventListener("abort", onCut);
                discovery.abort();
                transport.dispose();
                if (error !== undefined) {
                    reject(error);
                } else {
                    resolve({ results, targets: queries.size });
                }
            };
            const check = () => {
                let subscriberPending = false;
                let rowPending = false;
                let subscribers = 0;
                let subscribersFound = 0;
                for (const { state, subscriber } of queries.values()) {
                    if (subscriber) {
                        subscribers++;
                        if (state === "answered") {
                            subscribersFound++;
                        }
                    }
                    if (state === "pending") {
                        if (subscriber) {
                            subscriberPending = true;
                        } else {
                            rowPending = true;
                        }
                    }
                }
                // Every readiness subscriber asked returned a manifest: the
                // fleet's snapshot state came from peers that run the
                // filesystem now, so a replicator-only row no longer holds.
                const rowsReleased =
                    subscribers > 0 && subscribersFound === subscribers;
                if (
                    (queries.size > 0 &&
                        !subscriberPending &&
                        (!rowPending || rowsReleased) &&
                        (!untilFound || results.length > 0)) ||
                    (usableFound && !subscriberPending)
                ) {
                    finish();
                }
            };
            const ask = (
                hash: string,
                subscriber: boolean,
                replicator: boolean,
                again = false
            ) => {
                const existing = queries.get(hash);
                if (existing) {
                    existing.subscriber ||= subscriber;
                    if (
                        existing.state !== "pending" ||
                        (!again && (!replicator || existing.replicator))
                    ) {
                        return;
                    }
                }
                const token = {};
                queries.set(hash, {
                    state: "pending",
                    subscriber: subscriber || !!existing?.subscriber,
                    replicator: replicator || !!existing?.replicator,
                    token,
                });
                const settle = async (found: unknown[]) => {
                    if (settled) {
                        return;
                    }
                    results.push(...found);
                    let isUsable = false;
                    if (found.length > 0) {
                        try {
                            isUsable = await usable(found);
                        } catch {
                            // Not usable; the deadline still bounds the wait.
                        }
                    }
                    const current = queries.get(hash);
                    if (settled || !current) {
                        return;
                    }
                    usableFound ||= isUsable;
                    if (found.length > 0) {
                        current.state = "answered";
                    } else if (
                        current.token === token &&
                        current.state === "pending"
                    ) {
                        current.state = "settled";
                    }
                    check();
                };
                this.entries.index
                    .iterate(query, {
                        local: false,
                        remote: {
                            timeout: timeoutMs,
                            from: [hash],
                            // Asked again explicitly below, at most twice.
                            retryMissingResponses: false,
                        } as any,
                        resolve: true,
                        signal: discovery.signal,
                    })
                    .all()
                    .then(settle, () => settle([]));
            };
            const evaluate = async () => {
                if (evaluating) {
                    dirty = true;
                    return;
                }
                evaluating = true;
                try {
                    do {
                        dirty = false;
                        const peers = await transport.filesystemPeers();
                        if (settled) {
                            return;
                        }
                        for (const hash of peers.subscribers) {
                            ask(hash, true, false);
                        }
                        for (const hash of peers.replicatorOnly) {
                            ask(hash, false, true);
                        }
                        check();
                    } while (dirty && !settled);
                } catch {
                    // The next transport event re-evaluates.
                } finally {
                    evaluating = false;
                }
            };
            const onEvent = (event: TransportEvent) => {
                if (event.kind === "replicator") {
                    if (event.type === "leave") {
                        return;
                    }
                    // Its log opened after its index: a query it dropped
                    // while opening is answered now.
                    if (queries.get(event.peer)?.state === "pending") {
                        ask(event.peer, false, true);
                    }
                } else if (
                    event.kind === "unsubscribe" ||
                    (event.kind === "reachability" &&
                        event.source !== "connect")
                ) {
                    // A departure adds nobody to ask.
                    return;
                }
                void evaluate();
            };
            const timer = setTimeout(() => finish(), timeoutMs);
            const retry = setTimeout(() => {
                for (const [hash, query] of [...queries]) {
                    if (query.state === "pending") {
                        ask(hash, query.subscriber, query.replicator, true);
                    }
                }
            }, timeoutMs / 2);
            signal.addEventListener("abort", onAbort, { once: true });
            cut?.addEventListener("abort", onCut, { once: true });
            transport.listen(onEvent);
            if (signal.aborted) {
                onAbort();
                return;
            }
            if (cut?.aborted) {
                onCut();
                return;
            }
            void evaluate();
        });
    }

    /**
     * Verify one bootstrap manifest copy that arrived via query (so
     * pre-canPerform) against this store: never trust the serving peer.
     * Trust in the signer is checked by the caller, against OUR trust
     * graph.
     */
    private async checkBootstrapManifest(
        raw: BootstrapManifest,
        config: { maxSnapshotAgeMs: number }
    ): Promise<
        | { kind: "invalid" }
        | {
              kind: "empty" | "stale" | "candidate";
              id: string;
              createdAtWallMs: bigint;
              candidate: {
                  payload: SnapshotManifestPayload;
                  signerKey: PublicSignKey;
                  authorKey: string;
              };
          }
    > {
        let signature: SignatureWithKey;
        let payload: SnapshotManifestPayload;
        try {
            signature = deserialize(raw.signatureBytes, SignatureWithKey);
            payload = deserialize(raw.payloadBytes, SnapshotManifestPayload);
        } catch {
            return { kind: "invalid" };
        }
        const authorKey = encodePublicSignKey(signature.publicKey);
        try {
            if (
                raw.payloadBytes.byteLength > MANIFEST_PAYLOAD_CAP_BYTES ||
                raw.id !== `bootstrap:${authorKey}` ||
                !equalBytes(payload.storeId, this.id) ||
                !(await verify(signature, raw.payloadBytes))
            ) {
                return { kind: "invalid" };
            }
        } catch {
            return { kind: "invalid" };
        }
        const checked = {
            id: raw.id,
            createdAtWallMs: payload.createdAtWallMs,
            candidate: { payload, signerKey: signature.publicKey, authorKey },
        };
        if (payload.segments.length === 0) {
            // A zero-document manifest (a creator's genesis) installs
            // nothing, and its overlay would retire at once, counting as
            // verified coverage without covering any log entry, though a
            // genesis can be older than the data. Plain-join instead.
            return { kind: "empty", ...checked };
        }
        const age = this.clock() - Number(payload.createdAtWallMs);
        if (age > config.maxSnapshotAgeMs) {
            return { kind: "stale", ...checked };
        }
        return { kind: "candidate", ...checked };
    }

    /**
     * The snapshot a bootstrap installs among `candidates`: ranked by wall
     * clock across authors (snapshotSeq is per-author). Future-dated
     * timestamps are clamped to now so an author with a fast clock cannot
     * permanently dominate ranking.
     */
    private newestManifestCandidate<
        T extends { payload: SnapshotManifestPayload },
    >(candidates: T[]): T | undefined {
        const now = BigInt(Math.floor(this.clock()));
        const rankOf = (candidate: T) =>
            candidate.payload.createdAtWallMs > now
                ? now
                : candidate.payload.createdAtWallMs;
        return [...candidates].sort((a, b) =>
            compareBigint(rankOf(b), rankOf(a))
        )[0];
    }

    /**
     * Installs an accepted manifest's advisory ignore patterns for the
     * policy layer (ignore:advisory-available). Advisory only (write/view
     * behavior of THIS peer); invalid pattern lists are dropped, never
     * partially applied.
     */
    private acceptAdvisoryIgnorePatterns(payload: SnapshotManifestPayload) {
        if (!payload.advisoryIgnorePatterns) {
            return;
        }
        try {
            compileIgnoreRules(payload.advisoryIgnorePatterns);
            this.bootstrapAdvisoryIgnorePatterns = [
                ...payload.advisoryIgnorePatterns,
            ];
            this.events.dispatchEvent(
                new CustomEvent("ignore:advisory-available", {
                    detail: {
                        patterns: this.bootstrapAdvisoryIgnorePatterns,
                    },
                })
            );
        } catch (error: any) {
            console.warn(
                "shared-fs: dropping invalid advisory ignore patterns from snapshot manifest:",
                error?.message ?? error
            );
        }
    }

    /**
     * The bootstrap cut skips the manifest accept, which is how a fleet
     * with no rules file gives a joiner its advisory ignore patterns, and
     * the readiness proof does not cover bootstrap manifests (they are in
     * neither scope): the one a full bootstrap would have chosen may not
     * have replicated by the cut, or its signer may not be trusted here
     * yet. So until the policy layer settles (ignore:settled: it took the
     * rules file or concluded it absent, and ignores advisory patterns from
     * then on), every BootstrapManifest arriving in the entries log and
     * every trust-graph change takes the patterns of the manifest a full
     * bootstrap would choose among those held (newestHeldManifestCandidate),
     * through the same accept and ignore:advisory-available. The first such
     * manifest, with patterns or without, also dispatches
     * ignore:advisory-resolved; until then the policy layer does not
     * conclude the rules file absent (advisoryIgnorePending). No timer:
     * without a manifest or a rules file the policy stays undecided, which
     * applies the same rules as absent (open-args only) but still takes a
     * late manifest. While it waits, this replica's own manifests carry no
     * advisory patterns of their own (snapshotWriteInner) and the automatic
     * publisher holds back (startSnapshotPublisher), so it neither settles
     * on itself nor advertises an empty set to later joiners.
     *
     * A late adoption is a late ignore:advisory-available, as when a full
     * bootstrap accepts its manifest after the handle opened: the policy
     * installs the patterns at once (ignore:rules-changed). Files already
     * visible or written stay in the shared store, untouched; under an
     * ignored path list() hides them (or annotates them, showLeaked), stat()
     * marks them ignoredLeak, ignore-aware watchers report them deleted
     * with cause "policy", and new writes, renames or rm there are
     * rejected (EIGNORED).
     *
     * Runs only while a policy engine that takes advisory patterns is
     * attached and undecided (ignorePolicySettled false); one attaching
     * after the cut starts it (attachIgnorePolicy). Nothing when a manifest
     * was accepted before the cut (its patterns stay installed). The
     * listeners are the open's own entries and trust taps
     * (generation-guarded); the watch detaches on ignore:settled, on the
     * engine's detach, close and reopen. Awaits only the first round, one
     * scan of local state, so a manifest already held is taken before the
     * fallback's phase change; rounds that events add run on their own,
     * and write readiness never waits for the policy to settle.
     */
    private async watchAdvisoryIgnorePatterns(generation: number) {
        this.stopAdvisoryIgnoreWatch();
        if (
            generation !== this.openGeneration ||
            this.bootstrapAdvisoryIgnorePatterns !== undefined ||
            this.ignorePolicySettled !== false
        ) {
            return;
        }
        const watch: AdvisoryIgnoreWatch = {
            generation,
            answered: false,
            detached: false,
            dirty: false,
            onSettled: () => this.stopAdvisoryIgnoreWatch(watch),
        };
        this.advisoryIgnoreWatch = watch;
        (this.events as any).addEventListener(
            "ignore:settled",
            watch.onSettled
        );
        void this.evaluateAdvisoryIgnoreWatch(watch);
        await watch.firstRound;
    }

    /**
     * Written by the policy layer only: an engine attached to this program.
     * `takesAdvisory` (it reads the defaults file and merges into it) makes
     * it undecided until it settles; any other engine never takes advisory
     * patterns, so it counts as settled at once. An engine attaching after
     * a cut bootstrap that accepted no manifest starts the advisory watch
     * the cut could not.
     */
    attachIgnorePolicy(takesAdvisory: boolean) {
        this.stopAdvisoryIgnoreWatch();
        this.ignorePolicySettled = !takesAdvisory;
        if (takesAdvisory && this.bootstrapCut) {
            void this.watchAdvisoryIgnorePatterns(this.openGeneration).catch(
                () => {}
            );
        }
    }

    /**
     * Written by the policy layer only: the program's engine stopped, so
     * nothing takes advisory patterns any more.
     */
    detachIgnorePolicy() {
        this.ignorePolicySettled = undefined;
        this.stopAdvisoryIgnoreWatch();
    }

    /**
     * Whether a cut bootstrap still waits for its first usable trusted
     * manifest (watchAdvisoryIgnorePatterns). The policy layer reads it:
     * while true it does not conclude the rules file absent.
     */
    get advisoryIgnorePending(): boolean {
        const watch = this.advisoryIgnoreWatch;
        return watch !== undefined && !watch.detached && !watch.answered;
    }

    /**
     * One evaluation of the advisory watch: coalesced (an event during a
     * round asks for one more) and dropped once the watch detached or its
     * open ended. A newer chosen manifest replaces the patterns taken; when
     * none is usable any more (a revoked signer) the last taken stay, as
     * the policy layer keeps its last good rules.
     */
    private evaluateAdvisoryIgnoreWatch(
        watch: AdvisoryIgnoreWatch | undefined = this.advisoryIgnoreWatch
    ): Promise<void> {
        if (!watch || watch.detached) {
            return Promise.resolve();
        }
        if (watch.running) {
            watch.dirty = true;
            return watch.running;
        }
        const current = () =>
            !watch.detached &&
            this.advisoryIgnoreWatch === watch &&
            watch.generation === this.openGeneration;
        const round = async () => {
            const chosen = await this.newestHeldManifestCandidate().catch(
                () => undefined
            );
            if (!current() || !chosen) {
                return;
            }
            const key = `${chosen.authorKey}:${chosen.payload.snapshotSeq}`;
            if (watch.adopted === key) {
                return;
            }
            watch.adopted = key;
            this.acceptAdvisoryIgnorePatterns(chosen.payload);
            if (!watch.answered) {
                watch.answered = true;
                this.events.dispatchEvent(
                    new CustomEvent("ignore:advisory-resolved", {
                        detail: {
                            patterns: this.bootstrapAdvisoryIgnorePatterns,
                        },
                    })
                );
                this.runDeferredSnapshotTick();
            }
        };
        let firstRoundDone: (() => void) | undefined;
        watch.firstRound ??= new Promise<void>(
            (resolve) => (firstRoundDone = resolve)
        );
        const run = (async () => {
            try {
                do {
                    watch.dirty = false;
                    await round();
                    firstRoundDone?.();
                } while (watch.dirty && current());
            } finally {
                firstRoundDone?.();
            }
        })().finally(() => {
            watch.running = undefined;
        });
        watch.running = run;
        return run;
    }

    private stopAdvisoryIgnoreWatch(
        watch: AdvisoryIgnoreWatch | undefined = this.advisoryIgnoreWatch
    ) {
        if (!watch) {
            return;
        }
        if (this.advisoryIgnoreWatch === watch) {
            this.advisoryIgnoreWatch = undefined;
        }
        if (watch.detached) {
            return;
        }
        watch.detached = true;
        (this.events as any).removeEventListener(
            "ignore:settled",
            watch.onSettled
        );
        // Close and reopen cleared the held check first (clearBootstrapTimers).
        this.runDeferredSnapshotTick();
    }

    /** The snapshot publisher check held back while the watch waited. */
    private runDeferredSnapshotTick() {
        const tick = this.deferredSnapshotTick;
        this.deferredSnapshotTick = undefined;
        tick?.();
    }

    /**
     * The manifest a full bootstrap would choose among those this replica
     * holds: checkBootstrapManifest kind "candidate", from a trusted
     * signer, ranked by newestManifestCandidate. Never this replica's own:
     * a fresh bootstrap holds none, and one published while the watch waits
     * carries no advisory patterns (snapshotWriteInner).
     */
    private async newestHeldManifestCandidate() {
        const held: unknown[] = await this.entries.index
            .iterate(
                {
                    query: [
                        new StringMatch({
                            key: "kind",
                            value: "bootstrap-manifest",
                        }),
                    ],
                },
                { local: true, remote: false, resolve: true }
            )
            .all();
        const own = this.authorKey();
        const trusted: Array<{
            payload: SnapshotManifestPayload;
            authorKey: string;
        }> = [];
        for (const raw of held) {
            if (!(raw instanceof BootstrapManifest)) {
                continue;
            }
            const checked = await this.checkBootstrapManifest(
                raw,
                this.bootstrapConfig
            );
            if (
                checked.kind === "candidate" &&
                checked.candidate.authorKey !== own &&
                (!this.trustGraph ||
                    (await this.trustGraph.isTrusted(
                        checked.candidate.signerKey
                    )))
            ) {
                trusted.push(checked.candidate);
            }
        }
        return this.newestManifestCandidate(trusted);
    }

    /**
     * Discover, verify, fetch and install the newest trusted snapshot.
     * Returns false when no usable manifest exists (caller falls back).
     *
     * `cut` is the bootstrap cut (onReadinessComplete): it also returns
     * false, right after discovery (a partial result is never ranked), in
     * the trust-race wait, during segment fetches and at the install loop's
     * yields. Rows installed before a cut stay invisible (overlay reads gate
     * on "overlay-active"), and the caller re-reads the cut even after
     * true. Advisory ignore patterns accepted before a cut stay installed,
     * as after a segment fetch failure; a cut before the accept leaves
     * them to the caller (watchAdvisoryIgnorePatterns).
     */
    private async fetchAndInstallOverlay(
        signal: AbortSignal,
        cut?: AbortSignal
    ): Promise<boolean> {
        const throwIfAborted = () => {
            if (signal.aborted) {
                throw (
                    signal.reason ??
                    new SharedFsError("ECLOSED", "bootstrap was aborted")
                );
            }
        };
        const isCut = () => cut?.aborted === true;
        throwIfAborted();
        if (isCut()) {
            return false;
        }
        const config = this.bootstrapConfig;
        if (this.bootstrapTelemetry) {
            const clockMs = this.bootstrapTelemetryNow!();
            this.bootstrapTelemetryManifestStartedAtMs = clockMs;
            this.emitBootstrapTelemetry({
                type: "manifest-discovery:start",
                atMs: this.bootstrapTelemetryElapsed(clockMs),
            });
        }
        type Candidate = {
            payload: SnapshotManifestPayload;
            signerKey: PublicSignKey;
            authorKey: string;
        };
        type Checked =
            | { kind: "invalid" }
            | {
                  kind: "empty" | "stale" | "candidate";
                  id: string;
                  createdAtWallMs: bigint;
                  candidate: Candidate;
              };
        // Several peers (and the local index) can return the same manifest:
        // one verdict per exact copy. A copy that differs in any byte is
        // checked on its own, so a corrupted copy cannot shadow the genuine
        // one.
        const copyKey = (raw: BootstrapManifest) =>
            `${raw.id}:${toBase64(raw.signatureBytes)}:${sha256Base64Sync(raw.payloadBytes)}`;
        const checks = new Map<string, Promise<Checked>>();
        const checkManifest = (raw: BootstrapManifest, key: string) => {
            let checked = checks.get(key);
            if (!checked) {
                checked = this.checkBootstrapManifest(raw, config);
                checks.set(key, checked);
            }
            return checked;
        };
        // Lets discovery stop waiting on silent peers once a remote
        // peer has served a snapshot this joiner would install.
        const usable = async (found: unknown[]) => {
            for (const raw of found) {
                if (
                    !(raw instanceof BootstrapManifest) ||
                    raw.payloadBytes.byteLength > MANIFEST_PAYLOAD_CAP_BYTES
                ) {
                    continue;
                }
                const checked = await checkManifest(raw, copyKey(raw));
                if (
                    checked.kind === "candidate" &&
                    (!this.trustGraph ||
                        (await this.trustGraph.isTrusted(
                            checked.candidate.signerKey
                        )))
                ) {
                    return true;
                }
            }
            return false;
        };
        const discovered = await this.discoverManifests(
            signal,
            config.discoveryTimeoutMs,
            usable,
            cut
        );
        throwIfAborted();
        if (isCut()) {
            // Nothing found was examined: the counts are zero.
            this.emitManifestDiscoveryEnd(0, 0, 0, 0, 0, {
                targets: discovered.targets,
                zeroDocument: 0,
                aborted: "readiness",
            });
            return false;
        }
        const deadline = this.clock() + config.discoveryTimeoutMs;
        // Per-stage rejection tally: surfaced in bootstrapStatus and the
        // "require" error so clock-skew or trust failures are diagnosable
        // instead of a silent fallback.
        let invalid = 0;
        let stale = 0;
        let empty = 0;
        const candidates: Candidate[] = [];
        // Each author's newest verified version counts once, as the index
        // keeps one document per id; a lagging peer can still serve an
        // older version of it.
        const newest = new Map<string, Exclude<Checked, { kind: "invalid" }>>();
        const copies = new Set<string>();
        for (const raw of discovered.results) {
            if (!(raw instanceof BootstrapManifest)) {
                continue;
            }
            if (raw.payloadBytes.byteLength > MANIFEST_PAYLOAD_CAP_BYTES) {
                invalid++;
                continue;
            }
            const key = copyKey(raw);
            if (copies.has(key)) {
                continue;
            }
            copies.add(key);
            const checked = await checkManifest(raw, key);
            if (checked.kind === "invalid") {
                invalid++;
                continue;
            }
            const kept = newest.get(checked.id);
            if (!kept || checked.createdAtWallMs > kept.createdAtWallMs) {
                newest.set(checked.id, checked);
            }
        }
        for (const checked of newest.values()) {
            if (checked.kind === "empty") {
                empty++;
            } else if (checked.kind === "stale") {
                stale++;
            } else {
                candidates.push(checked.candidate);
            }
        }
        if (candidates.length === 0) {
            this.emitManifestDiscoveryEnd(
                invalid + stale,
                0,
                0,
                invalid,
                stale,
                { targets: discovered.targets, zeroDocument: empty }
            );
            this.bootstrapFailure =
                invalid + stale > 0
                    ? `no usable snapshot manifest (${invalid} invalid, ${stale} older than the staleness cap — check clock skew if unexpected)`
                    : empty > 0
                      ? "only zero-document snapshot manifests were found (nothing was written when they were published)"
                      : "no snapshot manifest candidates were discovered in time";
            return false;
        }
        // Trust-race tolerance: the trust graph may still be replicating,
        // so an untrusted verdict is final only at the deadline. The
        // candidates are checked again on every trust-graph change (its
        // "change" event, as the host's trust listener sees it), never on a
        // poll; the deadline only gives up, and the abort and the cut end
        // the wait at once. The listener attaches before the first check,
        // so a change that lands between a check and the wait re-checks
        // instead of being lost.
        const trusted: Candidate[] = [];
        const trustWaitCut = () => {
            this.emitManifestDiscoveryEnd(
                candidates.length + invalid + stale,
                candidates.length,
                0,
                invalid,
                stale,
                {
                    targets: discovered.targets,
                    zeroDocument: empty,
                    aborted: "readiness",
                }
            );
            return false;
        };
        const trustEvents = this.trustGraph?.trustGraph?.events as
            | {
                  addEventListener(type: string, listener: () => void): void;
                  removeEventListener(type: string, listener: () => void): void;
              }
            | undefined;
        let trustWaiting = true;
        let trustChanged = false;
        let gaveUp = false;
        let wake: (() => void) | undefined;
        const onTrustChange = () => {
            // main-event 1.0.3-1.0.4 can leave a removed listener firing.
            if (!trustWaiting) {
                return;
            }
            trustChanged = true;
            wake?.();
        };
        trustEvents?.addEventListener("change", onTrustChange);
        // The give-up bound, armed once, when the first wait begins.
        let giveUp: ReturnType<typeof setTimeout> | undefined;
        try {
            while (trusted.length === 0) {
                throwIfAborted();
                if (isCut()) {
                    return trustWaitCut();
                }
                trustChanged = false;
                for (const candidate of candidates) {
                    if (
                        !this.trustGraph ||
                        (await this.trustGraph.isTrusted(candidate.signerKey))
                    ) {
                        trusted.push(candidate);
                    }
                }
                if (trusted.length > 0 || gaveUp || this.clock() >= deadline) {
                    break;
                }
                if (trustChanged) {
                    // Changed while the candidates were checked.
                    continue;
                }
                giveUp ??= setTimeout(
                    () => {
                        gaveUp = true;
                        wake?.();
                    },
                    Math.max(0, deadline - this.clock())
                );
                await new Promise<void>((resolve, reject) => {
                    const done = () => {
                        wake = undefined;
                        signal.removeEventListener("abort", onAbort);
                        cut?.removeEventListener("abort", onCut);
                    };
                    const onAbort = () => {
                        done();
                        reject(
                            signal.reason ??
                                new SharedFsError(
                                    "ECLOSED",
                                    "bootstrap was aborted"
                                )
                        );
                    };
                    // The cut ends the wait at once; the loop returns on it.
                    const onCut = () => {
                        done();
                        resolve();
                    };
                    wake = () => {
                        done();
                        resolve();
                    };
                    signal.addEventListener("abort", onAbort, { once: true });
                    cut?.addEventListener("abort", onCut, { once: true });
                    if (signal.aborted) {
                        onAbort();
                    } else if (isCut()) {
                        onCut();
                    }
                });
            }
        } finally {
            trustWaiting = false;
            wake = undefined;
            if (giveUp !== undefined) {
                clearTimeout(giveUp);
            }
            trustEvents?.removeEventListener("change", onTrustChange);
        }
        if (isCut()) {
            return trustWaitCut();
        }
        if (trusted.length === 0) {
            this.emitManifestDiscoveryEnd(
                candidates.length + invalid + stale,
                candidates.length,
                0,
                invalid,
                stale,
                { targets: discovered.targets, zeroDocument: empty }
            );
            this.bootstrapFailure = `${candidates.length} snapshot candidate(s) found, none from a trusted signer by the discovery deadline`;
            return false;
        }
        const chosen = this.newestManifestCandidate(trusted)!;
        this.emitManifestDiscoveryEnd(
            candidates.length + invalid + stale,
            candidates.length,
            trusted.length,
            invalid,
            stale,
            { targets: discovered.targets, zeroDocument: empty }
        );
        this.bootstrapFailure = undefined;
        // Manifest-carried ADVISORY ignore patterns: installed into the
        // local slot at accept time — before any segment or chunk fetch —
        // so the bootstrap window is covered until /.artifactignore is
        // readable.
        this.acceptAdvisoryIgnorePatterns(chosen.payload);
        // Restrict block fetches to CURRENTLY CONNECTED peers: the
        // replicator-derived provider set can contain dead ex-members
        // (machines join and leave constantly in this workload). Upstream
        // rotates past stale provider candidates since peerbit 5.3.34,
        // which removes the total-unavailability failure — but measured
        // 2026-08-31, 1 in 4 unrestricted joins after a peer crash still
        // hit an ~80s delivery-timeout tail, while this restriction holds
        // joins at a consistent ~2s. Tail beats median here; keep it.
        const connectedPeers = [
            ...(((this.node.services.pubsub as any)?.peers?.keys?.() ??
                []) as Iterable<string>),
        ].slice(0, 16);
        let fetchedSegmentBytes = 0;
        if (this.bootstrapTelemetry) {
            const clockMs = this.bootstrapTelemetryNow!();
            this.bootstrapTelemetrySegmentsStartedAtMs = clockMs;
            this.emitBootstrapTelemetry({
                type: "segments-fetch:start",
                atMs: this.bootstrapTelemetryElapsed(clockMs),
                segments: chosen.payload.segments.length,
                documents: Number(chosen.payload.counts.docs),
                bytes: chosen.payload.segments.reduce(
                    (total, segment) => total + Number(segment.byteLength),
                    0
                ),
            });
        }
        // The cut also stops the fetches in flight; a fetch it failed is
        // the cut, not a bootstrap failure.
        const fetchSignal = cut ? AbortSignal.any([signal, cut]) : signal;
        const segments = await mapWithConcurrency(
            chosen.payload.segments,
            config.segmentFetchConcurrency,
            async (ref) => {
                if (isCut()) {
                    throw new Error(BOOTSTRAP_CUT_REASON);
                }
                const bytes = (await (this.node.services.blocks as any).get(
                    ref.cid,
                    {
                        remote: {
                            timeout: config.discoveryTimeoutMs * 4,
                            signal: fetchSignal,
                            ...(connectedPeers.length > 0
                                ? { from: connectedPeers }
                                : {}),
                        },
                    }
                )) as Uint8Array | undefined;
                if (!bytes) {
                    throw new SharedFsError(
                        "EIO",
                        `bootstrap segment unavailable: ${ref.cid}`
                    );
                }
                // Bind fetched bytes to the SIGNED manifest, not transport.
                if (sha256Base64Sync(bytes) !== ref.sha256) {
                    throw new SharedFsError(
                        "EIO",
                        `bootstrap segment hash mismatch: ${ref.cid}`
                    );
                }
                const segment = deserialize(bytes, SnapshotSegment);
                if (segment.entries.length !== ref.docCount) {
                    throw new SharedFsError(
                        "EIO",
                        `bootstrap segment count mismatch: ${ref.cid}`
                    );
                }
                if (this.bootstrapTelemetry) {
                    fetchedSegmentBytes += bytes.byteLength;
                }
                return segment;
            }
        ).catch((error) => {
            if (isCut()) {
                return undefined;
            }
            throw error;
        });
        throwIfAborted();
        if (!segments || isCut()) {
            return false;
        }
        if (this.bootstrapTelemetry) {
            const clockMs = this.bootstrapTelemetryNow!();
            this.emitBootstrapTelemetry({
                type: "segments-fetch:end",
                atMs: this.bootstrapTelemetryElapsed(clockMs),
                durationMs: this.bootstrapTelemetryDuration(
                    this.bootstrapTelemetrySegmentsStartedAtMs ?? clockMs,
                    clockMs
                ),
                segments: segments.length,
                documents: segments.reduce(
                    (total, segment) => total + segment.entries.length,
                    0
                ),
                bytes: fetchedSegmentBytes,
            });
            this.bootstrapTelemetryOverlayInstallStartedAtMs = clockMs;
            this.emitBootstrapTelemetry({
                type: "overlay-install:start",
                atMs: this.bootstrapTelemetryElapsed(clockMs),
                documents: Number(chosen.payload.counts.docs),
            });
        }
        // Install, chunked with OCCASIONAL yields: each burst is tens of
        // milliseconds of pure CPU, and yielding per segment would make
        // the install queue 256 macrotask hops behind the concurrently
        // running log ingest.
        let sinceYield = 0;
        for (const segment of segments) {
            throwIfAborted();
            for (const doc of segment.entries) {
                if (
                    !(doc instanceof NamingEvent) &&
                    !(doc instanceof FileVersion)
                ) {
                    throw new SharedFsError(
                        "EIO",
                        "bootstrap segment contains a non-metadata document"
                    );
                }
                if (!structurallyValidEntry(doc)) {
                    throw new SharedFsError(
                        "EIO",
                        "bootstrap segment contains a structurally invalid document"
                    );
                }
                if (
                    doc instanceof NamingEvent &&
                    doc.nodeId.startsWith("dir:") &&
                    this.sealedIgnoredNames.includes(doc.name)
                ) {
                    // A converged donor cannot hold sealed-name dirs
                    // (its own ingest bounces them); a snapshot carrying
                    // one is invalid.
                    throw new SharedFsError(
                        "EIO",
                        "bootstrap segment contains a sealed artifact-ignore directory"
                    );
                }
                this.installOverlayDoc(doc);
            }
            if (++sinceYield >= 16) {
                sinceYield = 0;
                await new Promise((resolve) => setImmediate(resolve));
                throwIfAborted();
                if (isCut()) {
                    return false;
                }
            }
        }
        throwIfAborted();
        if (isCut()) {
            return false;
        }
        this.bootstrapManifestMeta = {
            authorKey: chosen.authorKey,
            snapshotSeq: chosen.payload.snapshotSeq,
            createdAtWallMs: chosen.payload.createdAtWallMs,
            ageMs: this.clock() - Number(chosen.payload.createdAtWallMs),
            docs: chosen.payload.counts.docs,
        };
        return true;
    }

    private installOverlayDoc(doc: NamingEvent | FileVersion) {
        if (this.overlayDocs.has(doc.id)) {
            return; // idempotent across marker resumes
        }
        this.overlayDocs.set(doc.id, doc);
        if (doc instanceof NamingEvent) {
            const row = namingRowOf(doc);
            let bucket = this.overlayNaming.get(doc.nodeId);
            if (!bucket) {
                bucket = new Map();
                this.overlayNaming.set(doc.nodeId, bucket);
            }
            bucket.set(doc.id, row);
            let sweep = this.overlaySweep.get(doc.parentId);
            if (!sweep) {
                sweep = new Map();
                this.overlaySweep.set(doc.parentId, sweep);
            }
            sweep.set(doc.id, row);
            this.overlayPending.set(doc.id, {
                nodeId: doc.nodeId,
                kind: "naming",
            });
        } else {
            let bucket = this.overlayVersions.get(doc.nodeId);
            if (!bucket) {
                bucket = new Map();
                this.overlayVersions.set(doc.nodeId, bucket);
            }
            bucket.set(doc.id, versionRowOf(doc));
            this.overlayPending.set(doc.id, {
                nodeId: doc.nodeId,
                kind: "file-version",
            });
        }
    }

    // Overlay union helpers: called ONLY from the enumerated read points.
    private overlayUnionNaming(
        nodeId: string,
        rows: NamingLike[]
    ): NamingLike[] {
        if (this.bootstrapPhase !== "overlay-active") {
            return rows;
        }
        const bucket = this.overlayNaming.get(nodeId);
        if (!bucket || bucket.size === 0) {
            return rows;
        }
        const seen = new Set(rows.map((row) => row.id));
        const merged = [...rows];
        for (const [id, row] of bucket) {
            if (!seen.has(id)) {
                merged.push(row);
            }
        }
        return merged;
    }

    private overlayUnionVersions(
        nodeId: string,
        rows: VersionLike[]
    ): VersionLike[] {
        if (this.bootstrapPhase !== "overlay-active") {
            return rows;
        }
        const bucket = this.overlayVersions.get(nodeId);
        if (!bucket || bucket.size === 0) {
            return rows;
        }
        const seen = new Set(rows.map((row) => row.id));
        const merged = [...rows];
        for (const [id, row] of bucket) {
            if (!seen.has(id)) {
                merged.push(row);
            }
        }
        return merged;
    }

    private overlayUnionSweep(
        parentId: string,
        rows: NamingLike[]
    ): NamingLike[] {
        if (this.bootstrapPhase !== "overlay-active") {
            return rows;
        }
        const bucket = this.overlaySweep.get(parentId);
        if (!bucket || bucket.size === 0) {
            return rows;
        }
        const seen = new Set(rows.map((row) => row.id));
        const merged = [...rows];
        for (const [id, row] of bucket) {
            if (!seen.has(id)) {
                merged.push(row);
            }
        }
        return merged;
    }

    /** overlayUnionSweep restricted to one name (slot lookups). */
    private overlayUnionSlot(
        parentId: string,
        name: string,
        rows: NamingLike[]
    ): NamingLike[] {
        if (this.bootstrapPhase !== "overlay-active") {
            return rows;
        }
        const bucket = this.overlaySweep.get(parentId);
        if (!bucket || bucket.size === 0) {
            return rows;
        }
        const seen = new Set(rows.map((row) => row.id));
        const merged = [...rows];
        for (const [id, row] of bucket) {
            if (row.name === name && !seen.has(id)) {
                merged.push(row);
            }
        }
        return merged;
    }

    /**
     * Convergence tracking: a snapshot document is covered by arrival or
     * removal (change events drain overlayPending directly) or by
     * supersession — the pending id appears in the ancestor closure of a
     * locally present row (a descendant proves it was superseded and may
     * legitimately have been retired network-wide); a bare strictly-
     * deeper row counts only for single-head nodes, where the one branch
     * makes depth imply descent. Known limitation: a node PURGED
     * network-wide between snapshot and join leaves its pending entries
     * undrainable and takes the retirement-timeout path — unreachable
     * under default configs (GC grace 3d >> snapshot staleness cap 2h);
     * deployments shortening graceMs below maxSnapshotAgeMs +
     * retirementTimeoutMs accept that detour.
     */
    private startRetirementTracking(
        generation: number = this.openGeneration,
        signal?: AbortSignal
    ) {
        this.supersessionTimer = setInterval(() => {
            void this.supersessionSweep(generation, signal).catch(() => {});
        }, SUPERSESSION_SWEEP_MS);
        (this.supersessionTimer as any)?.unref?.();
        this.bootstrapTimers.push(
            setTimeout(() => {
                if (
                    generation === this.openGeneration &&
                    !signal?.aborted &&
                    this.bootstrapPhase === "overlay-active"
                ) {
                    this.retireOverlay(false, generation);
                }
            }, this.bootstrapConfig.retirementTimeoutMs)
        );
        // Replication can cover snapshot ids before segment installation has
        // populated overlayPending, and a verified empty snapshot starts at
        // zero. Reconcile once now instead of waiting for the first 5s tick;
        // the normal large-stream throttle still applies.
        void this.supersessionSweep(generation, signal).catch(() => {});
    }

    private async supersessionSweep(
        generation: number = this.openGeneration,
        signal?: AbortSignal
    ) {
        const active = () =>
            generation === this.openGeneration &&
            !signal?.aborted &&
            this.bootstrapPhase === "overlay-active";
        if (!active() || this.sweepRunningGeneration === generation) {
            return;
        }
        if (this.overlayPending.size === 0) {
            this.maybeRetireVerified(generation, signal);
            return;
        }
        // While REMOTE arrivals are streaming, coverage comes from change
        // events for free; the batched query sweep only runs once the
        // stream is quiet or the residue is small. The joiner's own
        // writes must not postpone it.
        if (
            this.overlayPending.size > 5000 &&
            this.clock() - this.lastRemoteArrivalMs < SUPERSESSION_SWEEP_MS
        ) {
            return;
        }
        this.sweepRunningGeneration = generation;
        try {
            await this.supersessionSweepInner(generation, signal);
        } finally {
            // An older sweep may finish after reopen has installed and begun
            // a newer one. Only the generation that owns the marker clears it.
            if (this.sweepRunningGeneration === generation) {
                this.sweepRunningGeneration = undefined;
            }
        }
    }

    private async supersessionSweepInner(
        generation: number,
        signal?: AbortSignal
    ) {
        const active = () =>
            generation === this.openGeneration &&
            !signal?.aborted &&
            this.bootstrapPhase === "overlay-active";
        if (!active()) {
            return;
        }
        const byNode = new Map<string, Map<string, string>>(); // nodeId -> pendingId -> kind
        for (const [id, pending] of this.overlayPending) {
            let bucket = byNode.get(pending.nodeId);
            if (!bucket) {
                bucket = new Map();
                byNode.set(pending.nodeId, bucket);
            }
            bucket.set(id, pending.kind);
        }
        const nodeIds = [...byNode.keys()];
        for (let i = 0; i < nodeIds.length; i += HEAD_QUERY_BATCH) {
            if (!active()) {
                return;
            }
            const batch = nodeIds.slice(i, i + HEAD_QUERY_BATCH);
            const rows = await this.queryRows([
                batch.length === 1
                    ? new StringMatch({ key: "nodeId", value: batch[0] })
                    : new Or(
                          batch.map(
                              (nodeId) =>
                                  new StringMatch({
                                      key: "nodeId",
                                      value: nodeId,
                                  })
                          )
                      ),
            ]);
            if (!active()) {
                return;
            }
            const present = new Set<string>();
            const rowsByNodeKind = new Map<string, any[]>();
            for (const row of rows) {
                present.add(row.id);
                const key = `${row.nodeId}:${row.kind}`;
                let bucket = rowsByNodeKind.get(key);
                if (!bucket) {
                    bucket = [];
                    rowsByNodeKind.set(key, bucket);
                }
                bucket.push(row);
            }
            // Ancestor closure of the locally present rows: every id a
            // present row references, walked transitively through present
            // intermediates. Membership proves the pending head was
            // superseded by a DESCENDANT (a deeper row on a sibling
            // branch proves nothing — genuine conflict heads must wait
            // for the arrival cover).
            const closureOf = (key: string): Set<string> => {
                const bucket = rowsByNodeKind.get(key) ?? [];
                const byId = new Map(bucket.map((row) => [row.id, row]));
                const referenced = new Set<string>();
                const queue: any[] = [...bucket];
                while (queue.length > 0) {
                    const row = queue.pop();
                    for (const ref of row.causalRefs ?? []) {
                        if (referenced.has(ref)) {
                            continue;
                        }
                        referenced.add(ref);
                        const parent = byId.get(ref);
                        if (parent) {
                            queue.push(parent);
                        }
                    }
                }
                return referenced;
            };
            const closures = new Map<string, Set<string>>();
            for (const nodeId of batch) {
                for (const [pendingId, kind] of byNode.get(nodeId) ?? []) {
                    const rowKind =
                        kind === "naming" ? "naming" : "file-version";
                    const key = `${nodeId}:${rowKind}`;
                    let closure = closures.get(key);
                    if (!closure) {
                        closure = closureOf(key);
                        closures.set(key, closure);
                    }
                    // A compacted chain can break the closure walk; the
                    // depth fallback stays sound only when the node has a
                    // SINGLE union head (one branch: strictly deeper
                    // implies descendant).
                    const overlayRow =
                        kind === "naming"
                            ? this.overlayNaming.get(nodeId)?.get(pendingId)
                            : this.overlayVersions.get(nodeId)?.get(pendingId);
                    let depthCovered = false;
                    if (overlayRow) {
                        const localRows = rowsByNodeKind.get(key) ?? [];
                        const union = [
                            ...localRows.map((row) =>
                                kind === "naming"
                                    ? namingRowOf(row)
                                    : versionRowOf(row)
                            ),
                            ...((kind === "naming"
                                ? [
                                      ...(this.overlayNaming
                                          .get(nodeId)
                                          ?.values() ?? []),
                                  ]
                                : [
                                      ...(this.overlayVersions
                                          .get(nodeId)
                                          ?.values() ?? []),
                                  ]) as any[]),
                        ];
                        const deduped = [
                            ...new Map(
                                union.map((row) => [row.id, row])
                            ).values(),
                        ];
                        const heads =
                            kind === "naming"
                                ? (computeNamingState(nodeId, deduped as any)
                                      ?.heads ?? [])
                                : this.contentHeads(deduped as any);
                        if (heads.length === 1) {
                            const localMax = localRows.reduce(
                                (max: bigint, row: any) => {
                                    const depth = BigInt(row.causalDepth ?? 0);
                                    return depth > max ? depth : max;
                                },
                                0n
                            );
                            depthCovered = localMax > overlayRow.causalDepth;
                        }
                    }
                    if (
                        present.has(pendingId) ||
                        closure.has(pendingId) ||
                        depthCovered
                    ) {
                        this.overlayPending.delete(pendingId);
                    }
                }
            }
            await new Promise((resolve) => setImmediate(resolve));
            if (!active()) {
                return;
            }
        }
        if (active() && this.overlayPending.size === 0) {
            this.maybeRetireVerified(generation, signal);
        }
    }

    private maybeRetireVerified(
        generation: number = this.openGeneration,
        signal?: AbortSignal,
        rearm = false
    ) {
        if (
            generation !== this.openGeneration ||
            signal?.aborted ||
            this.bootstrapPhase !== "overlay-active" ||
            this.overlayPending.size !== 0
        ) {
            return;
        }
        this.emitPendingDrainedOnce();
        if (this.verifiedRetirementTimer) {
            if (!rearm) {
                return;
            }
            clearTimeout(this.verifiedRetirementTimer);
            this.verifiedRetirementTimer = undefined;
        }
        // One guard-coalescing window plus a double check: retirement must
        // not race a burst of arrivals.
        const timer = setTimeout(() => {
            // A cleared timer can already be queued when close/reopen installs
            // a replacement. Never let the stale callback clear or retire the
            // newer generation's overlay.
            if (this.verifiedRetirementTimer !== timer) {
                return;
            }
            this.verifiedRetirementTimer = undefined;
            if (
                generation === this.openGeneration &&
                !signal?.aborted &&
                this.bootstrapPhase === "overlay-active" &&
                this.overlayPending.size === 0
            ) {
                this.retireOverlay(true, generation);
            }
        }, RETIRE_DOUBLE_CHECK_MS);
        this.verifiedRetirementTimer = timer;
        (timer as any)?.unref?.();
    }

    private retireOverlay(
        verified: boolean,
        generation: number = this.openGeneration
    ) {
        if (generation !== this.openGeneration) {
            return;
        }
        if (this.verifiedRetirementTimer) {
            clearTimeout(this.verifiedRetirementTimer);
            this.verifiedRetirementTimer = undefined;
        }
        this.overlayNaming = new Map();
        this.overlayVersions = new Map();
        this.overlaySweep = new Map();
        this.overlayDocs = new Map();
        this.overlayPending = new Map();
        // The row caches were filled from union reads while the overlay
        // was active; an epoch bump alone is not enough (warm buckets are
        // never re-validated on read), so clear them outright.
        this.versionRowCache = new Map();
        this.headMetaMemo = new Map();
        this.namingRowCache = new Map();
        this.slotSweepCache = new Map();
        this.slotPointCache = new BoundedSlotPointCache();
        this.cacheGlobalEpoch++;
        if (this.supersessionTimer) {
            clearInterval(this.supersessionTimer);
            this.supersessionTimer = undefined;
        }
        if (verified) {
            this.setBootstrapPhase("converged");
            this.bootstrapVerified = true;
            this.setGuardArmed(this.viewProven);
            this.emitOverlayRetiredOnce(true);
            void this.writeBootstrapState(
                { bootstrap: null },
                generation
            ).catch(() => {});
            this.events.dispatchEvent(
                new CustomEvent("bootstrap:converged", {
                    detail: { verified: true },
                })
            );
            this.resolveBootstrapWaiters({ verified: true });
            // Verified retirement is view-neutral by the coverage rules;
            // the resync is insurance against the outright cache clear.
            this.watchHub?.resyncAll("data", "bootstrap:end");
            this.emitNamespaceReset();
            this.changesetHub?.overlayRetired();
        } else {
            // Timeout: the local store is a valid lagging-replica view —
            // no worse than a plain join mid-sync — but Guard D stays
            // disarmed and GC gated until this open's readiness proof
            // (endUnverifiedPosture) or, failing one, quiescence.
            this.setBootstrapPhase("unverified");
            this.emitOverlayRetiredOnce(false);
            void this.writeBootstrapState(
                { bootstrap: "unverified" },
                generation
            ).catch(() => {});
            this.startQuiescenceChecker(generation);
            this.events.dispatchEvent(
                new CustomEvent("bootstrap:converged", {
                    detail: { verified: false },
                })
            );
            this.resolveBootstrapWaiters({ verified: false });
            // Honest view shrink: unproven overlay docs left the served
            // tree. Latched — the posture's end dispatches this too.
            this.watchHub?.resyncAll("overlay-timeout", "bootstrap:end");
            this.emitNamespaceReset();
            this.changesetHub?.overlayRetired();
        }
    }

    /**
     * Post-timeout arming for an open that has not proven its view: Guard
     * D and GC come back only when the store has been quiet (no document
     * arrivals for a full window) on two consecutive checks — an honest
     * heuristic, still strictly stronger than today's config-only arming.
     * A readiness proof ends the posture first (endUnverifiedPosture
     * clears this timer).
     */
    private startQuiescenceChecker(
        generation: number = this.openGeneration,
        signal: AbortSignal | undefined = this.bootstrapAbortController?.signal
    ) {
        const lifecycleRequestGeneration = this.lifecycleRequestGeneration;
        if (
            generation !== this.openGeneration ||
            lifecycleRequestGeneration !== this.lifecycleRequestGeneration ||
            signal?.aborted
        ) {
            return;
        }
        if (this.quiescenceTimer) {
            clearInterval(this.quiescenceTimer);
            this.quiescenceTimer = undefined;
        }
        this.quiescentChecks = 0;
        const timer = setInterval(() => {
            // clearInterval cannot retract a callback already queued by the
            // event loop. Ownership must match before it can touch state.
            if (this.quiescenceTimer !== timer) return;
            const active =
                generation === this.openGeneration &&
                lifecycleRequestGeneration ===
                    this.lifecycleRequestGeneration &&
                !signal?.aborted;
            if (!active || this.bootstrapPhase !== "unverified") {
                clearInterval(timer);
                if (this.quiescenceTimer === timer) {
                    this.quiescenceTimer = undefined;
                }
                return;
            }
            const quiet =
                this.clock() - this.lastArrivalMs > QUIESCENCE_WINDOW_MS;
            this.quiescentChecks = quiet ? this.quiescentChecks + 1 : 0;
            if (this.quiescentChecks >= 2) {
                clearInterval(timer);
                if (this.quiescenceTimer !== timer) return;
                this.quiescenceTimer = undefined;
                this.setBootstrapPhase("converged");
                this.setGuardArmed(this.viewProven);
                void this.writeBootstrapState(
                    { bootstrap: null },
                    generation
                ).catch(() => {});
                this.events.dispatchEvent(
                    new CustomEvent("bootstrap:converged", {
                        detail: { verified: false },
                    })
                );
                this.resolveBootstrapWaiters({ verified: false });
                this.watchHub?.resyncAll("overlay-timeout", "bootstrap:end");
                this.emitNamespaceReset();
                this.changesetHub?.overlayRetired();
            }
        }, QUIESCENCE_CHECK_INTERVAL_MS);
        this.quiescenceTimer = timer;
        (timer as any)?.unref?.();
    }

    /**
     * Whole-store conflict/changeset scans bypass the overlay's read
     * points; while the overlay is active they would report a different
     * world than the tree view, so they are gated (see
     * BootstrapPendingError).
     */
    private assertNotBootstrapPartial(
        operation: string,
        allowPartial: boolean | undefined
    ) {
        if (this.bootstrapPhase === "overlay-active" && !allowPartial) {
            throw new BootstrapPendingError(operation);
        }
    }

    private resolveBootstrapWaiters(result: { verified: boolean }) {
        const waiters = this.bootstrapWaiters.splice(0);
        for (const waiter of waiters) {
            waiter(result);
        }
    }

    bootstrapStatus(): BootstrapStatus {
        return {
            phase: this.bootstrapPhase,
            snapshotCoverageVerified:
                this.bootstrapPhase === "converged" && this.bootstrapVerified,
            writeReady:
                this.writesReady && !this.writeReadinessLifecycleBlocked,
            partialWriteOverride: this.partialWriteOverride,
            writeReadinessSource: this.writeReadinessSource,
            manifest: this.bootstrapManifestMeta
                ? {
                      ...this.bootstrapManifestMeta,
                      ageMs:
                          this.clock() -
                          Number(this.bootstrapManifestMeta.createdAtWallMs),
                  }
                : undefined,
            pendingDocs: this.overlayPending.size,
            guardArmed: this.guardArmed,
            lastFailure: this.bootstrapFailure,
            readiness: this.readinessStatus(),
            freshness: this.freshnessStatus(),
        };
    }

    /**
     * The freshness check of a warm full-replica open (`off` for a warm
     * reopen under allowPartialWrites, which runs none); undefined for
     * every other open and after close.
     */
    private freshnessStatus(): FreshnessStatus | undefined {
        const runtime = this.readinessRuntime;
        if (!runtime || !this.readinessWarmOpen) return undefined;
        if (this.partialWriteOverride) {
            return {
                state: "off",
                required: 0,
                contained: [],
                excluded: [],
                silent: [],
                gaps: [],
                unconfirmed: [],
                requests: 0,
            };
        }
        return runtime.freshnessStatus();
    }

    /** The readiness join's snapshot, when this open runs one. */
    private readinessStatus(): ReadinessStatus | undefined {
        return this.readinessRuntime?.status({
            writeReady:
                this.writesReady && !this.writeReadinessLifecycleBlocked,
            // The predicate's own clause, so status and decision agree.
            phaseSettled: this.readinessPhaseSettled(),
        });
    }

    /**
     * Resolve when this handle may accept mutations. Fresh full replicas
     * resolve after the readiness proof (design 2.2) is persisted, or
     * after assumeComplete(); new creators, proven warm reopens, and
     * explicit allowPartialWrites overrides resolve immediately. A warm
     * reopen under `writeReadiness.requireFreshOnReopen` resolves when its
     * freshness check held, or after assumeComplete().
     * Closing/reopening rejects outstanding waiters. While a fresh join
     * waits, `onProgress` gets its readiness snapshot at once and on every
     * `readiness:progress` event, until the wait settles.
     */
    awaitWriteReady(options: AwaitWriteReadyOptions = {}): Promise<void> {
        // Above Node's timer limit the timeout would fire after 1 ms.
        if (
            options.timeout !== undefined &&
            (!Number.isFinite(options.timeout) ||
                options.timeout <= 0 ||
                options.timeout > MAX_TIMER_DELAY_MS)
        ) {
            throw new SharedFsError(
                "EINVAL",
                `awaitWriteReady timeout must be a positive number of milliseconds no greater than ${MAX_TIMER_DELAY_MS}`
            );
        }
        if (this.writeReadinessLifecycleBlocked) {
            return Promise.reject(
                new SharedFsError(
                    "ECLOSED",
                    "filesystem lifecycle changed while awaiting write readiness"
                )
            );
        }
        if (this.writesReady) {
            return Promise.resolve();
        }
        return new Promise((resolve, reject) => {
            let timer: ReturnType<typeof setTimeout> | undefined;
            let settled = false;
            const waiters = this.writeReadinessWaiters;
            // Untyped: `readiness:progress` is not in ProgramEvents.
            const events: EventTarget = this.events;
            const onProgress = options.onProgress;
            const progress = (readiness: ReadinessStatus) => {
                if (settled) return;
                try {
                    onProgress?.(readiness);
                } catch {
                    // Diagnostic: the caller's error never ends the wait.
                }
            };
            const onProgressEvent = (event: Event) =>
                progress((event as CustomEvent<ReadinessStatus>).detail);
            function cleanup() {
                if (timer) {
                    clearTimeout(timer);
                    timer = undefined;
                }
                options.signal?.removeEventListener("abort", onAbort);
                if (onProgress) {
                    events.removeEventListener(
                        "readiness:progress",
                        onProgressEvent
                    );
                }
                const index = waiters.indexOf(waiter);
                if (index >= 0) {
                    waiters.splice(index, 1);
                }
            }
            function settleResolve() {
                if (settled) return;
                settled = true;
                cleanup();
                resolve();
            }
            function settleReject(error: unknown) {
                if (settled) return;
                settled = true;
                cleanup();
                reject(error);
            }
            const onAbort = () =>
                settleReject(
                    options.signal?.reason ??
                        new SharedFsError(
                            "ECLOSED",
                            "awaitWriteReady was aborted"
                        )
                );
            const waiter = { resolve: settleResolve, reject: settleReject };
            waiters.push(waiter);
            if (onProgress) {
                events.addEventListener("readiness:progress", onProgressEvent);
                let readiness: ReadinessStatus | undefined;
                try {
                    readiness = this.readinessStatus();
                } catch {
                    // No first snapshot; the events still come.
                }
                if (readiness) progress(readiness);
            }
            if (options.timeout !== undefined) {
                const timeout = options.timeout;
                timer = setTimeout(() => {
                    // The snapshot says which peers it still waited for.
                    let readiness: ReadinessStatus | undefined;
                    try {
                        readiness = this.readinessStatus();
                    } catch {
                        // The timeout itself must still reject.
                    }
                    try {
                        this.emitWriteReadyTimeout(timeout, readiness);
                    } catch {
                        // As above.
                    }
                    settleReject(new SharedFsWriteReadyTimeoutError(readiness));
                }, timeout);
                (timer as any)?.unref?.();
            }
            options.signal?.addEventListener("abort", onAbort, {
                once: true,
            });
            if (options.signal?.aborted) {
                onAbort();
            }
        });
    }

    /**
     * Operator escape (design D11 and section 7): declares this fresh full
     * replica's view complete and makes it writable now, for a filesystem
     * whose readiness join cannot finish (no peer, only gated or partial
     * peers, a peer that stays silent). The caller asserts what the join
     * could not prove: rows only an absent peer holds are not here. Persists
     * source `operator` (a later reopen is warm), proves the view so Guard D
     * arms, dispatches `write:ready` and resolves pending awaitWriteReady()
     * calls; peers that asked this replica get a READY notice.
     *
     * Refused with EINVAL on an observer or partial replica, and under
     * allowPartialWrites (that open opted into partial semantics; reopen
     * without it). Waits for the bootstrap decision, then refuses with
     * EAGAIN while a snapshot overlay is fetching or active. ECLOSED once
     * a close or reopen began. A no-op when already writable (the source
     * is kept), also in the unverified posture, which a warm reopen keeps
     * until the quiet period. On a handle not yet writable it acts there
     * and ends the posture, as a proof does (the overlay is gone; the
     * caller vouches for the store). A warm reopen that
     * `writeReadiness.requireFreshOnReopen` holds gated until its freshness
     * check is released the same way (M2): `operator` replaces the source
     * it persisted, and the check goes on for its label.
     */
    async assumeComplete(): Promise<void> {
        const closed = () =>
            new SharedFsError(
                "ECLOSED",
                "filesystem lifecycle changed before assumeComplete"
            );
        if (this.writeReadinessLifecycleBlocked) throw closed();
        if (!this.isFullReplica()) {
            throw new SharedFsError(
                "EINVAL",
                "assumeComplete needs a full replica; an observer or partial replica never becomes writable"
            );
        }
        if (this.partialWriteOverride) {
            throw new SharedFsError(
                "EINVAL",
                "assumeComplete is refused under allowPartialWrites; reopen without it"
            );
        }
        if (this.writesReady) return;
        const generation = this.openGeneration;
        const lifecycleRequestGeneration = this.lifecycleRequestGeneration;
        const current = () =>
            !this.writeReadinessLifecycleBlocked &&
            generation === this.openGeneration &&
            lifecycleRequestGeneration === this.lifecycleRequestGeneration;
        // A background bootstrap decides the phase; its failure is the
        // phase's concern, not this call's.
        await Promise.resolve(this.bootstrapDecision).catch(() => {});
        if (!current()) throw closed();
        if (
            this.bootstrapPhase === "fetching" ||
            this.bootstrapPhase === "overlay-active"
        ) {
            throw new SharedFsWritePendingError(
                "assumeComplete",
                this.bootstrapPhase
            );
        }
        await this.serializeWriteReadinessTransition(async () => {
            if (!current()) throw closed();
            if (this.writesReady || !this.writeReadinessRequired) return;
            await this.commitWriteReady(generation, "operator");
        });
    }

    /**
     * Wait until any active snapshot overlay retires. `verified` narrowly
     * means the accepted snapshot's ids were covered before retirement; it is
     * false when bootstrap is off/plain-join or retirement was unverified.
     * A bootstrap still deciding whether to run is waited for.
     */
    awaitBootstrapConverged(): Promise<{ verified: boolean }> {
        if (this.bootstrapPhase === "off") {
            // A candidate open decides in the background after open()
            // returns, and stays "off" until its index probe answers
            // (contentStoredBeforeOpen), which queues behind whatever else
            // reads the index. "off" is only an answer once that decision
            // has settled; a reopen's decision is joined in turn.
            const decision = this.bootstrapDecision;
            const decided = (): Promise<{ verified: boolean }> =>
                this.bootstrapPhase === "off" &&
                this.bootstrapDecision === decision
                    ? Promise.resolve({ verified: false })
                    : this.awaitBootstrapConverged();
            return Promise.resolve(decision).then(decided, decided);
        }
        if (this.bootstrapPhase === "converged") {
            return Promise.resolve({ verified: this.bootstrapVerified });
        }
        if (this.bootstrapPhase === "unverified") {
            // The overlay is already retired; only the arming heuristic
            // remains. Resolving immediately keeps callers (the CLI most
            // visibly) from blocking on a multi-minute quiescence wait.
            return Promise.resolve({ verified: false });
        }
        return new Promise((resolve) => {
            this.bootstrapWaiters.push(resolve);
        });
    }

    private validatePrepareForDisposalOptions(
        options: PrepareForDisposalOptions,
        name = "prepareForDisposal"
    ) {
        if (
            !options ||
            !Number.isSafeInteger(options.minAcks) ||
            options.minAcks <= 0
        ) {
            throw new SharedFsError(
                "EINVAL",
                `${name} requires a positive integer minAcks`
            );
        }
        if (
            options.timeout !== undefined &&
            (!Number.isFinite(options.timeout) ||
                options.timeout <= 0 ||
                options.timeout > MAX_TIMER_DELAY_MS)
        ) {
            throw new SharedFsError(
                "EINVAL",
                `${name} timeout must be a positive number no greater than ${MAX_TIMER_DELAY_MS}`
            );
        }
    }

    private throwIfDisposalInterrupted(
        options: PrepareForDisposalOptions,
        deadline: number | undefined,
        context: MaintenanceContext
    ) {
        if (options.signal?.aborted) {
            throw (
                options.signal.reason ?? new Error("Disposal barrier aborted")
            );
        }
        if (deadline !== undefined && Date.now() >= deadline) {
            throw this.disposalTimeoutError(options);
        }
        this.throwIfMaintenanceInactive(context);
    }

    private disposalTimeoutError(
        options: PrepareForDisposalOptions & { label?: string }
    ) {
        return new SharedFsError(
            "ETIMEDOUT",
            `Timed out ${options.label ?? "preparing the filesystem for disposal"} with minAcks ${options.minAcks}`
        );
    }

    /**
     * Removed live metadata remains recoverable while Guard D owns its
     * materialized value. Never certify the index gap before that deferred
     * resurrection decision has settled; callers can safely retry afterward.
     */
    private throwIfDisposalGuardUnsettled() {
        if (
            !this.guardArmed ||
            this.guardIngestBusy > 0 ||
            this.guardFlushBusy ||
            this.pendingGuardVersions.size > 0 ||
            this.pendingGuardNaming.size > 0
        ) {
            throw new SharedFsError(
                "EIO",
                "filesystem resurrection guard is still settling removed live metadata; keep the source machine and retry"
            );
        }
    }

    /** Bound local reads/queues as well as Peerbit's receipt settlement. */
    private awaitDisposalStep<T>(
        promise: Promise<T>,
        options: PrepareForDisposalOptions,
        deadline: number | undefined,
        context: MaintenanceContext
    ): Promise<T> {
        this.throwIfDisposalInterrupted(options, deadline, context);
        // A caller deadline may stop waiting before the local read/queue does.
        // Keep the underlying operation enrolled so lifecycle teardown still
        // joins it before closing the backing stores.
        const settledPromise = this.trackMaintenanceTask(promise);
        return new Promise<T>((resolve, reject) => {
            let settled = false;
            let timer: ReturnType<typeof setTimeout> | undefined;
            const cleanup = () => {
                if (timer) {
                    clearTimeout(timer);
                }
                options.signal?.removeEventListener("abort", onAbort);
                context.signal.removeEventListener("abort", onLifecycleAbort);
            };
            const resolveOnce = (value: T) => {
                if (settled) return;
                try {
                    this.throwIfDisposalInterrupted(options, deadline, context);
                } catch (error) {
                    rejectOnce(error);
                    return;
                }
                settled = true;
                cleanup();
                resolve(value);
            };
            const rejectOnce = (error: unknown) => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(error);
            };
            const onAbort = () =>
                rejectOnce(
                    options.signal?.reason ??
                        new Error("Disposal barrier aborted")
                );
            const onLifecycleAbort = () =>
                rejectOnce(
                    context.signal.reason ??
                        new SharedFsError(
                            "ECLOSED",
                            "filesystem closed while preparing for disposal"
                        )
                );

            options.signal?.addEventListener("abort", onAbort, { once: true });
            context.signal.addEventListener("abort", onLifecycleAbort, {
                once: true,
            });
            if (deadline !== undefined) {
                timer = setTimeout(
                    () => rejectOnce(this.disposalTimeoutError(options)),
                    Math.max(0, deadline - Date.now())
                );
            }
            if (options.signal?.aborted) onAbort();
            if (context.signal.aborted) onLifecycleAbort();
            settledPromise.then(resolveOnce, (error) => {
                try {
                    this.throwIfMaintenanceInactive(context);
                } catch (lifecycleError) {
                    rejectOnce(lifecycleError);
                    return;
                }
                rejectOnce(error);
            });
        });
    }

    private disposalEntryRef(raw: any, description: string): DisposalEntryRef {
        if (typeof raw?.id !== "string" || raw.id.length === 0) {
            throw new SharedFsError(
                "EIO",
                `Cannot fence ${description}: its local index row has no id`
            );
        }
        const hash = raw.__context?.head;
        if (typeof hash !== "string" || hash.length === 0) {
            throw new SharedFsError(
                "EIO",
                `Cannot fence ${description} ${raw.id}: its exact local log head is unavailable`
            );
        }
        return { id: raw.id, hash };
    }

    private disposalChunkRefs(raw: IndexableSharedFsEntry): string[] {
        if (!Array.isArray(raw.chunkRefs)) {
            throw new SharedFsError(
                "EIO",
                `Cannot fence file-version head ${raw.id}: its chunk references are unavailable`
            );
        }
        for (const id of raw.chunkRefs) {
            if (typeof id !== "string" || id.length === 0) {
                throw new SharedFsError(
                    "EIO",
                    `Cannot fence file-version head ${raw.id}: it contains an invalid chunk reference`
                );
            }
        }
        return raw.chunkRefs;
    }

    /**
     * Capture the current recoverable state: every naming head (including
     * tombstones and conflicts), every content head, every distinct chunk
     * referenced by those content heads, and every surviving trust-log entry.
     * The latter includes live relation puts and CUT revocation tombstones.
     * Index rows retain each filesystem document's exact backing log hash; the
     * trust log already exposes its exact resident entries. The barrier sends
     * existing entries without a re-put or any other logical mutation.
     */
    private async captureDisposalClosure(
        options: PrepareForDisposalOptions,
        deadline: number | undefined,
        context: MaintenanceContext
    ): Promise<DisposalClosure> {
        this.throwIfDisposalInterrupted(options, deadline, context);
        const [rawNamingRows, rawVersionRows] = await this.awaitDisposalStep(
            Promise.all([
                this.queryRows([
                    new StringMatch({ key: "kind", value: "naming" }),
                ]),
                this.queryRows([
                    new StringMatch({ key: "kind", value: "file-version" }),
                ]),
            ]),
            options,
            deadline,
            context
        );
        this.throwIfDisposalInterrupted(options, deadline, context);

        const namingByNode = new Map<string, NamingLike[]>();
        const rawNamingById = new Map<string, any>();
        for (const raw of rawNamingRows) {
            const row = namingRowOf(raw);
            const bucket = namingByNode.get(row.nodeId) ?? [];
            bucket.push(row);
            namingByNode.set(row.nodeId, bucket);
            rawNamingById.set(row.id, raw);
        }
        const naming: DisposalEntryRef[] = [];
        for (const [nodeId, rows] of namingByNode) {
            for (const head of computeNamingState(nodeId, rows)?.heads ?? []) {
                const raw = rawNamingById.get(head.id);
                if (!raw) {
                    throw new SharedFsError(
                        "EIO",
                        `Cannot fence naming head ${head.id}: its local index row disappeared`
                    );
                }
                naming.push(this.disposalEntryRef(raw, "naming head"));
            }
        }

        const versionsByNode = new Map<string, VersionLike[]>();
        const rawVersionById = new Map<string, any>();
        for (const raw of rawVersionRows) {
            const row = versionRowOf(raw);
            const bucket = versionsByNode.get(row.nodeId) ?? [];
            bucket.push(row);
            versionsByNode.set(row.nodeId, bucket);
            rawVersionById.set(row.id, raw);
        }
        const versions: DisposalEntryRef[] = [];
        const chunkIds = new Set<string>();
        for (const rows of versionsByNode.values()) {
            for (const head of this.contentHeads(rows)) {
                const raw = rawVersionById.get(head.id);
                if (!raw) {
                    throw new SharedFsError(
                        "EIO",
                        `Cannot fence file-version head ${head.id}: its local index row disappeared`
                    );
                }
                versions.push(this.disposalEntryRef(raw, "file-version head"));
                for (const id of this.disposalChunkRefs(raw)) chunkIds.add(id);
            }
        }

        const chunks: DisposalEntryRef[] = [];
        const sortedChunkIds = [...chunkIds].sort(compareIds);
        for (let i = 0; i < sortedChunkIds.length; i += HEAD_QUERY_BATCH) {
            this.throwIfDisposalInterrupted(options, deadline, context);
            const batch = sortedChunkIds.slice(i, i + HEAD_QUERY_BATCH);
            const rows = await this.awaitDisposalStep(
                this.queryRows([
                    new StringMatch({ key: "kind", value: "file-chunk" }),
                    batch.length === 1
                        ? new StringMatch({ key: "id", value: batch[0] })
                        : new Or(
                              batch.map(
                                  (id) =>
                                      new StringMatch({ key: "id", value: id })
                              )
                          ),
                ]),
                options,
                deadline,
                context
            );
            const byId = new Map(rows.map((row) => [row.id, row]));
            for (const id of batch) {
                const raw = byId.get(id);
                if (!raw) {
                    throw new SharedFsError(
                        "EIO",
                        `Cannot fence current filesystem state: referenced chunk ${id} is missing locally`
                    );
                }
                chunks.push(this.disposalEntryRef(raw, "file chunk"));
            }
        }
        this.throwIfDisposalInterrupted(options, deadline, context);

        const trustEntries = this.trustGraph
            ? await this.awaitDisposalStep(
                  this.trustGraph.trustGraph.log.log.toArray(),
                  options,
                  deadline,
                  context
              )
            : [];
        const trust = trustEntries.map((entry) => {
            if (typeof entry?.hash !== "string" || entry.hash.length === 0) {
                throw new SharedFsError(
                    "EIO",
                    "Cannot fence trusted-writer state: a local trust-log entry has no hash"
                );
            }
            return {
                id: `trusted-writer log entry ${entry.hash}`,
                hash: entry.hash,
            };
        });
        this.throwIfDisposalInterrupted(options, deadline, context);

        naming.sort((a, b) => compareIds(a.id, b.id));
        versions.sort((a, b) => compareIds(a.id, b.id));
        return { chunks, versions, naming, trust };
    }

    private async deliverDisposalBatch(
        refs: DisposalEntryRef[],
        options: PrepareForDisposalOptions,
        deadline: number | undefined,
        progress: { confirmedEntries: number; receiptBatches: number },
        documents: Documents<any, any>,
        context: MaintenanceContext
    ) {
        if (refs.length === 0) {
            return;
        }
        this.throwIfDisposalInterrupted(options, deadline, context);
        const entries = await this.awaitDisposalStep(
            mapWithConcurrency(refs, CHUNK_IO_CONCURRENCY, async (ref) => {
                const entry = await documents.log.log.get(ref.hash);
                if (!entry || entry.hash !== ref.hash) {
                    throw new SharedFsError(
                        "EIO",
                        `Cannot fence ${ref.id}: exact local log entry ${ref.hash} is unavailable`
                    );
                }
                return entry;
            }),
            options,
            deadline,
            context
        );
        this.throwIfDisposalInterrupted(options, deadline, context);
        const remainingTimeout =
            deadline === undefined
                ? undefined
                : Math.max(1, deadline - Date.now());
        // Peerbit owns the receipt-phase deadline/abort so it can preserve
        // PersistedDeliveryError evidence instead of racing our generic local
        // step timer at the same deadline.
        const deliveryAbort = new AbortController();
        const deliverySignals = [context.signal, options.signal].filter(
            (signal): signal is AbortSignal => signal !== undefined
        );
        const abortDelivery = (event: Event) => {
            const signal = event.target as AbortSignal;
            if (!deliveryAbort.signal.aborted) {
                deliveryAbort.abort(signal.reason);
            }
        };
        for (const signal of deliverySignals) {
            signal.addEventListener("abort", abortDelivery, { once: true });
            if (signal.aborted && !deliveryAbort.signal.aborted) {
                deliveryAbort.abort(signal.reason);
            }
        }
        try {
            await documents.log.deliverPersistedEntries(entries, {
                target: "replicators",
                delivery: {
                    reliability: "persisted",
                    minAcks: options.minAcks,
                    timeout: remainingTimeout,
                    signal: deliveryAbort.signal,
                },
            });
        } finally {
            for (const signal of deliverySignals) {
                signal.removeEventListener("abort", abortDelivery);
            }
        }
        this.throwIfDisposalInterrupted(options, deadline, context);
        progress.confirmedEntries += refs.length;
        progress.receiptBatches++;
    }

    /**
     * Fence this full replica's current recoverable filesystem and trusted-
     * writer closure on `minAcks` distinct capable remote leaders per exact
     * entry. The caller must stop new writes and authorization changes before
     * calling and keep them stopped until the returned success has been acted
     * on. A filesystem or trust-state arrival during the fence rejects the
     * attempt instead of certifying a moving view.
     *
     * Receipts are per entry: different entries may be held by different
     * remote leader sets. This does not raise the replication degree, revoke
     * this machine's writer key, or promise permanent remote custody.
     */
    async prepareForDisposal(
        options: PrepareForDisposalOptions
    ): Promise<PrepareForDisposalResult> {
        this.assertSafeMaintenanceReady("prepareForDisposal");
        this.validatePrepareForDisposalOptions(options);
        if (!this.isFullReplica()) {
            throw new SharedFsError(
                "EINVAL",
                "prepareForDisposal requires a full replica (replicate: { factor: 1 })"
            );
        }
        if (this.disposalPreparationRunning) {
            throw new SharedFsError(
                "EINVAL",
                "prepareForDisposal is already running on this instance"
            );
        }

        const deadline =
            options.timeout === undefined
                ? undefined
                : Date.now() + options.timeout;
        const progress = { confirmedEntries: 0, receiptBatches: 0 };
        const context = this.currentMaintenanceContext("prepareForDisposal");
        this.disposalPreparationRunning = true;
        this.disposalPreparationRunningGeneration = context.generation;
        const run: Promise<PrepareForDisposalResult> =
            (async (): Promise<PrepareForDisposalResult> => {
                try {
                    // `open()` starts auto-bootstrap beside normal replication. Its
                    // first local-index probe intentionally leaves phase="off", so
                    // phase is meaningful only after this decision has settled.
                    await this.awaitDisposalStep(
                        this.bootstrapDecision,
                        options,
                        deadline,
                        context
                    );
                    if (
                        this.bootstrapPhase !== "off" &&
                        !(
                            this.bootstrapPhase === "converged" &&
                            this.bootstrapVerified
                        )
                    ) {
                        throw new SharedFsError(
                            "EINVAL",
                            "prepareForDisposal requires a fully verified local view; await verified bootstrap convergence before retrying"
                        );
                    }
                    // Drain an already-started writeBatch before choosing the closure.
                    // Other write APIs are guarded by the generation check below.
                    await this.awaitDisposalStep(
                        this.writeBatchChain,
                        options,
                        deadline,
                        context
                    );
                    this.throwIfDisposalInterrupted(options, deadline, context);
                    this.throwIfDisposalGuardUnsettled();
                    const generation = this.disposalContentGeneration;
                    const closure = await this.captureDisposalClosure(
                        options,
                        deadline,
                        context
                    );
                    this.throwIfDisposalGuardUnsettled();
                    if (this.disposalContentGeneration !== generation) {
                        throw new SharedFsError(
                            "EIO",
                            "filesystem content changed while capturing the disposal closure, or authorization state changed while capturing the disposal closure; quiesce writes, authorization changes, and replication, then retry"
                        );
                    }

                    for (
                        let i = 0;
                        i < closure.chunks.length;
                        i += DISPOSAL_CHUNK_BATCH_SIZE
                    ) {
                        await this.deliverDisposalBatch(
                            closure.chunks.slice(
                                i,
                                i + DISPOSAL_CHUNK_BATCH_SIZE
                            ),
                            options,
                            deadline,
                            progress,
                            this.entries,
                            context
                        );
                        this.throwIfDisposalGuardUnsettled();
                        if (this.disposalContentGeneration !== generation) {
                            throw new SharedFsError(
                                "EIO",
                                "filesystem content changed during the disposal barrier, or authorization state changed during the disposal barrier; quiesce writes, authorization changes, and replication, then retry"
                            );
                        }
                    }
                    for (const refs of [closure.versions, closure.naming]) {
                        for (
                            let i = 0;
                            i < refs.length;
                            i += DISPOSAL_METADATA_BATCH_SIZE
                        ) {
                            await this.deliverDisposalBatch(
                                refs.slice(i, i + DISPOSAL_METADATA_BATCH_SIZE),
                                options,
                                deadline,
                                progress,
                                this.entries,
                                context
                            );
                            this.throwIfDisposalGuardUnsettled();
                            if (this.disposalContentGeneration !== generation) {
                                throw new SharedFsError(
                                    "EIO",
                                    "filesystem content changed during the disposal barrier, or authorization state changed during the disposal barrier; quiesce writes, authorization changes, and replication, then retry"
                                );
                            }
                        }
                    }
                    if (closure.trust.length > 0) {
                        const trustDocuments = this.trustGraph
                            ?.trustGraph as Documents<any, any>;
                        if (!trustDocuments) {
                            throw new SharedFsError(
                                "EIO",
                                "trusted-writer state disappeared during the disposal barrier"
                            );
                        }
                        for (
                            let i = 0;
                            i < closure.trust.length;
                            i += DISPOSAL_METADATA_BATCH_SIZE
                        ) {
                            await this.deliverDisposalBatch(
                                closure.trust.slice(
                                    i,
                                    i + DISPOSAL_METADATA_BATCH_SIZE
                                ),
                                options,
                                deadline,
                                progress,
                                trustDocuments,
                                context
                            );
                            if (this.disposalContentGeneration !== generation) {
                                throw new SharedFsError(
                                    "EIO",
                                    "filesystem content changed during the disposal barrier, or authorization state changed during the disposal barrier; quiesce writes, authorization changes, and replication, then retry"
                                );
                            }
                        }
                    }

                    this.throwIfDisposalInterrupted(options, deadline, context);
                    if (this.disposalContentGeneration !== generation) {
                        throw new SharedFsError(
                            "EIO",
                            "filesystem content changed during the disposal barrier, or authorization state changed during the disposal barrier; quiesce writes, authorization changes, and replication, then retry"
                        );
                    }

                    const entries = {
                        chunks: closure.chunks.length,
                        versions: closure.versions.length,
                        naming: closure.naming.length,
                        trust: closure.trust.length,
                    };
                    const entryCount =
                        entries.chunks +
                        entries.versions +
                        entries.naming +
                        entries.trust;
                    return {
                        safeToDispose: true,
                        guarantee: "persisted-per-entry",
                        minAcksPerEntry: options.minAcks,
                        empty: entryCount === 0,
                        entries,
                        entryCount,
                        receiptBatches: progress.receiptBatches,
                    };
                } catch (error) {
                    if (error instanceof PrepareForDisposalError) {
                        throw error;
                    }
                    throw new PrepareForDisposalError(
                        error,
                        progress.confirmedEntries
                    );
                } finally {
                    if (
                        this.disposalPreparationRunningGeneration ===
                        context.generation
                    ) {
                        this.disposalPreparationRunning = false;
                        this.disposalPreparationRunningGeneration = undefined;
                    }
                }
            })();
        return this.trackMaintenanceTask(run);
    }

    /** Own writes not yet persisted, and whether another replica joined. */
    pendingLocalWrites() {
        return {
            entries: this.localWrites?.size ?? 0,
            remoteReplicaSeen: !!this.remoteReplicaSeen,
        };
    }

    /**
     * Await receipts from `minAcks` (default 1) remote replicas, on
     * prepareForDisposal's receipt path, for each entry written here since
     * open and the naming heads its paths resolve through (whoever wrote
     * them), until none is left; arrivals do not fail it. Resolves with the
     * count acknowledged. With a timeout, no remote leader means waiting for
     * one until the deadline. Only one call may drain this open's ledger.
     */
    async persistLocalWrites(
        options: Partial<PrepareForDisposalOptions> = {}
    ): Promise<number> {
        const fence = {
            ...options,
            minAcks: options.minAcks ?? 1,
            label: "persisting this replica's writes",
        };
        this.validatePrepareForDisposalOptions(fence, "persistLocalWrites");
        const context = this.currentMaintenanceContext("persistLocalWrites");
        if (this.persistingGeneration === context.generation) {
            throw new SharedFsError(
                "EINVAL",
                "persistLocalWrites is already running on this instance"
            );
        }
        const deadline = fence.timeout && Date.now() + fence.timeout;
        const step = <T>(promise: Promise<T>) =>
            this.awaitDisposalStep(promise, fence, deadline, context);
        const ledger = this.localWrites ?? new Map();
        const receipts = this.localChunkReceipts;
        const progress = { confirmedEntries: 0, receiptBatches: 0 };
        // One pass over the ledger; it returns early to start over.
        const pass = async () => {
            const restart = this.localWritesRestart!.signal;
            // A save arriving during the walk needs its own pass. Even a
            // previously visited node may have moved to another directory.
            const writes = new Map(ledger);
            const walked = new Set<string>();
            let level = [...writes.values()].map((w) => w.nodeId) as string[];
            while (
                (level = [...new Set(level)].filter(
                    (id) => id && id !== ROOT_NODE_ID && !walked.has(id)
                )).length
            ) {
                level.forEach((id) => walked.add(id));
                const states = await step(this.namingStatesForNodes(level));
                level = [];
                for (const { nodeId, heads, winner } of states.values()) {
                    for (const { id } of heads) {
                        if (ledger.has(id)) continue;
                        const name = { nodeId };
                        ledger.set(id, name);
                        writes.set(id, name);
                    }
                    level.push(winner.parentId);
                }
            }
            const joined = this.replicationEvent!;
            const ids = [...writes.keys()];
            const required = new Set<string>();
            const found = new Map<string, string>();
            const settle = (id: string) => {
                if (ledger.get(id) === writes.get(id)) ledger.delete(id);
            };
            const refs: Array<
                DisposalEntryRef & { order: number; size: number }
            > = [];
            for (let i = 0; i < ids.length; ) {
                const byId = ids
                    .slice(i, i + HEAD_QUERY_BATCH)
                    .map((id) => new StringMatch({ key: "id", value: id }));
                i += byId.length;
                const rows = await step(
                    this.queryRows([byId.length > 1 ? new Or(byId) : byId[0]])
                );
                if (restart.aborted) return;
                for (const raw of rows) {
                    const ref = this.disposalEntryRef(raw, raw.kind);
                    found.set(ref.id, raw.kind);
                    // A delete or an earlier receipt can have removed a
                    // chunk from the ledger while its version is pending.
                    if (raw.kind === "file-version") {
                        for (const id of this.disposalChunkRefs(raw)) {
                            required.add(id);
                            if (writes.has(id)) continue;
                            const write = writes.get(ref.id)!;
                            writes.set(id, write);
                            if (
                                !ledger.has(id) &&
                                (receipts.get(id)?.minAcks ?? 0) < fence.minAcks
                            )
                                ledger.set(id, write);
                            ids.push(id);
                        }
                    } else if (raw.kind === "file-chunk") {
                        const receipt = receipts.get(ref.id);
                        if (
                            receipt?.hash === ref.hash &&
                            receipt.minAcks >= fence.minAcks
                        ) {
                            settle(ref.id);
                            continue;
                        }
                    }
                    refs.push({
                        ...ref,
                        order:
                            raw.kind === "file-chunk"
                                ? 0
                                : raw.kind === "file-version"
                                  ? 1
                                  : 2,
                        size: raw.__context?.size ?? 0,
                    });
                }
            }
            for (const id of receipts.keys())
                if (!required.has(id)) receipts.delete(id);
            for (const id of required)
                if (found.get(id) !== "file-chunk")
                    throw new SharedFsError(
                        "EIO",
                        `Cannot fence current filesystem state: referenced chunk ${id} is missing locally`
                    );
            // Deleted and not referenced by any pending version.
            for (const id of ids) if (!found.has(id)) settle(id);
            refs.sort((a, b) => a.order - b.order);
            for (let start = 0, end = 0; start < refs.length; start = end) {
                for (
                    let bytes = 0;
                    end < refs.length;
                    bytes += refs[end++].size
                ) {
                    if (
                        end - start === DISPOSAL_METADATA_BATCH_SIZE ||
                        bytes >= LOCAL_WRITE_BATCH_BYTES ||
                        refs[end].order !== refs[start].order
                    )
                        break;
                }
                const batch = refs.slice(start, end);
                try {
                    await this.deliverDisposalBatch(
                        batch,
                        {
                            ...fence,
                            signal: AbortSignal.any(
                                [restart, fence.signal!].filter(Boolean)
                            ),
                        },
                        deadline,
                        progress,
                        this.entries,
                        context
                    );
                } catch (error) {
                    // No remote leader, or an entry gone or put again under
                    // it: start over on the next replication event or
                    // restart, until the deadline.
                    if (!restart.aborted || fence.signal?.aborted) {
                        if (!deadline) throw error;
                        await step(joined);
                    }
                    return;
                }
                if (restart.aborted) return;
                for (const { id, hash, order } of batch) {
                    if (order === 0 && required.has(id))
                        receipts.set(id, { hash, minAcks: fence.minAcks });
                    settle(id);
                }
                // Once all these versions have receipts, their chunks
                // are no longer dependencies of pending writes.
                if (refs[start].order === 1 && refs[end]?.order !== 1)
                    receipts.clear();
            }
        };
        const run = async () => {
            this.persistingGeneration = context.generation;
            try {
                while (ledger.size) await pass();
                receipts.clear();
                return progress.confirmedEntries;
            } catch (error) {
                const states = new Map<string, NodeNamingState>();
                const unacknowledged: UnacknowledgedWrite[] = [];
                for (const [id, { nodeId }] of [...ledger]) {
                    const path =
                        nodeId &&
                        (await this.pathForNode(nodeId, states).catch(
                            () => "/"
                        ));
                    unacknowledged.push(
                        path && path !== "/" ? { id, path } : { id }
                    );
                }
                throw new PersistLocalWritesError(error, unacknowledged);
            } finally {
                if (this.persistingGeneration === context.generation)
                    this.persistingGeneration = undefined;
            }
        };
        return this.trackMaintenanceTask(run());
    }

    /**
     * Materialize this replica's GC-retained head state — every naming
     * head (deletes included) and every version head per node, as full
     * documents, no history, no chunks — into content-addressed segments
     * plus a signed manifest other parties bootstrap from. One
     * O(retained-heads) scan, same order as a GC planning pass.
     */
    async snapshotWrite(
        options: { advisoryIgnorePatterns?: string[] } = {}
    ): Promise<SnapshotWriteResult> {
        this.assertSafeMaintenanceReady("snapshotWrite");
        if (!this.isFullReplica()) {
            throw new SharedFsError(
                "EINVAL",
                "snapshotWrite requires a full replica (replicate: { factor: 1 })"
            );
        }
        if (this.snapshotRunning) {
            throw new SharedFsError(
                "EINVAL",
                "snapshotWrite is already running on this instance"
            );
        }
        const context = this.currentMaintenanceContext("snapshotWrite");
        this.snapshotRunning = true;
        this.snapshotRunningGeneration = context.generation;
        const run = this.queueSnapshotBlockStoreTask(async () => {
            try {
                // This task may have waited behind a reaper. Close/reopen can
                // invalidate it while queued, before it may touch the store.
                this.throwIfMaintenanceInactive(context);
                if (
                    this.trustGraph &&
                    !(await this.isTrustedWriter(this.node.identity.publicKey))
                ) {
                    throw new SharedFsError(
                        "EINVAL",
                        "snapshotWrite requires a trusted writer key"
                    );
                }
                this.throwIfMaintenanceInactive(context);
                if (
                    this.bootstrapPhase !== "off" &&
                    this.bootstrapPhase !== "converged"
                ) {
                    // Mirrors the GC gate: "unverified" positively asserts a
                    // partial view, and a fresh-timestamped partial snapshot
                    // would OUTRANK complete ones for every future joiner.
                    throw new SharedFsError(
                        "EINVAL",
                        "cannot materialize a snapshot from a partial (bootstrapping or unverified) view"
                    );
                }
                return await this.snapshotWriteInner(options, context);
            } finally {
                if (this.snapshotRunningGeneration === context.generation) {
                    this.snapshotRunning = false;
                    this.snapshotRunningGeneration = undefined;
                }
            }
        });
        // Queue the publish-tail reaper only after the publisher has released
        // the block-store fence. Rejection schedules no deletion work.
        void run.then(
            () => {
                if (this.maintenanceContextActive(context)) {
                    void this.reapSnapshotSegments(undefined, context).catch(
                        () => {}
                    );
                }
            },
            () => {}
        );
        return run;
    }

    private async snapshotWriteInner(
        options: { advisoryIgnorePatterns?: string[] },
        context: MaintenanceContext
    ): Promise<SnapshotWriteResult> {
        this.throwIfMaintenanceInactive(context);
        const namingRows = (
            await this.queryRows([
                new StringMatch({ key: "kind", value: "naming" }),
            ])
        ).map(namingRowOf);
        this.throwIfMaintenanceInactive(context);
        const versionRows = (
            await this.queryRows([
                new StringMatch({ key: "kind", value: "file-version" }),
            ])
        ).map(versionRowOf);
        this.throwIfMaintenanceInactive(context);
        const headIds = new Set<string>();
        const nodes = new Set<string>();
        const namingByNode = new Map<string, NamingLike[]>();
        for (const row of namingRows) {
            nodes.add(row.nodeId);
            let bucket = namingByNode.get(row.nodeId);
            if (!bucket) {
                bucket = [];
                namingByNode.set(row.nodeId, bucket);
            }
            bucket.push(row);
        }
        for (const [nodeId, rows] of namingByNode) {
            const state = computeNamingState(nodeId, rows);
            for (const head of state?.heads ?? []) {
                headIds.add(head.id);
            }
        }
        const versionsByNode = new Map<string, VersionLike[]>();
        for (const row of versionRows) {
            nodes.add(row.nodeId);
            let bucket = versionsByNode.get(row.nodeId);
            if (!bucket) {
                bucket = [];
                versionsByNode.set(row.nodeId, bucket);
            }
            bucket.push(row);
        }
        for (const rows of versionsByNode.values()) {
            for (const head of this.contentHeads(rows)) {
                headIds.add(head.id);
            }
        }
        // Resolve exactly the head documents, in batches. The shard count
        // scales with snapshot size: each segment costs the joiner one
        // block round trip against a possibly warmup-saturated donor, so
        // tiny snapshots ship in few large-ish segments while big ones
        // stay under the per-block target. (Shard assignment therefore
        // changes when the count does; cross-snapshot CID dedup is an
        // optimization, not a contract.)
        const ids = [...headIds];
        const shardCount = Math.max(
            8,
            Math.min(
                SNAPSHOT_MAX_SEGMENT_COUNT,
                Math.ceil(
                    (ids.length * SNAPSHOT_EST_DOC_BYTES) /
                        SNAPSHOT_TARGET_SEGMENT_BYTES
                )
            )
        );
        const shards = new Map<number, SharedFsEntry[]>();
        let totalBytes = 0n;
        for (let i = 0; i < ids.length; i += HEAD_QUERY_BATCH) {
            const batch = ids.slice(i, i + HEAD_QUERY_BATCH);
            const docs = await this.queryDocuments<SharedFsEntry>([
                batch.length === 1
                    ? new StringMatch({ key: "id", value: batch[0] })
                    : new Or(
                          batch.map(
                              (id) => new StringMatch({ key: "id", value: id })
                          )
                      ),
            ]);
            this.throwIfMaintenanceInactive(context);
            for (const doc of docs) {
                if (
                    !(doc instanceof NamingEvent) &&
                    !(doc instanceof FileVersion)
                ) {
                    continue;
                }
                const shard =
                    sha256Sync(fromString(doc.nodeId))[0] % shardCount;
                let bucket = shards.get(shard);
                if (!bucket) {
                    bucket = [];
                    shards.set(shard, bucket);
                }
                bucket.push(doc);
            }
        }
        // Resolve the sequence and previous live cids before the first block
        // put. Once a put succeeds, every exit path can therefore persist an
        // intent containing exactly the blocks this attempt created.
        const manifestId = `bootstrap:${this.authorKey()}`;
        let snapshotSeq = 1n;
        const previous = await this.getDocument<SharedFsEntry>(manifestId);
        this.throwIfMaintenanceInactive(context);
        if (previous instanceof BootstrapManifest) {
            try {
                snapshotSeq =
                    deserialize(previous.payloadBytes, SnapshotManifestPayload)
                        .snapshotSeq + 1n;
            } catch {
                snapshotSeq = 1n;
            }
        }
        let prevDocCids: SegmentLedgerCid[] = [];
        let prevSeq = "0";
        if (previous instanceof BootstrapManifest) {
            try {
                const prevPayload = deserialize(
                    previous.payloadBytes,
                    SnapshotManifestPayload
                );
                prevDocCids = prevPayload.segments.map((segment) => ({
                    cid: segment.cid,
                    bytes: Number(segment.byteLength),
                }));
                prevSeq = prevPayload.snapshotSeq.toString();
            } catch {
                // Existing fallback: an unparseable previous manifest
                // contributes nothing (its cids were ledgered when it
                // published, or are pre-upgrade and exempt).
            }
        }
        const segments: SegmentRef[] = [];
        const successfulCids: SegmentLedgerCid[] = [];
        let docCount = 0n;
        // From the first successful block put through intent persistence this
        // is one non-cancellable critical tail. If a later put fails, persist
        // the successful prefix before surfacing the original put failure.
        this.throwIfMaintenanceInactive(context);
        try {
            for (const shard of [...shards.keys()].sort((a, b) => a - b)) {
                const docs = shards
                    .get(shard)!
                    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
                const bytes = serialize(new SnapshotSegment({ entries: docs }));
                const cid = (await (this.node.services.blocks as any).put(
                    bytes
                )) as string;
                // Enroll the cid before any subsequent construction can throw.
                successfulCids.push({
                    cid,
                    bytes: bytes.byteLength,
                });
                segments.push(
                    new SegmentRef({
                        cid,
                        sha256: sha256Base64Sync(bytes),
                        docCount: docs.length,
                        byteLength: bytes.byteLength,
                    })
                );
                docCount += BigInt(docs.length);
                totalBytes += BigInt(bytes.byteLength);
            }
        } catch (putError) {
            if (successfulCids.length > 0) {
                try {
                    await this.recordSegmentIntent(
                        successfulCids,
                        prevDocCids,
                        prevSeq,
                        snapshotSeq.toString(),
                        context
                    );
                } catch (intentError: any) {
                    throw new SharedFsError(
                        "EIO",
                        `snapshot segment put failed after ${successfulCids.length} successful block(s), and their reclamation intent could not be persisted: ${intentError?.message ?? intentError}`
                    );
                }
            }
            throw putError;
        }
        // Record intent BEFORE the payload-cap check below can throw: a
        // cap-throwing publish loop must ledger each attempt's delta, not
        // strand freshly-put blocks (reap-time liveness keeps the live old
        // generation protected regardless of what `current` becomes).
        await this.recordSegmentIntent(
            successfulCids,
            prevDocCids,
            prevSeq,
            snapshotSeq.toString(),
            context
        );
        this.throwIfMaintenanceInactive(context);
        // While a cut bootstrap waits for the fleet's advisory patterns
        // (advisoryIgnorePending), the policy's effective set is only its
        // open-args: advertise none rather than that.
        const advisoryIgnorePatterns =
            options.advisoryIgnorePatterns ??
            (this.advisoryIgnorePending
                ? undefined
                : this.advisoryIgnorePublish) ??
            (await this.readAdvisoryFromRulesFile());
        this.throwIfMaintenanceInactive(context);
        const payload = new SnapshotManifestPayload({
            storeId: this.id,
            snapshotSeq,
            createdAtWallMs: BigInt(Math.floor(this.clock())),
            counts: new SnapshotCounts({
                nodes: BigInt(nodes.size),
                docs: docCount,
                bytes: totalBytes,
            }),
            segments,
            advisoryIgnorePatterns,
        });
        const payloadBytes = serialize(payload);
        if (payloadBytes.byteLength > this.manifestPayloadCapBytes) {
            // Loud failure by design: silent skips would leave stale
            // snapshots serving joiners indefinitely. This throw is BEFORE
            // the CUT, so the previous manifest stays live and reap-time
            // liveness keeps its segments protected.
            throw new SharedFsError(
                "EIO",
                `snapshot manifest exceeds ${this.manifestPayloadCapBytes} bytes`
            );
        }
        const signature = await this.node.identity.sign(payloadBytes);
        this.throwIfMaintenanceInactive(context);
        const manifest = new BootstrapManifest({
            id: manifestId,
            payloadBytes,
            signatureBytes: serialize(signature),
        });
        // Publish as a CUT of the superseded manifest's head so manifest
        // history never accumulates in the replicated log (Guard D never
        // matches manifests). One entry, not a delete then a put: a joiner
        // that never held the old manifest could leave the delete entry
        // pending in its sync indefinitely, and never become write-ready.
        if (previous) {
            await this.entries.put(manifest, {
                meta: { type: ENTRY_TYPE_CUT },
            });
        } else {
            await this.putPreferLinked(manifest);
        }
        this.docsSinceSnapshot = 0;
        return {
            snapshotSeq,
            createdAtWallMs: payload.createdAtWallMs,
            nodes: BigInt(nodes.size),
            docs: docCount,
            bytes: totalBytes,
            segments: segments.length,
            manifestId,
        };
    }

    /**
     * Automatic snapshot publication on long-running trusted full
     * replicas; skipped while too little changed. Failures are loud.
     */
    /**
     * Publisher fallback: a snapshot replica opened WITHOUT an ignore
     * policy still advertises the fleet's durable rules — the replicated
     * rules file is read and validated at publish time (signed manifest
     * data either way; invalid content embeds nothing).
     */
    private async readAdvisoryFromRulesFile(): Promise<string[] | undefined> {
        try {
            const content = await this.readFile("/.artifactignore");
            if (!content) {
                return undefined;
            }
            const lines = new TextDecoder()
                .decode(content)
                .split("\n")
                .map((line) => line.trim())
                .filter((line) => line.length > 0 && !line.startsWith("#"));
            if (lines.length === 0) {
                return undefined;
            }
            compileIgnoreRules(lines);
            return lines;
        } catch {
            return undefined;
        }
    }

    private async hasLocalNamingRow() {
        const probe = this.entries.index.iterate(
            { query: [new StringMatch({ key: "kind", value: "naming" })] },
            { local: true, remote: false, resolve: false }
        );
        try {
            return (await probe.next(1)).length > 0;
        } finally {
            await (probe as any).close?.();
        }
    }

    /**
     * Content kinds only: replicated bootstrap/changeset manifests are
     * control-plane rows (indexable since the manifest-kind fix) and must
     * not make a cold store look warm.
     */
    private async hasLocalContentRow() {
        // One probe per kind: the kind index answers each with its first
        // row, while one Or of the three kinds is planned as a sorted union
        // of every content row before the first comes back. readLocalIndex
        // keeps a closing index an error rather than "no rows", and callers
        // treat an unreadable index as content (fail-closed).
        for (const kind of ["naming", "file-version", "file-chunk"]) {
            const found = await this.readLocalIndex(
                [new StringMatch({ key: "kind", value: kind })],
                { id: true },
                async (probe) => (await probe.next(1)).length > 0
            );
            if (found) {
                return true;
            }
        }
        return false;
    }

    /**
     * Whether the store held content before this open's sync could add any.
     * An "active" marker resumes a partial bootstrap only over content an
     * earlier session stored. A slow open (a loaded machine) can receive
     * the donor's history before entries.open() resolves, and that is a
     * fresh join's history, not a partial bootstrap's: judged by the store
     * as it stands at the decision, such a join was held unverified for ten
     * minutes or more. The probe reads the index at this open's first
     * ingest, or at the decision if nothing arrived before it. The index
     * opens before the log, so it already holds every row an earlier
     * session stored; canPerformEntry holds this open's arrivals out of it
     * until the probe settles. An unreadable index counts as content
     * (fail-closed). Unarmed, the current store answers. The bootstrap's
     * unexpected-throw fallback in open() deliberately stays fail-closed on
     * any marker and does not consult this.
     */
    private async contentStoredBeforeOpen(generation: number) {
        const preOpenContent = this.preOpenContent;
        if (preOpenContent?.generation !== generation) {
            return this.hasLocalContentRow();
        }
        try {
            return await this.preOpenContentProbe(preOpenContent);
        } finally {
            // Decided: later ingest need not wait.
            if (this.preOpenContent === preOpenContent) {
                this.preOpenContent = undefined;
            }
        }
    }

    private preOpenContentProbe(preOpenContent: { probe?: Promise<boolean> }) {
        return (preOpenContent.probe ??= this.hasLocalContentRow().catch(
            () => true
        ));
    }

    /**
     * A creating open publishes a zero-document manifest (the genesis) for
     * bootstrap discovery of a never-written filesystem. It is not write
     * readiness evidence: an empty donor's readiness answer says `count: 0`
     * itself (design 4.2). While nothing is written, it puts that manifest
     * again whenever a peer session subscribes, as it did when a joiner's
     * readiness needed a fresh arrival; removing the re-put is a follow-up.
     * A plain linked put, never a CUT: a returning peer that still holds an
     * entry an earlier CUT removed puts it back for good (the log only
     * rejects entries the current CUT head names). The first real snapshot
     * CUTs the chain, though a peer offline across it can put back the old
     * entries it holds, as orphan heads (the index keeps the newest
     * manifest). Only a creating open, or the author of a zero-document
     * manifest, publishes: never a peer that merely has not synced yet. Once
     * something is written, the listener goes. A failure only leaves the
     * genesis out.
     */
    private publishEmptyManifest(creating: boolean): Promise<void> {
        const context = this.maintenanceContextIfActive();
        if (!context) {
            return Promise.resolve();
        }
        if (!creating) {
            // A queued refresh that has not reached its put serves this
            // request too.
            if (this.emptyManifestRefreshQueued) {
                return Promise.resolve();
            }
            this.emptyManifestRefreshQueued = true;
        }
        const decision = this.bootstrapDecision;
        const run = async () => {
            // Only from a whole view: a bootstrap still deciding is partial.
            await decision.catch(() => {});
            // Inside the snapshot fence: a real snapshot published meanwhile
            // is never superseded by the stale zero-document manifest.
            const genesis = await this.queueSnapshotBlockStoreTask(async () => {
                if (!creating) {
                    this.emptyManifestRefreshQueued = false;
                }
                this.throwIfMaintenanceInactive(context);
                if (await this.hasLocalNamingRow()) {
                    // Written: nothing needs the genesis any more, whatever
                    // the bootstrap phase (a converged one lasts the open).
                    this.throwIfMaintenanceInactive(context);
                    this.detachEmptyManifestListener();
                    return false;
                }
                if (
                    !this.writesReady ||
                    this.partialWriteOverride ||
                    this.bootstrapPhase !== "off"
                ) {
                    return false;
                }
                const own = await this.getDocument<SharedFsEntry>(
                    `bootstrap:${this.authorKey()}`
                );
                this.throwIfMaintenanceInactive(context);
                if (!(own instanceof BootstrapManifest)) {
                    return creating;
                }
                if (isEmptyManifest(own)) {
                    await this.entries.put(own);
                }
                return false;
            });
            if (genesis) {
                await this.snapshotWrite();
            }
        };
        return this.trackMaintenanceTask(run()).catch(() => {});
    }

    private startSnapshotPublisher() {
        if (this.snapshotConfig.disabled || !this.isFullReplica()) {
            return;
        }
        const context = this.maintenanceContextIfActive();
        if (!context) {
            return;
        }
        const tick = async () => {
            this.throwIfMaintenanceInactive(context);
            // Publish only from a whole view: a plain replica ("off", which
            // includes an unverified posture a readiness proof ended) or a
            // VERIFIED converged bootstrap — never from "unverified" or
            // quiescence-armed states, whose fresh timestamps would
            // outrank complete snapshots for every future joiner.
            if (
                !(
                    this.bootstrapPhase === "off" ||
                    (this.bootstrapPhase === "converged" &&
                        this.bootstrapVerified)
                )
            ) {
                return;
            }
            let due =
                this.docsSinceSnapshot >= this.snapshotConfig.minChangesBetween;
            if (!due) {
                // Quiet stores must not lose their bootstrap: joiners
                // reject manifests older than the staleness cap, so
                // refresh an aging (or missing) manifest even with no
                // changes — unchanged shards dedup to identical blocks.
                const previous = await this.getDocument<SharedFsEntry>(
                    `bootstrap:${this.authorKey()}`
                );
                this.throwIfMaintenanceInactive(context);
                if (previous instanceof BootstrapManifest) {
                    try {
                        const payload = deserialize(
                            previous.payloadBytes,
                            SnapshotManifestPayload
                        );
                        // A zero-document manifest (the genesis) counts as
                        // missing: the populated check below still applies.
                        due =
                            payload.segments.length === 0 ||
                            this.clock() - Number(payload.createdAtWallMs) >
                                BOOTSTRAP_DEFAULTS.maxSnapshotAgeMs / 2;
                    } catch {
                        due = true;
                    }
                } else {
                    due = true;
                }
            }
            if (!due) {
                return;
            }
            // Never publish an empty view (an unreachable network or a
            // brand-new store): require at least one naming row.
            const populated = await this.hasLocalNamingRow();
            this.throwIfMaintenanceInactive(context);
            if (!populated) {
                return;
            }
            if (this.advisoryIgnorePending) {
                // A cut bootstrap still waits for the fleet's advisory
                // ignore patterns: a manifest now would advertise none, and
                // as the newest it would outrank the one carrying them for
                // later joiners. The check runs again once the watch
                // answers or detaches.
                this.deferredSnapshotTick = runTick;
                return;
            }
            try {
                await this.snapshotWrite();
            } catch (error: any) {
                if (!this.maintenanceContextActive(context)) {
                    return;
                }
                console.error(
                    "shared-fs: scheduled snapshot publication failed:",
                    error?.message ?? error
                );
            }
        };
        const runTick = () => {
            if (!this.maintenanceContextActive(context)) {
                return;
            }
            void this.trackMaintenanceTask(tick()).catch(() => {});
        };
        const interval = setInterval(() => {
            if (this.snapshotTimer !== interval) {
                return;
            }
            runTick();
        }, this.snapshotConfig.publishIntervalMs);
        this.snapshotTimer = interval;
        (interval as any)?.unref?.();
        // First check soon after open so a populated replica with no (or
        // an aging) manifest does not wait a full interval.
        const early = setTimeout(() => {
            runTick();
        }, 60_000);
        (early as any)?.unref?.();
        this.bootstrapTimers.push(early);
    }

    // ------------------------------------------------------------------
    // Scheduled garbage collection
    // ------------------------------------------------------------------

    private parseGcScheduleConfig(arg: SharedFsOpenArgs["gc"]) {
        const opts = typeof arg === "object" && arg !== null ? arg : {};
        const disabled = arg === false || opts.schedule === false;
        // Test-only floor/slack overrides (undocumented, like gcRng): the
        // production floors would put every schedule beyond test patience.
        const testOverrides: {
            noFloors?: boolean;
            followUpSlackMs?: number;
            backoffBaseMs?: number;
        } = (opts as any)?.testOverrides ?? {};
        const run: GcOptions = {};
        const stripped: string[] = [];
        for (const [key, value] of Object.entries(opts.run ?? {})) {
            if (
                (
                    GC_SCHEDULED_RUN_OPTION_ALLOWLIST as readonly string[]
                ).includes(key)
            ) {
                (run as any)[key] = value;
            } else {
                stripped.push(key);
            }
        }
        if (stripped.length > 0 && !disabled) {
            console.warn(
                `shared-fs: scheduled-gc run option(s) ignored (unsafe on a schedule; manual collectGarbage keeps them): ${stripped.join(", ")}`
            );
        }
        return {
            disabled,
            intervalMs: Math.max(
                testOverrides.noFloors ? 1 : GC_SCHEDULE_INTERVAL_FLOOR_MS,
                opts.intervalMs ?? GC_SCHEDULE_DEFAULTS.intervalMs
            ),
            initialDelayMs: Math.max(
                testOverrides.noFloors ? 0 : GC_SCHEDULE_INITIAL_DELAY_FLOOR_MS,
                opts.initialDelayMs ?? GC_SCHEDULE_DEFAULTS.initialDelayMs
            ),
            jitterRatio: Math.min(
                0.5,
                Math.max(
                    0,
                    opts.jitterRatio ?? GC_SCHEDULE_DEFAULTS.jitterRatio
                )
            ),
            followUpSlackMs:
                testOverrides.followUpSlackMs ??
                GC_SCHEDULE_DEFAULTS.followUpSlackMs,
            backoffBaseMs:
                testOverrides.backoffBaseMs ??
                GC_SCHEDULE_DEFAULTS.backoffBaseMs,
            maxFollowUpGateRetries: GC_SCHEDULE_DEFAULTS.maxFollowUpGateRetries,
            run,
        };
    }

    private startGcScheduler() {
        if (this.gcScheduleConfig.disabled || !this.isFullReplica()) {
            return;
        }
        this.armGcTimer(
            computeGcFirstDelay(
                this.gcScheduleConfig.initialDelayMs,
                this.gcScheduleConfig.intervalMs,
                this.gcRng
            ),
            "interval"
        );
    }

    private gcJittered(ms: number): number {
        const ratio = this.gcScheduleConfig.jitterRatio;
        return ms * (1 + ratio * (2 * this.gcRng() - 1));
    }

    private armGcTimer(
        delayMs: number,
        trigger: "interval" | "follow-up",
        generation: number = this.gcSchedulerGeneration,
        context:
            | MaintenanceContext
            | undefined = this.maintenanceContextIfActive()
    ) {
        if (
            !context ||
            generation !== this.gcSchedulerGeneration ||
            !this.maintenanceContextActive(context)
        ) {
            return;
        }
        const delay = Math.max(0, delayMs);
        const prior =
            trigger === "interval" ? this.gcTimer : this.gcFollowUpTimer;
        if (prior) {
            clearTimeout(prior);
        }
        const timer = setTimeout(() => {
            const current =
                trigger === "interval" ? this.gcTimer : this.gcFollowUpTimer;
            if (current !== timer) {
                return;
            }
            if (trigger === "interval") {
                this.gcTimer = undefined;
            } else {
                this.gcFollowUpTimer = undefined;
            }
            if (
                generation !== this.gcSchedulerGeneration ||
                !this.maintenanceContextActive(context)
            ) {
                return;
            }
            void this.gcSchedulerTick(trigger, generation, context).catch(
                () => {}
            );
        }, delay);
        (timer as any)?.unref?.();
        if (trigger === "interval") {
            this.gcTimer = timer;
            this.gcIntervalNextAtMs = this.clock() + delay;
        } else {
            this.gcFollowUpTimer = timer;
            this.gcFollowUpNextAtMs = this.clock() + delay;
        }
    }

    private gcSchedulerTick(
        trigger: "interval" | "follow-up",
        generation: number,
        context:
            | MaintenanceContext
            | undefined = this.maintenanceContextIfActive()
    ): Promise<void> {
        if (!context) {
            return Promise.resolve();
        }
        return this.trackMaintenanceTask(
            this.gcSchedulerTickInner(trigger, generation, context)
        );
    }

    private async gcSchedulerTickInner(
        trigger: "interval" | "follow-up",
        generation: number,
        context: MaintenanceContext
    ): Promise<void> {
        if (
            this.closed ||
            generation !== this.gcSchedulerGeneration ||
            !this.maintenanceContextActive(context)
        ) {
            return;
        }
        const config = this.gcScheduleConfig;
        // Every gate below skips silently: an interval tick re-arms a full
        // (jittered) interval out; a gated follow-up retries shortly, then
        // folds into the next interval run — matured ledger candidates
        // execute there anyway, so gating loses nothing but time.
        const gateSkip = () => {
            if (trigger === "interval") {
                this.armGcTimer(
                    this.gcJittered(config.intervalMs),
                    "interval",
                    generation,
                    context
                );
            } else if (
                this.gcFollowUpGateRetries++ <
                GC_SCHEDULE_DEFAULTS.maxFollowUpGateRetries
            ) {
                this.armGcTimer(
                    config.followUpSlackMs,
                    "follow-up",
                    generation,
                    context
                );
            }
        };
        // The readiness manual GC asserts (assertSafeMaintenanceReady):
        // neither a gated joiner nor an allowPartialWrites session, even
        // over a warm proof, plans retirements against its view.
        if (
            !this.writesReady ||
            this.writeReadinessLifecycleBlocked ||
            !this.viewProven ||
            this.partialWriteOverride
        ) {
            return gateSkip();
        }
        if (
            this.bootstrapPhase !== "off" &&
            this.bootstrapPhase !== "converged"
        ) {
            return gateSkip();
        }
        if (this.bootstrapPhase === "converged" && !this.bootstrapVerified) {
            // Peer-evidence gate, scheduled ticks only: an isolated box
            // quiesces to "converged" and would otherwise run BOTH halves
            // of the two-run barrier against the same partitioned view —
            // the ledger barrier verifies temporal span, not convergence.
            // Manual runs (an operator who can see the box) stay allowed.
            const connected = [
                ...(((this.node.services.pubsub as any)?.peers?.keys?.() ??
                    []) as Iterable<string>),
            ].length;
            const recentArrival =
                this.clock() - this.lastArrivalMs <= config.intervalMs;
            if (connected === 0 && !recentArrival) {
                if (!this.gcPeerEvidenceWarned) {
                    this.gcPeerEvidenceWarned = true;
                    console.warn(
                        "shared-fs: scheduled gc deferred: no peer evidence on an unverified replica"
                    );
                }
                return gateSkip();
            }
        }
        if (this.gcRunning) {
            // A manual/CLI run is in flight; skip rather than queue (the
            // collectGarbage mutex would throw).
            return gateSkip();
        }
        if (this.snapshotRunning && this.gcSnapshotDeferrals < 5) {
            // Courtesy, not correctness: GC against a mid-publish writer
            // just causes pointless resurrection churn.
            this.gcSnapshotDeferrals++;
            this.armGcTimer(60_000, trigger, generation, context);
            return;
        }
        this.gcSnapshotDeferrals = 0;
        const startedMs = this.clock();
        let report: GcReport;
        try {
            report = await this.collectGarbageForContext(config.run, context);
        } catch (error: any) {
            if (
                this.closed ||
                generation !== this.gcSchedulerGeneration ||
                !this.maintenanceContextActive(context)
            ) {
                return;
            }
            if (error?.code === "ERR_GC_PHASE") {
                // The phase regressed between the gate and the run (a
                // bootstrap restarted): a plain skip, not a failure.
                return gateSkip();
            }
            if (error?.gcPermanent) {
                // An unmet precondition (untrusted writer key, not a full
                // replica): not transient, so no error events and no
                // backoff spiral — warn once and keep quietly retrying
                // each interval, which recovers by itself when trust is
                // granted later.
                if (!this.gcPermanentSkipWarned) {
                    this.gcPermanentSkipWarned = true;
                    console.warn(
                        `shared-fs: scheduled gc skipped: ${error?.message ?? error}`
                    );
                }
                return gateSkip();
            }
            this.gcConsecutiveFailures++;
            console.error(
                "shared-fs: scheduled gc run failed:",
                error?.message ?? error
            );
            this.events.dispatchEvent(
                new CustomEvent("gc:error", {
                    detail: {
                        trigger,
                        error,
                        consecutiveFailures: this.gcConsecutiveFailures,
                    },
                })
            );
            // Late GC is strictly safe (growth resumes; nothing corrupts):
            // retry soon, backing off exponentially up to the interval.
            this.armGcTimer(
                this.gcJittered(
                    Math.min(
                        config.intervalMs,
                        config.backoffBaseMs *
                            2 ** (this.gcConsecutiveFailures - 1)
                    )
                ),
                "interval",
                generation,
                context
            );
            return;
        }
        if (
            this.closed ||
            generation !== this.gcSchedulerGeneration ||
            !this.maintenanceContextActive(context)
        ) {
            return;
        }
        this.gcConsecutiveFailures = 0;
        const finishedMs = this.clock();
        this.gcLastRun = { atMs: finishedMs, trigger, report };
        this.events.dispatchEvent(
            new CustomEvent("gc:run", {
                detail: {
                    trigger,
                    durationMs: finishedMs - startedMs,
                    report,
                },
            })
        );
        const span = config.run.minOrphanSpanMs ?? GC_DEFAULTS.minOrphanSpanMs;
        if (
            report.chunkCandidatesRecorded + report.purgeCandidatesRecorded >
                0 &&
            !this.gcFollowUpTimer &&
            config.intervalMs > span + 2 * config.followUpSlackMs
        ) {
            this.gcFollowUpGateRetries = 0;
            this.armGcTimer(
                computeGcFollowUpDelay(
                    startedMs,
                    span,
                    finishedMs,
                    config.followUpSlackMs,
                    this.gcRng
                ),
                "follow-up",
                generation,
                context
            );
        }
        this.armGcTimer(
            this.gcJittered(config.intervalMs),
            "interval",
            generation,
            context
        );
    }

    /**
     * Schedule state for the current open. A follow-up timer does not
     * survive process restart; persisted ledger candidates simply mature
     * and execute on the first post-restart interval run.
     */
    gcStatus(): GcStatus {
        const nexts: number[] = [];
        if (this.gcTimer) {
            nexts.push(this.gcIntervalNextAtMs);
        }
        if (this.gcFollowUpTimer) {
            nexts.push(this.gcFollowUpNextAtMs);
        }
        return {
            scheduled:
                !this.closed &&
                !this.gcScheduleConfig.disabled &&
                this.isFullReplica(),
            nextRunAtMs: nexts.length > 0 ? Math.min(...nexts) : undefined,
            consecutiveFailures: this.gcConsecutiveFailures,
            lastRun: this.gcLastRun,
        };
    }

    // ------------------------------------------------------------------
    // Garbage collection
    // ------------------------------------------------------------------

    private pinVersions(ids: string[]) {
        const expires = this.clock() + GC_PIN_TTL_MS;
        for (const id of ids) {
            this.versionPins.set(id, expires);
        }
    }

    private activePins(): Set<string> {
        const now = this.clock();
        const active = new Set<string>();
        for (const [id, expiry] of this.versionPins) {
            if (expiry >= now) {
                active.add(id);
            } else {
                this.versionPins.delete(id);
            }
        }
        return active;
    }

    /**
     * Guard D: veto by resurrection. Whenever a document this replica still
     * needs is removed (a collector elsewhere raced local state), re-put it
     * from the removed value carried by the change event. Only adds data,
     * idempotent, cannot loop (re-puts arrive as additions).
     */
    /**
     * Metadata removals queued for coalesced guard evaluation. Deletions
     * replicate as many independent CUT entries whose change events race the
     * index; evaluating per event produces gap states where a superseded
     * ancestor briefly looks like a head. Coalescing a quiet window turns an
     * entire purge burst into ONE coherent evaluation per node — and caps
     * the guard's cost per burst instead of per removed document.
     */
    private watchHub?: WatchHub;
    private changesetHub?: ChangesetBarrierHub;
    private guardIngestBusy = 0;
    private guardFlushBusy = false;
    private guardIngestTasks = new Set<Promise<void>>();
    private guardFlushPromise: Promise<void> | undefined;
    private pendingGuardVersions = new Map<string, Map<string, FileVersion>>();
    private pendingGuardNaming = new Map<string, Map<string, NamingEvent>>();
    private guardFlushTimer: ReturnType<typeof setTimeout> | undefined;

    private setGuardArmed(armed: boolean) {
        if (this.guardArmed === armed) return;
        this.guardArmed = armed;
        this.guardLifecycleGeneration =
            (this.guardLifecycleGeneration ?? 0) + 1;
        if (!armed) {
            // A bootstrap disarm invalidates every queued decision
            // synchronously. An already-running flush retains a private copy,
            // but its generation checks below prevent any later publish.
            this.pendingGuardVersions?.clear();
            this.pendingGuardNaming?.clear();
            if (this.guardFlushTimer) {
                clearTimeout(this.guardFlushTimer);
                this.guardFlushTimer = undefined;
            }
        }
    }

    private guardLifecycleActive(generation: number) {
        return this.guardArmed && generation === this.guardLifecycleGeneration;
    }

    private scheduleGuardFlush() {
        if (
            this.writeReadinessLifecycleBlocked ||
            this.guardFlushTimer ||
            this.guardFlushPromise
        ) {
            return;
        }
        const guardGeneration = this.guardLifecycleGeneration;
        const openGeneration = this.openGeneration;
        const lifecycleRequestGeneration = this.lifecycleRequestGeneration;
        const timer = setTimeout(() => {
            if (this.guardFlushTimer !== timer) return;
            this.guardFlushTimer = undefined;
            if (
                this.writeReadinessLifecycleBlocked ||
                guardGeneration !== this.guardLifecycleGeneration ||
                openGeneration !== this.openGeneration ||
                lifecycleRequestGeneration !== this.lifecycleRequestGeneration
            ) {
                return;
            }
            void this.startGuardFlush().catch(() => {});
        }, 300);
        this.guardFlushTimer = timer;
        (timer as any)?.unref?.();
    }

    private startGuardFlush(allowDuringClose = false): Promise<void> {
        if (this.guardFlushPromise) return this.guardFlushPromise;
        const run = this.flushGuardQueues(allowDuringClose);
        this.guardFlushPromise = run;
        const settled = () => {
            if (this.guardFlushPromise === run) {
                this.guardFlushPromise = undefined;
            }
            // An ingest accepted while this flush was evaluating may have
            // populated a fresh bucket after the flush copied its batch.
            // Once the active promise no longer suppresses scheduling, make
            // sure that later batch is not stranded.
            if (
                !this.writeReadinessLifecycleBlocked &&
                (this.pendingGuardVersions.size > 0 ||
                    this.pendingGuardNaming.size > 0)
            ) {
                this.scheduleGuardFlush();
            }
        };
        void run.then(settled, settled);
        return run;
    }

    private async guardAgainstLiveRemovals(removed: unknown[]) {
        if (!this.guardArmed) {
            return;
        }
        const guardGeneration = this.guardLifecycleGeneration;
        this.guardIngestBusy++;
        try {
            for (const value of removed) {
                if (!this.guardLifecycleActive(guardGeneration)) break;
                try {
                    if (value instanceof FileChunk) {
                        if (this.gcSuppressed.has(value.id)) {
                            continue;
                        }
                        if (!this.verifyChunk(value, value.id)) {
                            continue;
                        }
                        const iterator = this.entries.index.iterate(
                            {
                                query: [
                                    new StringMatch({
                                        key: "kind",
                                        value: "file-version",
                                    }),
                                    new StringMatch({
                                        key: "chunkRefs",
                                        value: value.id,
                                    }),
                                ],
                            },
                            { local: true, remote: false, resolve: false }
                        );
                        let referenced: boolean;
                        try {
                            referenced = (await iterator.next(1)).length > 0;
                        } finally {
                            await (iterator as any).close?.();
                        }
                        if (
                            referenced &&
                            this.guardLifecycleActive(guardGeneration)
                        ) {
                            await this.putPreferLinked(value, () =>
                                this.guardLifecycleActive(guardGeneration)
                            );
                        }
                    } else if (value instanceof FileVersion) {
                        if (this.gcSuppressed.has(value.id)) {
                            continue;
                        }
                        if (!this.guardLifecycleActive(guardGeneration)) break;
                        const bucket =
                            this.pendingGuardVersions.get(value.nodeId) ??
                            new Map<string, FileVersion>();
                        bucket.set(value.id, value);
                        this.pendingGuardVersions.set(value.nodeId, bucket);
                        this.scheduleGuardFlush();
                    } else if (value instanceof NamingEvent) {
                        if (this.gcSuppressed.has(value.id)) {
                            continue;
                        }
                        if (!this.guardLifecycleActive(guardGeneration)) break;
                        const bucket =
                            this.pendingGuardNaming.get(value.nodeId) ??
                            new Map<string, NamingEvent>();
                        bucket.set(value.id, value);
                        this.pendingGuardNaming.set(value.nodeId, bucket);
                        this.scheduleGuardFlush();
                    }
                } catch {
                    // The guard must never throw into the event loop.
                }
            }
        } finally {
            this.guardIngestBusy--;
        }
    }

    private async flushGuardQueues(allowDuringClose = false) {
        // Work enqueued while armed must not run after a disarm (a
        // bootstrap decided mid-window): resurrection judged against a
        // partial view — possibly through the overlay — is exactly what
        // the disarm exists to prevent. Queued buckets are dropped.
        const guardGeneration = this.guardLifecycleGeneration;
        if (!this.guardLifecycleActive(guardGeneration)) {
            this.pendingGuardVersions.clear();
            this.pendingGuardNaming.clear();
            return;
        }
        this.guardFlushBusy = true;
        let settledNodes: string[] = [];
        try {
            settledNodes = await this.flushGuardQueuesInner(
                allowDuringClose,
                guardGeneration
            );
        } finally {
            this.guardFlushBusy = false;
        }
        // Quarantined watch losses re-check as soon as the guard's async
        // work for their nodes is done, instead of racing a constant.
        this.watchHub?.guardSettled(settledNodes);
    }

    private async flushGuardQueuesInner(
        allowDuringClose: boolean,
        guardGeneration: number
    ): Promise<string[]> {
        const requeueVersions = (nodeId: string, values: FileVersion[]) => {
            if (!this.guardLifecycleActive(guardGeneration)) return;
            const bucket =
                this.pendingGuardVersions.get(nodeId) ??
                new Map<string, FileVersion>();
            for (const value of values) bucket.set(value.id, value);
            this.pendingGuardVersions.set(nodeId, bucket);
            this.scheduleGuardFlush();
        };
        const requeueNaming = (nodeId: string, values: NamingEvent[]) => {
            if (!this.guardLifecycleActive(guardGeneration)) return;
            const bucket =
                this.pendingGuardNaming.get(nodeId) ??
                new Map<string, NamingEvent>();
            for (const value of values) bucket.set(value.id, value);
            this.pendingGuardNaming.set(nodeId, bucket);
            this.scheduleGuardFlush();
        };
        const removedVersions = new Map<string, FileVersion[]>();
        for (const [nodeId, bucket] of this.pendingGuardVersions) {
            removedVersions.set(nodeId, [...bucket.values()]);
        }
        this.pendingGuardVersions.clear();
        const removedNaming = new Map<string, NamingEvent[]>();
        for (const [nodeId, bucket] of this.pendingGuardNaming) {
            removedNaming.set(nodeId, [...bucket.values()]);
        }
        this.pendingGuardNaming.clear();
        for (const [nodeId, values] of removedVersions) {
            try {
                // Decisions run on the resolved-document plane end to end:
                // mixing cache-backed naming with fresh version queries can
                // act on inconsistent snapshots.
                const namingDocs = await this.queryDocuments<NamingEvent>([
                    new StringMatch({ key: "kind", value: "naming" }),
                    new StringMatch({ key: "nodeId", value: nodeId }),
                ]);
                const naming = computeNamingState(
                    nodeId,
                    namingDocs.filter(
                        (doc): doc is NamingEvent => doc instanceof NamingEvent
                    )
                );
                if (!this.guardLifecycleActive(guardGeneration)) break;
                if (!naming) {
                    continue;
                }
                const removedIds = new Set(values.map((value) => value.id));
                const remaining = (
                    await this.versionDocumentsForNode(nodeId)
                ).filter((doc) => !removedIds.has(doc.id));
                if (!this.guardLifecycleActive(guardGeneration)) break;
                const heads = this.contentHeads([...remaining, ...values]);
                const observed = new Set(
                    naming.winner.deleted
                        ? (naming.winner as NamingEvent).observedContentHeads
                        : []
                );
                // Purge discriminator: a genuine delete-vs-edit recoverable
                // (an edit the delete never saw) always coexists with a
                // still-present observed version, because purge only runs
                // once EVERY head is observed — and then removes them all.
                // When no observed version survives locally, unobserved
                // "heads" are purge remnants arriving out of order, not
                // recoverable edits.
                const observedPresent = remaining.some((doc) =>
                    observed.has(doc.id)
                );
                for (const value of values) {
                    const isHead = heads.some((head) => head.id === value.id);
                    if (!isHead) {
                        continue;
                    }
                    const protectedHead = naming.winner.deleted
                        ? !observed.has(value.id) && observedPresent
                        : true;
                    if (protectedHead) {
                        if (!this.guardLifecycleActive(guardGeneration)) break;
                        await this.putPreferLinked(value, () =>
                            this.guardLifecycleActive(guardGeneration)
                        );
                    }
                }
            } catch {
                // Retain ownership of required safety work. In particular,
                // close may wake a naming flush blocked behind the mount
                // fence with ECLOSED; that copied batch must remain available
                // for the explicit pre-close drain.
                requeueVersions(nodeId, values);
            }
        }
        for (const [nodeId, values] of removedNaming) {
            try {
                await this.withDeferredOrdinaryNamingAppend(
                    "naming resurrection decision",
                    async () => {
                        if (!this.guardLifecycleActive(guardGeneration)) return;
                        const removedIds = new Set(
                            values.map((value) => value.id)
                        );
                        const namingDocs =
                            await this.queryDocuments<NamingEvent>([
                                new StringMatch({
                                    key: "kind",
                                    value: "naming",
                                }),
                                new StringMatch({
                                    key: "nodeId",
                                    value: nodeId,
                                }),
                            ]);
                        const remaining = namingDocs
                            .filter(
                                (doc): doc is NamingEvent =>
                                    doc instanceof NamingEvent
                            )
                            .filter((event) => !removedIds.has(event.id));
                        if (!this.guardLifecycleActive(guardGeneration)) return;
                        const state = computeNamingState(nodeId, [
                            ...remaining,
                            ...values,
                        ]);
                        if (!state) return;
                        let deepestPresent = -1n;
                        for (const doc of remaining) {
                            if (doc.causalDepth > deepestPresent) {
                                deepestPresent = doc.causalDepth;
                            }
                        }
                        for (const value of values) {
                            if (
                                !state.heads.some(
                                    (head) => head.id === value.id
                                )
                            ) {
                                continue;
                            }
                            // Skip only an old, strictly dominated branch;
                            // genuinely deepest removed heads are restored.
                            if (
                                this.clock() - Number(value.createdAt) >
                                    GC_DEFAULTS.namingGraceMs &&
                                deepestPresent > value.causalDepth
                            ) {
                                continue;
                            }
                            if (!this.guardLifecycleActive(guardGeneration)) {
                                return;
                            }
                            await this.putPreferLinked(value, () =>
                                this.guardLifecycleActive(guardGeneration)
                            );
                        }
                    },
                    allowDuringClose
                );
            } catch {
                requeueNaming(nodeId, values);
            }
        }
        return [...removedVersions.keys(), ...removedNaming.keys()];
    }

    private async gcLedgerPath(): Promise<string | undefined> {
        const directory = (this.node as any)?.directory as string | undefined;
        if (!directory) {
            return undefined;
        }
        const { mkdir } = await import("node:fs/promises");
        const { join } = await import("node:path");
        const dir = join(directory, "shared-fs-gc");
        await mkdir(dir, { recursive: true });
        return join(dir, `${this.address?.toString() ?? "unaddressed"}.json`);
    }

    private async loadGcLedger(): Promise<GcLedger> {
        const empty: GcLedger = {
            chunkCandidates: {},
            purgeCandidates: {},
            lastRunMs: 0,
        };
        const path = await this.gcLedgerPath();
        if (!path) {
            this.memoryLedger ??= empty;
            return this.memoryLedger;
        }
        try {
            const { readFile } = await import("node:fs/promises");
            const parsed = JSON.parse(await readFile(path, "utf8"));
            return {
                chunkCandidates: parsed.chunkCandidates ?? {},
                purgeCandidates: parsed.purgeCandidates ?? {},
                lastRunMs: parsed.lastRunMs ?? 0,
            };
        } catch {
            return empty;
        }
    }

    private async saveGcLedger(ledger: GcLedger) {
        const path = await this.gcLedgerPath();
        if (!path) {
            this.memoryLedger = ledger;
            return;
        }
        const { writeFile } = await import("node:fs/promises");
        await writeFile(path, JSON.stringify(ledger));
    }

    // ------------------------------------------------------------------
    // Snapshot segment reclamation (see the safety rule at the constants)
    // ------------------------------------------------------------------

    private segmentReclaimSettings(): { enabled: boolean; graceMs: number } {
        const raw = (this.snapshotConfig as any).segmentReclaim as
            | false
            | { graceMs?: number }
            | undefined;
        if (
            raw === false ||
            this.blockStoreAccess !== "store-exclusive" ||
            localBlockStoreSafety(this.node).referenceDomain !==
                "caller-exclusive"
        ) {
            return { enabled: false, graceMs: 0 };
        }
        const requested = raw?.graceMs ?? SEGMENT_RECLAIM_DEFAULT_GRACE_MS;
        const floor = this.bootstrapConfig.maxSnapshotAgeMs;
        if (requested < floor && !this.segmentGraceWarned) {
            this.segmentGraceWarned = true;
            console.warn(
                `shared-fs: segmentReclaim.graceMs raised to ${floor} (bootstrap maxSnapshotAgeMs): joiners may still be fetching a manifest that old`
            );
        }
        return { enabled: true, graceMs: Math.max(requested, floor) };
    }

    /** Instance-local deterministic seam; intentionally absent from open args. */
    private setSegmentLedgerRuntimeForTest(
        overrides: Partial<SegmentLedgerRuntime> = {}
    ) {
        this.segmentLedgerRuntime = {
            ...createSegmentLedgerRuntime(),
            ...overrides,
        };
    }

    /**
     * Directory-less peers keep the ledger on the NODE, not the program
     * instance: the in-memory block store also lives on the node and
     * survives program close/reopen within a process, so the ledger must
     * too — an instance-scoped fallback would silently exempt every
     * generation retired before a reopen.
     */
    private nodeMemorySegmentLedgers(): Map<string, SegmentLedger> {
        const node: any = this.node;
        node.__sharedFsSegmentLedgers ??= new Map();
        return node.__sharedFsSegmentLedgers;
    }

    private segmentLedgerKey(): string {
        return this.address?.toString() ?? "unaddressed";
    }

    private async segmentLedgerPath(): Promise<string | undefined> {
        const directory = (this.node as any)?.directory as string | undefined;
        if (!directory) {
            return undefined;
        }
        const fs = await import("node:fs/promises");
        const { join } = await import("node:path");
        const dir = join(directory, "shared-fs-snapshots");
        const created = await fs.mkdir(dir, { recursive: true });
        if (created !== undefined) {
            for (const durableDirectory of [dir, directory]) {
                try {
                    const handle = await fs.open(durableDirectory, "r");
                    try {
                        await handle.sync();
                    } finally {
                        await handle.close();
                    }
                } catch (error) {
                    if (!directorySyncUnsupported(error)) throw error;
                }
            }
        }
        return join(dir, `${this.address?.toString() ?? "unaddressed"}.json`);
    }

    /**
     * Cross-process writer exclusion. A lock directory is the atomic claim;
     * its synced owner record permits conservative dead-owner recovery. A
     * stale claim is renamed to a token-specific tombstone (left in place so
     * concurrent stale cleaners cannot later steal a fresh owner's lock).
     */
    private async acquireSegmentLedgerLock(
        path: string,
        signal?: AbortSignal
    ): Promise<() => Promise<void>> {
        const fs = await import("node:fs/promises");
        const { join } = await import("node:path");
        const runtime =
            this.segmentLedgerRuntime ?? createSegmentLedgerRuntime();
        const lockPath = `${path}.lock`;
        const ownerPath = join(lockPath, "owner.json");
        const token = runtime.nextToken();
        const candidatePath = `${lockPath}.candidate-${token}`;
        const candidateOwnerPath = join(candidatePath, "owner.json");
        const releasePath = `${lockPath}.release-${token}`;
        const releaseOwnerPath = join(releasePath, "owner.json");
        const owner = JSON.stringify({
            token,
            pid: runtime.pid(),
            createdAtMs: runtime.wallClockMs(),
        });
        const deadline = runtime.monotonicMs() + SEGMENT_LEDGER_LOCK_TIMEOUT_MS;

        const throwIfAborted = () => {
            if (signal?.aborted) {
                throw segmentLedgerAbortReason(signal);
            }
        };
        const reapDeadOwner = async (): Promise<boolean> => {
            let parsed: {
                token?: unknown;
                pid?: unknown;
                createdAtMs?: unknown;
            };
            let ownerStat: Awaited<ReturnType<typeof fs.stat>>;
            try {
                parsed = JSON.parse(await fs.readFile(ownerPath, "utf8"));
                ownerStat = await fs.stat(ownerPath);
            } catch {
                // Missing/malformed ownership may be a live creator between
                // mkdir and its synced record. Fail closed rather than remove.
                return false;
            }
            if (
                typeof parsed.token !== "string" ||
                !/^[A-Za-z0-9_-]{1,128}$/.test(parsed.token) ||
                typeof parsed.pid !== "number" ||
                !Number.isSafeInteger(parsed.pid) ||
                parsed.pid <= 0 ||
                typeof parsed.createdAtMs !== "number" ||
                !Number.isFinite(parsed.createdAtMs)
            ) {
                return false;
            }
            const lastOwnedAtMs = Math.max(
                parsed.createdAtMs,
                ownerStat.mtimeMs
            );
            if (
                runtime.wallClockMs() - lastOwnedAtMs <
                SEGMENT_LEDGER_LOCK_STALE_MS
            ) {
                return false;
            }
            if (runtime.isProcessAlive(parsed.pid)) return false;
            const onEligible = runtime.onStage;
            if (onEligible) {
                await onEligible("lock-stale-owner-eligible", {
                    ledgerPath: path,
                    artifactPath: lockPath,
                    token: parsed.token,
                });
            }
            const stalePath = `${lockPath}.stale-${parsed.token}`;
            try {
                await fs.rename(lockPath, stalePath);
                const onStage = runtime.onStage;
                if (onStage) {
                    await onStage("lock-stale-owner-detached", {
                        ledgerPath: path,
                        artifactPath: stalePath,
                        token: parsed.token,
                    });
                }
                return true;
            } catch (error) {
                const code = (error as { code?: string })?.code ?? "";
                if (
                    ["EEXIST", "ENOTEMPTY", "ENOENT"].includes(code) ||
                    (process.platform === "win32" && code === "EPERM")
                ) {
                    return false;
                }
                throw error;
            }
        };

        // Fully prepare and sync ownership before publishing the fixed lock
        // path. A crash can leave an ignored candidate, never an ownerless
        // lock that wedges all future writers.
        await fs.mkdir(candidatePath);
        let candidateOwnerFile: Awaited<ReturnType<typeof fs.open>> | undefined;
        try {
            candidateOwnerFile = await fs.open(candidateOwnerPath, "wx", 0o600);
            await candidateOwnerFile.writeFile(owner, "utf8");
            await candidateOwnerFile.sync();
            await candidateOwnerFile.close();
            candidateOwnerFile = undefined;
            try {
                const candidateDirectory = await fs.open(candidatePath, "r");
                try {
                    await candidateDirectory.sync();
                } finally {
                    await candidateDirectory.close();
                }
            } catch (error) {
                if (!directorySyncUnsupported(error)) throw error;
            }
            const onStage = runtime.onStage;
            if (onStage) {
                await onStage("lock-candidate-durable", {
                    ledgerPath: path,
                    artifactPath: candidatePath,
                    token,
                });
            }
        } catch (error) {
            await candidateOwnerFile?.close().catch(() => {});
            await fs.rm(candidatePath, { recursive: true, force: true });
            throw error;
        }

        let acquired = false;
        try {
            for (;;) {
                let lockPathAbsent = false;
                try {
                    await fs.lstat(lockPath);
                } catch (error) {
                    if ((error as { code?: string })?.code === "ENOENT") {
                        lockPathAbsent = true;
                    } else {
                        throw error;
                    }
                }
                try {
                    if (!lockPathAbsent) {
                        const occupied = new Error(
                            "snapshot segment ledger lock path exists"
                        ) as NodeJS.ErrnoException;
                        occupied.code = "EEXIST";
                        throw occupied;
                    }
                    await fs.rename(candidatePath, lockPath);
                    acquired = true;
                    const release = async () => {
                        try {
                            const current = JSON.parse(
                                await fs.readFile(ownerPath, "utf8")
                            );
                            if (current?.token !== token) {
                                throw new SharedFsError(
                                    "EIO",
                                    "snapshot segment ledger lock ownership changed before release"
                                );
                            }
                        } catch (error) {
                            if (
                                (error as { code?: string })?.code === "ENOENT"
                            ) {
                                try {
                                    await fs.lstat(lockPath);
                                } catch (lockError) {
                                    if (
                                        (lockError as { code?: string })
                                            ?.code === "ENOENT"
                                    ) {
                                        return;
                                    }
                                    throw lockError;
                                }
                                throw new SharedFsError(
                                    "EIO",
                                    "snapshot segment ledger lock ownership was lost before release"
                                );
                            }
                            throw error;
                        }
                        try {
                            // Vacate the shared name atomically. Contenders
                            // may claim lockPath immediately afterward, while
                            // cleanup can touch only this owner's private path.
                            await fs.rename(lockPath, releasePath);
                        } catch (error) {
                            if (
                                (error as { code?: string })?.code === "ENOENT"
                            ) {
                                return;
                            }
                            throw error;
                        }
                        const onDetached = runtime.onStage;
                        if (onDetached) {
                            await onDetached("lock-release-detached", {
                                ledgerPath: path,
                                artifactPath: releasePath,
                                token,
                            });
                        }
                        let releasedOwner: any;
                        try {
                            releasedOwner = JSON.parse(
                                await fs.readFile(releaseOwnerPath, "utf8")
                            );
                        } catch {
                            // Never recursively remove a path whose moved
                            // ownership cannot still be proven.
                            throw new SharedFsError(
                                "EIO",
                                "snapshot segment ledger lock ownership was lost during release"
                            );
                        }
                        if (releasedOwner?.token !== token) {
                            throw new SharedFsError(
                                "EIO",
                                "snapshot segment ledger lock ownership changed during release"
                            );
                        }
                        await fs.rm(releasePath, {
                            recursive: true,
                            force: true,
                        });
                        const onCleaned = runtime.onStage;
                        if (onCleaned) {
                            await onCleaned("lock-release-cleaned", {
                                ledgerPath: path,
                                artifactPath: releasePath,
                                token,
                            });
                        }
                    };
                    const onAcquired = runtime.onStage;
                    if (onAcquired) {
                        try {
                            await onAcquired("lock-acquired", {
                                ledgerPath: path,
                                artifactPath: lockPath,
                                token,
                            });
                        } catch (error) {
                            await release();
                            throw error;
                        }
                    }
                    return release;
                } catch (error) {
                    const code = (error as { code?: string })?.code ?? "";
                    if (
                        !["EEXIST", "ENOTEMPTY"].includes(code) &&
                        !(process.platform === "win32" && code === "EPERM")
                    ) {
                        throw error;
                    }
                }
                // An already-admitted intent gets one immediate atomic claim
                // even when close has just aborted its context. If ownership
                // is contended, however, do not wait out the lock timeout.
                throwIfAborted();
                if (await reapDeadOwner()) continue;
                if (runtime.monotonicMs() >= deadline) {
                    throw new SharedFsError(
                        "EIO",
                        "snapshot segment ledger is locked by another live writer"
                    );
                }
                await runtime.waitForRetry(
                    SEGMENT_LEDGER_LOCK_RETRY_MS,
                    signal
                );
            }
        } finally {
            if (!acquired) {
                await fs.rm(candidatePath, {
                    recursive: true,
                    force: true,
                });
            }
        }
    }

    /** Same-directory temp + fsync + atomic rename + parent-directory fsync. */
    private async replaceSegmentLedger(path: string, contents: string) {
        const fs = await import("node:fs/promises");
        const { dirname } = await import("node:path");
        const runtime =
            this.segmentLedgerRuntime ?? createSegmentLedgerRuntime();
        const token = runtime.nextToken();
        const tempPath = `${path}.tmp-${token}`;
        let file: Awaited<ReturnType<typeof fs.open>> | undefined;
        let renamed = false;
        try {
            file = await fs.open(tempPath, "wx", 0o600);
            await file.writeFile(contents, "utf8");
            await file.sync();
            await file.close();
            file = undefined;
            const onTempDurable = runtime.onStage;
            if (onTempDurable) {
                await onTempDurable("ledger-temp-durable", {
                    ledgerPath: path,
                    artifactPath: tempPath,
                    token,
                });
            }
            await fs.rename(tempPath, path);
            renamed = true;
            const onReplaced = runtime.onStage;
            if (onReplaced) {
                await onReplaced("ledger-replaced", {
                    ledgerPath: path,
                    artifactPath: path,
                    token,
                });
            }
            try {
                const parent = await fs.open(dirname(path), "r");
                try {
                    await parent.sync();
                } finally {
                    await parent.close();
                }
            } catch (error) {
                if (!directorySyncUnsupported(error)) throw error;
            }
            const onDirectoryDurable = runtime.onStage;
            if (onDirectoryDurable) {
                await onDirectoryDurable("ledger-directory-durable", {
                    ledgerPath: path,
                    artifactPath: dirname(path),
                    token,
                });
            }
        } finally {
            await file?.close().catch(() => {});
            if (!renamed) {
                await fs.unlink(tempPath).catch((error) => {
                    if ((error as { code?: string })?.code !== "ENOENT") {
                        throw error;
                    }
                });
            }
        }
    }

    private async loadSegmentLedger(): Promise<SegmentLedger> {
        const empty: SegmentLedger = {
            v: 1,
            generation: 0,
            current: null,
            retired: [],
        };
        const path = await this.segmentLedgerPath();
        let ledger: SegmentLedger;
        if (!path) {
            const store = this.nodeMemorySegmentLedgers();
            const stored = store.get(this.segmentLedgerKey());
            if (!stored) {
                store.set(this.segmentLedgerKey(), empty);
            }
            ledger = stored ?? empty;
        } else {
            try {
                const { readFile } = await import("node:fs/promises");
                ledger = normalizeSegmentLedger(
                    JSON.parse(await readFile(path, "utf8"))
                );
            } catch {
                ledger = empty;
            }
        }
        if (
            !this.segmentLedgerReconciled &&
            !ledger.current &&
            ledger.retired.length === 0
        ) {
            // Startup reconciliation: an empty ledger beside a live own
            // manifest means the ledger was lost — reseed the live
            // generation. Pre-upgrade historic generations were never
            // recorded and stay permanently exempt (safety rule): a
            // one-time bloat that stops growing once reclamation ships.
            const doc = await this.getDocument<SharedFsEntry>(
                `bootstrap:${this.authorKey()}`
            );
            if (doc instanceof BootstrapManifest) {
                try {
                    const payload = deserialize(
                        doc.payloadBytes,
                        SnapshotManifestPayload
                    );
                    ledger.current = {
                        cids: payload.segments.map((segment) => ({
                            cid: segment.cid,
                            bytes: Number(segment.byteLength),
                        })),
                        publishedAtMs: Number(payload.createdAtWallMs),
                        snapshotSeq: payload.snapshotSeq.toString(),
                    };
                } catch {
                    // Corrupt own manifest: nothing safe to seed.
                }
            }
        }
        this.segmentLedgerReconciled = true;
        return ledger;
    }

    /**
     * Generation-CAS write under a cross-process lock. The disk generation
     * is read only after ownership is acquired, so read/merge/replace is one
     * serialized transaction rather than a check-then-write TOCTOU.
     */
    private async saveSegmentLedgerCas(
        loadedGeneration: number,
        next: SegmentLedger,
        reapedCids?: Set<string>,
        signal?: AbortSignal
    ): Promise<boolean> {
        const path = await this.segmentLedgerPath();
        const runtime =
            this.segmentLedgerRuntime ?? createSegmentLedgerRuntime();
        const removeReaped = (ledger: SegmentLedger) => {
            if (!reapedCids || reapedCids.size === 0) return;
            // Successful rm is the invariant's sanctioned exit: a merged
            // concurrent copy must not resurrect already-removed cids.
            ledger.retired = ledger.retired
                .map((gen) => ({
                    ...gen,
                    cids: gen.cids.filter(
                        (entry) => !reapedCids.has(entry.cid)
                    ),
                }))
                .filter((gen) => gen.cids.length > 0);
        };
        if (!path) {
            // No await below: this read/merge/write is atomic on the JS turn
            // even across multiple program instances sharing the same node.
            const store = this.nodeMemorySegmentLedgers();
            const disk = store.get(this.segmentLedgerKey());
            const diskGeneration = disk?.generation ?? 0;
            const payload =
                disk && diskGeneration !== loadedGeneration
                    ? mergeSegmentLedgers(disk, next, this.clock())
                    : next;
            removeReaped(payload);
            capSegmentRetired(payload);
            payload.generation = Math.max(diskGeneration, loadedGeneration) + 1;
            store.set(this.segmentLedgerKey(), payload);
            return true;
        }
        const fs = await import("node:fs/promises");
        const release = await this.acquireSegmentLedgerLock(path, signal);
        try {
            let disk: SegmentLedger | undefined;
            try {
                disk = normalizeSegmentLedger(
                    JSON.parse(await fs.readFile(path, "utf8"))
                );
                if (
                    !Number.isSafeInteger(disk.generation) ||
                    disk.generation < 0
                ) {
                    throw new Error("invalid segment ledger generation");
                }
            } catch (error) {
                if ((error as { code?: string })?.code === "ENOENT") {
                    disk = undefined;
                } else {
                    throw new SharedFsError(
                        "EIO",
                        "snapshot segment ledger is unreadable; refusing to overwrite owned segment intent"
                    );
                }
            }
            const diskGeneration = disk?.generation ?? 0;
            const onLedgerRead = runtime.onStage;
            if (onLedgerRead) {
                await onLedgerRead("ledger-read", {
                    ledgerPath: path,
                    artifactPath: path,
                    loadedGeneration,
                    diskGeneration,
                });
            }
            const payload =
                disk && diskGeneration !== loadedGeneration
                    ? mergeSegmentLedgers(disk, next, this.clock())
                    : next;
            removeReaped(payload);
            capSegmentRetired(payload);
            payload.generation = Math.max(diskGeneration, loadedGeneration) + 1;
            await this.replaceSegmentLedger(path, JSON.stringify(payload));
            return true;
        } finally {
            await release();
        }
    }

    /** Publish-time intent record; manifest publication requires its success. */
    private recordSegmentIntent(
        newCids: SegmentLedgerCid[],
        prevDocCids: SegmentLedgerCid[],
        prevSeq: string,
        newSeq: string,
        context?: MaintenanceContext
    ): Promise<void> {
        this.segmentLedgerChain ??= Promise.resolve();
        const run = this.segmentLedgerChain.then(async () => {
            const ledger = await this.loadSegmentLedger();
            const loadedGeneration = ledger.generation;
            const now = this.clock();
            const newSet = new Set(newCids.map((c) => c.cid));
            const prev = new Map<string, number>();
            for (const entry of [
                ...prevDocCids,
                ...(ledger.current?.cids ?? []),
            ]) {
                prev.set(entry.cid, entry.bytes);
            }
            const retiredNow = [...prev.entries()]
                .filter(([cid]) => !newSet.has(cid))
                .map(([cid, bytes]) => ({ cid, bytes }));
            const nextLedger: SegmentLedger = {
                v: 1,
                generation: loadedGeneration,
                current: {
                    cids: newCids,
                    publishedAtMs: now,
                    snapshotSeq: newSeq,
                },
                retired: [
                    ...ledger.retired,
                    ...(retiredNow.length > 0
                        ? [
                              {
                                  cids: retiredNow,
                                  retiredAtMs: now,
                                  snapshotSeq: prevSeq,
                              },
                          ]
                        : []),
                ],
            };
            capSegmentRetired(nextLedger);
            const saved = await this.saveSegmentLedgerCas(
                loadedGeneration,
                nextLedger,
                undefined,
                context?.signal
            );
            if (!saved) {
                throw new SharedFsError(
                    "EIO",
                    "snapshot segment intent could not be persisted after repeated ledger generation conflicts"
                );
            }
        });
        this.segmentLedgerChain = run.then(
            () => undefined,
            () => undefined
        );
        return this.trackMaintenanceTask(run);
    }

    private reapSnapshotSegments(
        nowMsArg?: number,
        context?: MaintenanceContext
    ): Promise<{ deleted: number; bytes: bigint }> {
        const ownedContext = context ?? this.maintenanceContextIfActive();
        if (!ownedContext) {
            return Promise.resolve({ deleted: 0, bytes: 0n });
        }
        // Disabled/shared/unknown stores have no deletion plane to fence.
        // A caller's store-exclusive assertion is insufficient unless the
        // actual blocks service also declares a caller-exclusive namespace.
        // Return synchronously instead of waiting behind a publisher.
        if (!this.segmentReclaimSettings().enabled || !this.isFullReplica()) {
            return Promise.resolve({ deleted: 0, bytes: 0n });
        }
        return this.queueSnapshotBlockStoreTask(() => {
            // Lock order is always block store -> ledger. snapshotWrite holds
            // the same outer fence before recordSegmentIntent joins ledger.
            this.segmentLedgerChain ??= Promise.resolve();
            const run = this.segmentLedgerChain.then(() =>
                this.reapSnapshotSegmentsInner(nowMsArg, ownedContext)
            );
            this.segmentLedgerChain = run.then(
                () => undefined,
                () => undefined
            );
            return run;
        });
    }

    private async reapSnapshotSegmentsInner(
        nowMsArg?: number,
        context?: MaintenanceContext
    ): Promise<{ deleted: number; bytes: bigint }> {
        const zero = { deleted: 0, bytes: 0n };
        if (context && !this.maintenanceContextActive(context)) {
            return zero;
        }
        const settings = this.segmentReclaimSettings();
        if (!settings.enabled || !this.isFullReplica()) {
            return zero;
        }
        const now = nowMsArg ?? this.clock();
        const ledger = await this.loadSegmentLedger();
        if (context && !this.maintenanceContextActive(context)) {
            return zero;
        }
        const loadedGeneration = ledger.generation;
        const expired = ledger.retired.filter(
            (gen) => gen.retiredAtMs <= now - settings.graceMs
        );
        if (expired.length === 0) {
            return zero;
        }
        // Liveness re-verification at deletion time. Own manifest absent:
        // SKIP entirely — fail-safe, the next successful publish restores
        // it. Any parse failure: ABORT — never delete on a corrupt view.
        const own = await this.getDocument<SharedFsEntry>(
            `bootstrap:${this.authorKey()}`
        );
        if (context && !this.maintenanceContextActive(context)) {
            return zero;
        }
        if (!(own instanceof BootstrapManifest)) {
            return zero;
        }
        const protectedCids = new Set<string>();
        try {
            for (const segment of deserialize(
                own.payloadBytes,
                SnapshotManifestPayload
            ).segments) {
                protectedCids.add(segment.cid);
            }
        } catch {
            return zero;
        }
        for (const entry of ledger.current?.cids ?? []) {
            protectedCids.add(entry.cid);
        }
        for (const gen of ledger.retired) {
            if (gen.retiredAtMs > now - settings.graceMs) {
                for (const entry of gen.cids) {
                    protectedCids.add(entry.cid);
                }
            }
        }
        // Every OTHER locally-known live manifest too: identical shard
        // content across authors dedups to identical cids, and reaping one
        // out from under a joiner bootstrapping from an offline author
        // would cost an avoidable availability dip. One indexed scan.
        const manifestDocs = await this.entries.index
            .iterate(
                {
                    query: [
                        new StringMatch({
                            key: "kind",
                            value: "bootstrap-manifest",
                        }),
                    ],
                },
                { local: true, remote: false, resolve: true }
            )
            .all();
        if (context && !this.maintenanceContextActive(context)) {
            return zero;
        }
        for (const doc of manifestDocs as any[]) {
            if (!(doc instanceof BootstrapManifest) || doc.id === own.id) {
                continue;
            }
            try {
                for (const segment of deserialize(
                    doc.payloadBytes,
                    SnapshotManifestPayload
                ).segments) {
                    protectedCids.add(segment.cid);
                }
            } catch {
                return zero; // corrupt view: abort, never delete
            }
        }
        const currentSet = new Set(
            (ledger.current?.cids ?? []).map((entry) => entry.cid)
        );
        const rmCandidates = new Map<string, number>();
        for (const gen of expired) {
            for (const entry of gen.cids) {
                if (!protectedCids.has(entry.cid)) {
                    rmCandidates.set(entry.cid, entry.bytes);
                }
            }
        }
        const blocks: any = this.node.services.blocks;
        // `acknowledgedSet` leaves the ledger after CAS: it includes blocks
        // deleted now and blocks already absent from an earlier delete whose
        // ledger CAS failed. Only `newlyDeletedSet` contributes report bytes.
        const acknowledgedSet = new Set<string>();
        const newlyDeletedSet = new Set<string>();
        const failedSet = new Set<string>();
        let bytes = 0n;
        const cids = [...rmCandidates.keys()];
        const presentCids: string[] = [];
        const markDeleted = (cid: string) => {
            acknowledgedSet.add(cid);
            if (!newlyDeletedSet.has(cid)) {
                newlyDeletedSet.add(cid);
                bytes += BigInt(rmCandidates.get(cid) ?? 0);
            }
        };
        for (const cid of cids) {
            if (context && !this.maintenanceContextActive(context)) {
                break;
            }
            if (typeof blocks.has !== "function") {
                presentCids.push(cid);
                continue;
            }
            try {
                if (await blocks.has(cid)) {
                    presentCids.push(cid);
                } else {
                    acknowledgedSet.add(cid);
                }
            } catch {
                // A presence probe failure is not proof of absence. Let rm
                // make the authoritative attempt below.
                presentCids.push(cid);
            }
        }
        let batchDone = false;
        if (
            presentCids.length > 0 &&
            typeof blocks.rmMany === "function" &&
            (!context || this.maintenanceContextActive(context))
        ) {
            try {
                await blocks.rmMany(presentCids);
                batchDone = true;
                for (const cid of presentCids) {
                    markDeleted(cid);
                }
            } catch {
                batchDone = false;
            }
        }
        if (!batchDone) {
            for (const cid of presentCids) {
                if (context && !this.maintenanceContextActive(context)) {
                    break;
                }
                if (typeof blocks.has === "function") {
                    try {
                        if (!(await blocks.has(cid))) {
                            // rmMany may have deleted a prefix before failing,
                            // or a previous run may have deleted it before a
                            // failed CAS. Acknowledge without counting bytes.
                            acknowledgedSet.add(cid);
                            continue;
                        }
                    } catch {
                        // Fall through to rm; presence remains unknown.
                    }
                }
                try {
                    await blocks.rm(cid);
                    markDeleted(cid);
                } catch {
                    if (typeof blocks.has === "function") {
                        try {
                            if (!(await blocks.has(cid))) {
                                acknowledgedSet.add(cid);
                                continue;
                            }
                        } catch {
                            // Unknown remains retryable in the ledger.
                        }
                    }
                    failedSet.add(cid);
                }
            }
        }
        // Drop processed cids and gens. A cid may leave a gen only when it
        // was rm'd or lives in `current` (the invariant); cids protected by
        // OTHER manifests stay for retry once those retire.
        const expiredSet = new Set(expired);
        const nextRetired: SegmentLedgerGen[] = [];
        for (const gen of ledger.retired) {
            if (!expiredSet.has(gen)) {
                nextRetired.push(gen);
                continue;
            }
            const remaining = gen.cids.filter(
                (entry) =>
                    !acknowledgedSet.has(entry.cid) &&
                    !currentSet.has(entry.cid)
            );
            if (remaining.length > 0) {
                nextRetired.push({ ...gen, cids: remaining });
            }
        }
        if (failedSet.size > 0) {
            this.segmentReapFailureCycles++;
            if (
                this.segmentReapFailureCycles >=
                SEGMENT_REAP_FAILURE_WARN_CYCLES
            ) {
                console.warn(
                    `shared-fs: segment reclamation has failed to rm ${failedSet.size} block(s) for ${this.segmentReapFailureCycles} consecutive cycles (read-only block store?)`
                );
            }
        } else {
            this.segmentReapFailureCycles = 0;
        }
        const nextLedger: SegmentLedger = {
            v: 1,
            generation: loadedGeneration,
            current: ledger.current,
            retired: nextRetired,
        };
        const saved = await this.saveSegmentLedgerCas(
            loadedGeneration,
            nextLedger,
            acknowledgedSet,
            context?.signal
        );
        if (!saved) {
            throw new SharedFsError(
                "EIO",
                "reaped snapshot segments could not be acknowledged after repeated ledger generation conflicts"
            );
        }
        return { deleted: newlyDeletedSet.size, bytes };
    }

    /**
     * Context.modified in milliseconds regardless of the underlying clock
     * scale (wall-clock nanoseconds vs milliseconds), detected by magnitude.
     */
    private contextModifiedMs(context: any): number {
        const raw = Number(context?.modified ?? 0);
        return raw > 1e15 ? raw / 1e6 : raw;
    }

    /**
     * H0-verified chunk delete: resolve the bytes first (the only recovery
     * source once the CUT prunes the chain), delete, and when the CUT landed
     * on a head other than the one eligibility was computed against (a
     * concurrent re-put won the race) restore the chunk and count the
     * recovery instead of the deletion. Chunk ids are intentionally NOT
     * added to gcSuppressed: with refcount genuinely zero the resurrection
     * guard cannot fire, and suppressing it would blind this replica's only
     * local defense during the sweep window.
     */
    private async deleteChunkVerified(
        chunkId: string,
        expectedHead: string | undefined,
        sizeHint: number,
        report: GcReport,
        context?: MaintenanceContext
    ) {
        if (context) this.throwIfMaintenanceInactive(context);
        const value = await this.getDocument<FileChunk>(chunkId);
        if (context) this.throwIfMaintenanceInactive(context);
        if (!(value instanceof FileChunk)) {
            // The resolved bytes are the only source from which a concurrent
            // head-mismatch CUT can be repaired. Never initiate deletion when
            // that recovery value is unavailable.
            throw new SharedFsError(
                "EIO",
                `chunk ${chunkId} could not be resolved before verified deletion`
            );
        }
        try {
            // Once the CUT starts, finish its head-mismatch recovery even if
            // close aborts the surrounding run.
            const result: any = await this.entries.del(chunkId);
            const cutTarget = result?.entry?.meta?.next?.[0];
            if (expectedHead && cutTarget && cutTarget !== expectedHead) {
                await this.entries.put(value);
                report.cutRecoveries++;
                return;
            }
            report.deletedChunks++;
            report.reclaimedChunkBytes += BigInt(sizeHint);
        } catch (error) {
            if (!(error instanceof NotFoundError)) {
                throw error;
            }
        }
    }

    private gcRunning = false;
    private gcRunningGeneration: number | undefined;

    async collectGarbage(options: GcOptions = {}): Promise<GcReport> {
        this.assertSafeMaintenanceReady("collectGarbage");
        const context = this.currentMaintenanceContext("collectGarbage");
        return this.collectGarbageForContext(options, context);
    }

    private collectGarbageForContext(
        options: GcOptions,
        context: MaintenanceContext
    ): Promise<GcReport> {
        this.throwIfMaintenanceInactive(context);
        if (this.gcRunning) {
            throw new SharedFsError(
                "EINVAL",
                "collectGarbage is already running on this instance"
            );
        }
        this.gcRunning = true;
        this.gcRunningGeneration = context.generation;
        const run = (async () => {
            try {
                // A fresh open may still be deciding whether to bootstrap (a
                // few seconds of manifest discovery); wait that decision out
                // instead of failing spuriously.
                await this.bootstrapDecision.catch(() => {});
                this.throwIfMaintenanceInactive(context);
                if (
                    this.bootstrapPhase !== "off" &&
                    this.bootstrapPhase !== "converged"
                ) {
                    // Belt and braces over the arrival-age and empty-ledger
                    // shields: a partial replica must not plan retirements.
                    throw new SharedFsError(
                        "ERR_GC_PHASE",
                        "collectGarbage is unavailable until the cold-start bootstrap converges"
                    );
                }
                return await this.collectGarbageInner(options, context);
            } finally {
                if (this.gcRunningGeneration === context.generation) {
                    this.gcRunning = false;
                    this.gcRunningGeneration = undefined;
                    // Suppression must never outlive the run — a leaked id
                    // would permanently blind Guard D for documents an
                    // aborted run was deleting.
                    this.gcSuppressed.clear();
                }
            }
        })();
        return this.trackMaintenanceTask(run);
    }

    private async collectGarbageInner(
        options: GcOptions = {},
        context?: MaintenanceContext
    ): Promise<GcReport> {
        if (context) this.throwIfMaintenanceInactive(context);
        if (!this.isFullReplica()) {
            const error = new SharedFsError(
                "EINVAL",
                "collectGarbage requires a full replica (replicate: { factor: 1 })"
            );
            // Scheduler hint: a precondition, not a transient failure.
            (error as any).gcPermanent = true;
            throw error;
        }
        if (context) this.throwIfMaintenanceInactive(context);
        if (
            this.trustGraph &&
            !(await this.isTrustedWriter(this.node.identity.publicKey))
        ) {
            const error = new SharedFsError(
                "EINVAL",
                "collectGarbage requires a trusted writer key"
            );
            (error as any).gcPermanent = true;
            throw error;
        }
        if (context) this.throwIfMaintenanceInactive(context);
        const config = {
            keepVersions: options.keepVersions ?? GC_DEFAULTS.keepVersions,
            retentionMs: options.retentionMs ?? GC_DEFAULTS.retentionMs,
            graceMs: options.graceMs ?? GC_DEFAULTS.graceMs,
            chunkGraceMs: options.chunkGraceMs ?? GC_DEFAULTS.chunkGraceMs,
            namingGraceMs: options.namingGraceMs ?? GC_DEFAULTS.namingGraceMs,
            settleMs: options.settleMs ?? GC_DEFAULTS.settleMs,
            minOrphanSpanMs:
                options.minOrphanSpanMs ?? GC_DEFAULTS.minOrphanSpanMs,
            namingHeadStabilityMs:
                options.namingHeadStabilityMs ??
                GC_DEFAULTS.namingHeadStabilityMs,
            namingCompactionBatchLimit:
                options.namingCompactionBatchLimit ??
                GC_DEFAULTS.namingCompactionBatchLimit,
            chunkSweep: options.chunkSweep ?? ("ledger" as const),
            scope: options.scope,
            dryRun: options.dryRun ?? false,
            nowMs: options.nowMs ?? this.clock(),
        };
        const report: GcReport = {
            dryRun: config.dryRun,
            healedChunks: 0,
            damagedNodeIds: [],
            retiredVersions: 0,
            compactedNamingEvents: 0,
            purgedNodes: 0,
            deletedChunks: 0,
            reclaimedChunkBytes: 0n,
            chunkCandidatesRecorded: 0,
            purgeCandidatesRecorded: 0,
            conflictedNodes: 0,
            cutRecoveries: 0,
            manifestsRetired: 0,
            segmentBlocksDeleted: 0,
            reclaimedSegmentBytes: 0n,
            warnings: [],
        };
        // W1's dedup-skip safety depends on the invariant skipHorizon <=
        // retention - max(grace, 48h): a witness version younger than the
        // horizon must be unretirable everywhere while a new write
        // propagates. The horizon is fixed at authoring time, so retention
        // is clamped up rather than letting an aggressive option break W1.
        // Fixed 48h propagation slack regardless of horizon: short horizons
        // must not also shorten the window a slow replica has to object.
        const retentionFloor =
            this.skipHorizonMs + Math.max(config.graceMs, 2 * DAY_MS);
        if (config.retentionMs < retentionFloor) {
            report.warnings.push(
                `retentionMs raised to ${retentionFloor} to preserve the dedup-skip safety invariant`
            );
            config.retentionMs = retentionFloor;
        }
        const loaded = await this.loadGcLedger();
        if (context) this.throwIfMaintenanceInactive(context);
        const ledger: GcLedger = config.dryRun
            ? JSON.parse(JSON.stringify(loaded))
            : loaded;
        const runStartedMs = config.nowMs;

        const settle = (ms: number): Promise<void> =>
            context
                ? this.maintenanceDelay(ms, context)
                : new Promise<void>((resolve) => setTimeout(resolve, ms));

        // ---------------- PLAN (pure function of the local set) -----------
        const buildPlan = async () => {
            const pins = this.activePins();
            const namingDocs = await this.queryDocuments<NamingEvent>([
                new StringMatch({ key: "kind", value: "naming" }),
            ]);
            const namingByNode = new Map<string, NamingEvent[]>();
            for (const event of namingDocs) {
                const list = namingByNode.get(event.nodeId) ?? [];
                list.push(event);
                namingByNode.set(event.nodeId, list);
            }
            const namingStates = new Map<string, NodeNamingState>();
            for (const [nodeId, events] of namingByNode) {
                const state = computeNamingState(nodeId, events);
                if (state) {
                    namingStates.set(nodeId, state);
                }
            }
            const versionDocs = await this.queryDocuments<SharedFsEntry>([
                new StringMatch({ key: "kind", value: "file-version" }),
            ]);
            const versionsByNode = new Map<string, FileVersion[]>();
            for (const doc of versionDocs) {
                if (doc instanceof FileVersion) {
                    const list = versionsByNode.get(doc.nodeId) ?? [];
                    list.push(doc);
                    versionsByNode.set(doc.nodeId, list);
                }
            }
            // Arrival times (Context.modified) via one index-only pass per
            // kind.
            const modifiedMs = new Map<string, number>();
            for (const kind of ["file-version", "naming"] as const) {
                for (const row of await this.arrivalRows(kind)) {
                    modifiedMs.set(
                        row.id,
                        this.contextModifiedMs(row.__context)
                    );
                }
            }
            const ageOk = (
                doc: { id: string; createdAt: bigint },
                ms: number
            ) =>
                Number(doc.createdAt) <= runStartedMs - ms &&
                (modifiedMs.get(doc.id) ?? runStartedMs) <= runStartedMs - ms;

            const conflictedNodeIds = new Set<string>();
            for (const conflict of await this.namingConflicts()) {
                conflictedNodeIds.add(conflict.nodeId);
                for (const shadowed of conflict.shadowedNodeIds ?? []) {
                    conflictedNodeIds.add(shadowed);
                }
            }
            report.conflictedNodes = conflictedNodeIds.size;

            let scopeNodeIds: Set<string> | undefined;
            if (config.scope) {
                const prefix = normalizeFsPath(config.scope);
                scopeNodeIds = new Set();
                const cache = new Map<string, NodeNamingState>(namingStates);
                for (const nodeId of namingStates.keys()) {
                    const path = await this.pathForNode(nodeId, cache);
                    if (
                        prefix === "/" ||
                        path === prefix ||
                        path.startsWith(prefix + "/")
                    ) {
                        scopeNodeIds.add(nodeId);
                    }
                }
            }
            const inScope = (nodeId: string) =>
                !scopeNodeIds || scopeNodeIds.has(nodeId);

            type DagPlan = {
                retire: Map<string, FileVersion | NamingEvent>;
            };
            const planDag = <T extends { id: string; createdAt: bigint }>(
                docs: T[],
                parentsOf: (doc: T) => string[],
                heads: T[],
                keep: Set<string>,
                cap?: { limit: number; depthOf: (doc: T) => bigint },
                isCopy?: (doc: T) => boolean
            ): Map<string, T> => {
                const byId = new Map(docs.map((doc) => [doc.id, doc]));
                const children = new Map<string, string[]>();
                for (const doc of docs) {
                    for (const parent of parentsOf(doc)) {
                        if (byId.has(parent)) {
                            const list = children.get(parent) ?? [];
                            list.push(doc.id);
                            children.set(parent, list);
                        }
                    }
                }
                // Present documents reachable through one or more parent
                // links. An explicit stack keeps deep histories off the
                // call stack, and only the heads' sets are materialized.
                const ancestorsOf = (id: string): Set<string> => {
                    const out = new Set<string>();
                    const stack = [id];
                    while (stack.length > 0) {
                        const doc = byId.get(stack.pop()!);
                        if (!doc) {
                            continue;
                        }
                        for (const parent of parentsOf(doc)) {
                            if (byId.has(parent) && !out.has(parent)) {
                                out.add(parent);
                                stack.push(parent);
                            }
                        }
                    }
                    return out;
                };
                // Strict COMMON ancestors of every head: conflicted nodes
                // compact shared history only; branch-exclusive documents
                // stay until the conflict resolves.
                let common: Set<string> | undefined;
                for (const head of heads) {
                    const ancestors = ancestorsOf(head.id);
                    common = common
                        ? new Set([...common].filter((id) => ancestors.has(id)))
                        : new Set(ancestors);
                }
                const retire = new Map<string, T>();
                for (const id of common ?? []) {
                    if (!keep.has(id)) {
                        const doc = byId.get(id);
                        if (doc) {
                            retire.set(id, doc);
                        }
                    }
                }
                if (cap && retire.size > cap.limit) {
                    // Bound upgrade-day bursts (years of backlog on a busy
                    // node): keep the shallowest N — ancestors retire before
                    // descendants — and let the fixpoint below un-retire any
                    // child-set whose deletion would promote a survivor.
                    // Successive runs drain the backlog layer by layer.
                    const shallowest = [...retire.values()].sort((a, b) => {
                        const da = cap.depthOf(a);
                        const db = cap.depthOf(b);
                        if (da !== db) {
                            return da < db ? -1 : 1;
                        }
                        return a.id < b.id ? -1 : 1;
                    });
                    retire.clear();
                    for (const doc of shallowest.slice(0, cap.limit)) {
                        retire.set(doc.id, doc);
                    }
                }
                // Grace-closure fixpoint: never leave a surviving doc whose
                // every present child is being retired — deleting them would
                // promote the survivor to a spurious head. Every recorded
                // copy also references the version its run repeats (see
                // copyParentIds), so a kept version is the parent of every
                // copy of its run, and of children that are copies one is
                // enough: keep the children that are not copies, else one
                // copy a survivor builds on, else the newest copy. The other
                // copies stay retired, so a run of saves of the same bytes
                // older than the keepVersions window does not pile up.
                const newer = (a: T, b: T) =>
                    Number(b.createdAt) - Number(a.createdAt) ||
                    compareIds(b.id, a.id);
                let changed = true;
                while (changed) {
                    changed = false;
                    for (const doc of docs) {
                        if (retire.has(doc.id)) {
                            continue;
                        }
                        const kids = children.get(doc.id) ?? [];
                        if (
                            kids.length > 0 &&
                            kids.every((kid) => retire.has(kid))
                        ) {
                            let spared = isCopy
                                ? kids.filter((kid) => !isCopy(byId.get(kid)!))
                                : kids;
                            if (spared.length === 0) {
                                spared = [
                                    kids.find((kid) =>
                                        (children.get(kid) ?? []).some(
                                            (child) => !retire.has(child)
                                        )
                                    ) ??
                                        kids
                                            .map((kid) => byId.get(kid)!)
                                            .sort(newer)[0].id,
                                ];
                            }
                            for (const kid of spared) {
                                retire.delete(kid);
                                changed = true;
                            }
                        }
                    }
                }
                return retire;
            };

            // Version retirement per node.
            const versionRetire = new Map<string, FileVersion>();
            for (const [nodeId, docs] of versionsByNode) {
                if (!inScope(nodeId)) {
                    continue;
                }
                const naming = namingStates.get(nodeId);
                const heads = this.contentHeads(docs);
                const keep = new Set<string>();
                for (const head of heads) {
                    keep.add(head.id);
                }
                if (naming?.winner.deleted) {
                    const observed = new Set(
                        (naming.winner as NamingEvent).observedContentHeads
                    );
                    for (const doc of docs) {
                        // Recoverables and everything the delete observed.
                        if (!observed.has(doc.id)) {
                            keep.add(doc.id);
                        }
                    }
                    for (const id of observed) {
                        keep.add(id);
                    }
                }
                // The newest keepVersions versions stay, recorded copies
                // included: a mount save of unchanged bytes was an ordinary
                // version before, and an open file may be based on one (see
                // planDag for runs of them older than these). A copy with
                // its copied parent's mtime (an unchanged writeFile or
                // writeBatch save, which recorded nothing before) stays too
                // while within them, but is not counted, so it never pushes
                // an older version out.
                const docById = new Map(docs.map((doc) => [doc.id, doc]));
                const repeatsParent = (doc: FileVersion) =>
                    doc.parentVersionIds.some((id) => {
                        const parent = docById.get(id);
                        return (
                            parent !== undefined &&
                            parent.id !== doc.id &&
                            parent.id.slice(0, RECORDED_COPY_PREFIX_CHARS) ===
                                doc.id.slice(0, RECORDED_COPY_PREFIX_CHARS) &&
                            parent.mtime === doc.mtime
                        );
                    });
                const newest = [...docs].sort(
                    (a, b) =>
                        Number(b.createdAt) - Number(a.createdAt) ||
                        compareIds(b.id, a.id)
                );
                let counted = 0;
                for (const doc of newest) {
                    if (counted >= config.keepVersions) {
                        break;
                    }
                    keep.add(doc.id);
                    if (!repeatsParent(doc)) {
                        counted++;
                    }
                }
                // Heads holding the same bytes with different metadata show
                // a merge against their nearest common version (headMeta):
                // keep it, or stat and the next write would lose a change.
                const byHash = new Map<string | undefined, FileVersion[]>();
                for (const head of heads) {
                    const group = byHash.get(head.contentHash) ?? [];
                    group.push(head);
                    byHash.set(head.contentHash, group);
                }
                let docRows: Map<string, FileVersion> | undefined;
                for (const group of byHash.values()) {
                    if (
                        group.some(
                            (head) =>
                                head.mode !== group[0].mode ||
                                head.mtime !== group[0].mtime
                        )
                    ) {
                        docRows ??= new Map(docs.map((doc) => [doc.id, doc]));
                        const base = metaMergeBase(group, docRows);
                        if (base) {
                            keep.add(base.id);
                        }
                    }
                }
                for (const doc of docs) {
                    if (!ageOk(doc, config.retentionMs)) {
                        keep.add(doc.id);
                    }
                    if (!ageOk(doc, config.graceMs)) {
                        keep.add(doc.id);
                    }
                    if (pins.has(doc.id)) {
                        keep.add(doc.id);
                    }
                }
                // Witness rule: a doc is only retirable when some strict
                // present descendant is itself grace-old (supersession must
                // be causal AND settled).
                const byId = new Map(docs.map((doc) => [doc.id, doc]));
                const descendants = new Map<string, Set<string>>();
                for (const doc of docs) {
                    for (const parent of doc.parentVersionIds) {
                        if (byId.has(parent)) {
                            const set = descendants.get(parent) ?? new Set();
                            set.add(doc.id);
                            descendants.set(parent, set);
                        }
                    }
                }
                const hasSettledDescendant = (id: string): boolean => {
                    const seen = new Set<string>();
                    const queue = [...(descendants.get(id) ?? [])];
                    while (queue.length > 0) {
                        const next = queue.pop()!;
                        if (seen.has(next)) {
                            continue;
                        }
                        seen.add(next);
                        const doc = byId.get(next);
                        if (doc && ageOk(doc, config.graceMs)) {
                            return true;
                        }
                        for (const deep of descendants.get(next) ?? []) {
                            queue.push(deep);
                        }
                    }
                    return false;
                };
                for (const doc of docs) {
                    if (!keep.has(doc.id) && !hasSettledDescendant(doc.id)) {
                        keep.add(doc.id);
                    }
                }
                const retire = planDag(
                    docs,
                    (doc) => doc.parentVersionIds,
                    heads,
                    keep,
                    undefined,
                    isRecordedCopy
                );
                for (const [id, doc] of retire) {
                    versionRetire.set(id, doc);
                }
            }

            // Naming compaction per eligible node.
            const namingRetire = new Map<string, NamingEvent>();
            for (const [nodeId, state] of namingStates) {
                if (!inScope(nodeId) || conflictedNodeIds.has(nodeId)) {
                    continue;
                }
                // Arrival stability, not author age, gates the node: the
                // old every-head-fresh rule let ONE fresh head immortalize
                // the node's whole DAG — active nodes never compacted. A
                // head counts as stable once it has been visible HERE for
                // namingHeadStabilityMs; arrival is backdate-proof, and a
                // late-arriving old head is treated as fresh (the
                // protective direction). A version-style younger-witness
                // rule was rejected: on an active node every survivor is
                // younger than grace, so it re-starves permanently.
                // Retired events still stay >= namingGraceMs by BOTH author
                // stamp and local arrival via the keep set below.
                if (
                    !state.heads.every(
                        (head) =>
                            (modifiedMs.get(head.id) ?? runStartedMs) <=
                            runStartedMs - config.namingHeadStabilityMs
                    )
                ) {
                    continue;
                }
                const keep = new Set<string>();
                for (const head of state.heads) {
                    keep.add(head.id);
                }
                for (const event of state.events) {
                    if (!ageOk(event, config.namingGraceMs)) {
                        keep.add(event.id);
                    }
                }
                const retire = planDag(
                    state.events as NamingEvent[],
                    (event) => event.parentNamingIds,
                    state.heads as NamingEvent[],
                    keep,
                    {
                        limit: config.namingCompactionBatchLimit,
                        depthOf: (event) => event.causalDepth,
                    }
                );
                for (const [id, event] of retire) {
                    namingRetire.set(id, event);
                }
            }

            // Purge candidates (the only place content heads die).
            const purgeReady = new Map<string, string>(); // nodeId -> winner event id
            for (const [nodeId, state] of namingStates) {
                if (
                    !inScope(nodeId) ||
                    nodeKindOf(nodeId) !== "file" ||
                    conflictedNodeIds.has(nodeId)
                ) {
                    continue;
                }
                if (!state.winner.deleted || state.heads.length !== 1) {
                    continue;
                }
                const wall = Math.max(config.retentionMs, config.graceMs);
                if (!state.heads.every((head) => ageOk(head, wall))) {
                    continue;
                }
                const docs = versionsByNode.get(nodeId) ?? [];
                const heads = this.contentHeads(docs);
                const observed = new Set(
                    (state.winner as NamingEvent).observedContentHeads
                );
                if (!heads.every((head) => observed.has(head.id))) {
                    continue;
                }
                purgeReady.set(nodeId, state.winner.id);
            }

            return {
                versionRetire,
                namingRetire,
                purgeReady,
                versionsByNode,
                namingStates,
                /** Local arrival time of a version or naming row. */
                arrivedMs: (id: string) => modifiedMs.get(id) ?? runStartedMs,
            };
        };

        const plan = await buildPlan();
        if (context) this.throwIfMaintenanceInactive(context);

        // ---------------- HEAL --------------------------------------------
        const damaged = new Set<string>();
        // Nodes naming a missing chunk that may still be replicating.
        const replicating = new Set<string>();
        if (!config.dryRun) {
            // Dedup shared chunks across all surviving versions: one probe
            // (and at most one heal attempt) per distinct chunk id. Missing
            // is damage only once a version naming it arrived chunkGraceMs
            // ago: before, it may still be replicating (design 2.3), and a
            // heal would re-send it to every replica.
            const owners = new Map<
                string,
                { nodeIds: Set<string>; aged: boolean }
            >();
            for (const [nodeId, docs] of plan.versionsByNode) {
                for (const doc of docs) {
                    if (plan.versionRetire.has(doc.id)) {
                        continue;
                    }
                    const aged =
                        plan.arrivedMs(doc.id) <=
                        runStartedMs - config.chunkGraceMs;
                    for (const chunkId of new Set(doc.chunkIds)) {
                        const owner = owners.get(chunkId) ?? {
                            nodeIds: new Set<string>(),
                            aged: false,
                        };
                        owner.nodeIds.add(nodeId);
                        owner.aged ||= aged;
                        owners.set(chunkId, owner);
                    }
                }
            }
            await mapWithConcurrency(
                [...owners.entries()],
                CHUNK_IO_CONCURRENCY,
                async ([chunkId, { nodeIds, aged }]) => {
                    if (context) this.throwIfMaintenanceInactive(context);
                    if (await this.hasDocument(chunkId)) {
                        return;
                    }
                    if (!aged) {
                        for (const nodeId of nodeIds) {
                            replicating.add(nodeId);
                        }
                        return;
                    }
                    if (context) this.throwIfMaintenanceInactive(context);
                    try {
                        const healed = await this.fetchChunk(chunkId, chunkId);
                        if (context) this.throwIfMaintenanceInactive(context);
                        // Sync may have delivered it while the fetch ran.
                        if (await this.hasDocument(chunkId)) {
                            return;
                        }
                        if (context) this.throwIfMaintenanceInactive(context);
                        await this.entries.put(healed, { unique: true });
                        report.healedChunks++;
                    } catch {
                        if (context) {
                            this.throwIfMaintenanceInactive(context);
                        }
                        for (const nodeId of nodeIds) {
                            damaged.add(nodeId);
                        }
                    }
                }
            );
            if (context) this.throwIfMaintenanceInactive(context);
            for (const nodeId of damaged) {
                report.warnings.push(
                    `node ${nodeId} has unrecoverable missing chunks; excluded from all deletion this run`
                );
                replicating.delete(nodeId);
            }
            if (replicating.size > 0) {
                report.warnings.push(
                    `${replicating.size} ${replicating.size === 1 ? "node references" : "nodes reference"} chunks that may still be replicating; excluded from all deletion this run`
                );
            }
        }
        report.damagedNodeIds = [...damaged];
        const excluded = (nodeId: string) =>
            damaged.has(nodeId) || replicating.has(nodeId);

        // ---------------- SETTLE + REVALIDATE -----------------------------
        if (!config.dryRun && config.settleMs > 0) {
            await settle(config.settleMs);
        }
        const settled = await buildPlan();
        if (context) this.throwIfMaintenanceInactive(context);
        const retireVersions = new Map(
            [...plan.versionRetire].filter(
                ([id, doc]) =>
                    settled.versionRetire.has(id) && !excluded(doc.nodeId)
            )
        );
        const retireNaming = new Map(
            [...plan.namingRetire].filter(
                ([id, event]) =>
                    settled.namingRetire.has(id) && !excluded(event.nodeId)
            )
        );
        const purgeReady = new Map(
            [...plan.purgeReady].filter(
                ([nodeId, winnerId]) =>
                    settled.purgeReady.get(nodeId) === winnerId &&
                    !excluded(nodeId)
            )
        );

        // ---------------- EXECUTE (metadata, parents before children) -----
        const executeDeletes = async (
            docs: (FileVersion | NamingEvent)[]
        ): Promise<number> => {
            let deleted = 0;
            const sorted = [...docs].sort(
                (a, b) =>
                    compareBigint(a.causalDepth, b.causalDepth) ||
                    compareIds(a.id, b.id)
            );
            // Depth order, except that a parent at its child's depth (an
            // unchanged save keeps its parent's depth) goes first.
            const byId = new Map(sorted.map((doc) => [doc.id, doc]));
            const ordered: typeof sorted = [];
            const placed = new Set<string>();
            const onStack = new Set<string>();
            for (const doc of sorted) {
                const stack = [doc];
                onStack.add(doc.id);
                while (stack.length > 0) {
                    const top = stack[stack.length - 1];
                    const parent = (
                        top instanceof FileVersion
                            ? top.parentVersionIds
                            : top.parentNamingIds
                    )
                        .map((id) => byId.get(id))
                        .find(
                            (candidate) =>
                                candidate &&
                                !placed.has(candidate.id) &&
                                !onStack.has(candidate.id)
                        );
                    if (parent) {
                        stack.push(parent);
                        onStack.add(parent.id);
                    } else {
                        stack.pop();
                        onStack.delete(top.id);
                        if (!placed.has(top.id)) {
                            placed.add(top.id);
                            ordered.push(top);
                        }
                    }
                }
            }
            for (const doc of ordered) {
                if (context) this.throwIfMaintenanceInactive(context);
                try {
                    const executeOne = async () => {
                        const row = (await this.entries.index.get(doc.id, {
                            local: true,
                            remote: false,
                            resolve: false,
                        })) as any;
                        if (!row) {
                            return false; // concurrent collector won
                        }
                        if (context) this.throwIfMaintenanceInactive(context);
                        const expectedHead = row.__context?.head;
                        this.gcSuppressed.add(doc.id);
                        // From CUT admission through a possible immutable
                        // value recovery, this document is one critical tail.
                        const result: any = await this.entries.del(doc.id);
                        const cutTarget = result?.entry?.meta?.next?.[0];
                        if (
                            expectedHead &&
                            cutTarget &&
                            cutTarget !== expectedHead
                        ) {
                            // The CUT landed on a concurrent re-put, not on
                            // the head planned against: restore the immutable
                            // value while still holding naming admission.
                            await this.entries.put(doc);
                            report.cutRecoveries++;
                            return false;
                        }
                        return true;
                    };
                    const didDelete =
                        doc instanceof NamingEvent
                            ? await this.withDeferredOrdinaryNamingAppend(
                                  "naming GC delete/recovery",
                                  executeOne
                              )
                            : await executeOne();
                    if (didDelete) deleted++;
                } catch (error) {
                    if (!(error instanceof NotFoundError)) {
                        throw error;
                    }
                }
            }
            return deleted;
        };

        if (!config.dryRun) {
            report.retiredVersions = await executeDeletes([
                ...retireVersions.values(),
            ]);
            report.compactedNamingEvents = await executeDeletes([
                ...retireNaming.values(),
            ]);
            if (context) this.throwIfMaintenanceInactive(context);
        } else {
            report.retiredVersions = retireVersions.size;
            report.compactedNamingEvents = retireNaming.size;
        }

        // ---------------- PURGE + CHUNK SWEEP (two-run barrier) -----------
        const spanReady = (firstSeenMs: number) =>
            config.chunkSweep === "immediate" ||
            (firstSeenMs <= runStartedMs - config.minOrphanSpanMs &&
                firstSeenMs <= ledger.lastRunMs);

        // Purge execution (recorded on a previous run, fully re-verified).
        const purgeExecuted: string[] = [];
        for (const [nodeId, record] of Object.entries(ledger.purgeCandidates)) {
            if (!spanReady(record.firstSeenMs)) {
                continue;
            }
            if (purgeReady.get(nodeId) !== record.winnerEventId) {
                delete ledger.purgeCandidates[nodeId];
                continue;
            }
            if (!config.dryRun) {
                const docs = settled.versionsByNode.get(nodeId) ?? [];
                await executeDeletes(docs);
                purgeExecuted.push(nodeId);
            }
            delete ledger.purgeCandidates[nodeId];
        }
        report.purgedNodes = purgeExecuted.length;
        for (const [nodeId, winnerId] of purgeReady) {
            if (
                !purgeExecuted.includes(nodeId) &&
                !ledger.purgeCandidates[nodeId]
            ) {
                ledger.purgeCandidates[nodeId] = {
                    firstSeenMs: runStartedMs,
                    winnerEventId: winnerId,
                };
                report.purgeCandidatesRecorded++;
            }
        }

        if (!config.dryRun && config.settleMs > 0) {
            // Let version CUTs propagate before chunk CUTs so remotes see
            // dereference-then-delete, not the reverse.
            await settle(config.settleMs);
        }
        if (context) this.throwIfMaintenanceInactive(context);

        // Chunk candidates: refcount 0 against the post-retirement index and
        // old enough by arrival time.
        const chunkRows = await this.arrivalRows("file-chunk");
        if (context) this.throwIfMaintenanceInactive(context);
        const orphaned = new Map<string, any>();
        const graceOldRows = chunkRows.filter(
            (row) =>
                this.contextModifiedMs(row.__context) <=
                runStartedMs - config.chunkGraceMs
        );
        await mapWithConcurrency(
            graceOldRows,
            CHUNK_IO_CONCURRENCY,
            async (row) => {
                if (context) this.throwIfMaintenanceInactive(context);
                const iterator = this.entries.index.iterate(
                    {
                        query: [
                            new StringMatch({
                                key: "kind",
                                value: "file-version",
                            }),
                            new StringMatch({
                                key: "chunkRefs",
                                value: row.id,
                            }),
                        ],
                    },
                    { local: true, remote: false, resolve: false }
                );
                let referenced: boolean;
                try {
                    referenced = (await iterator.next(1)).length > 0;
                } finally {
                    await (iterator as any).close?.();
                }
                if (context) this.throwIfMaintenanceInactive(context);
                if (!referenced) {
                    orphaned.set(row.id, row);
                }
            }
        );
        if (context) this.throwIfMaintenanceInactive(context);
        for (const [chunkId, record] of Object.entries(
            ledger.chunkCandidates
        )) {
            const row = orphaned.get(chunkId);
            if (!row) {
                delete ledger.chunkCandidates[chunkId];
                continue;
            }
            if (!spanReady(record.firstSeenMs)) {
                continue;
            }
            if (!config.dryRun) {
                await this.deleteChunkVerified(
                    chunkId,
                    row.__context?.head,
                    Number(row.__context?.size ?? 0),
                    report,
                    context
                );
            }
            delete ledger.chunkCandidates[chunkId];
            orphaned.delete(chunkId);
        }
        if (config.chunkSweep === "immediate") {
            for (const [chunkId, row] of orphaned) {
                if (config.dryRun) {
                    report.chunkCandidatesRecorded++;
                    continue;
                }
                await this.deleteChunkVerified(
                    chunkId,
                    row.__context?.head,
                    Number(row.__context?.size ?? 0),
                    report,
                    context
                );
            }
        } else {
            for (const chunkId of orphaned.keys()) {
                if (!ledger.chunkCandidates[chunkId]) {
                    ledger.chunkCandidates[chunkId] = {
                        firstSeenMs: runStartedMs,
                    };
                    report.chunkCandidatesRecorded++;
                }
            }
        }

        // Changeset-manifest sweep: retire membership records whose LOCAL
        // arrival age exceeds the retention window. Arrival age cannot be
        // forged remotely (a future-dated createdAtWallMs stamp neither
        // dodges this sweep nor survives the 1h ingest skew bound), and it
        // protects late-replicating old manifests, which arrive young.
        // Guard D never matches manifests, so the deletes are final; live
        // trackers observe the removal and resolve their waiters honestly.
        {
            const manifestAgeMs = Math.max(config.retentionMs, config.graceMs);
            const manifestRows = await this.arrivalRows("changeset-manifest");
            if (context) this.throwIfMaintenanceInactive(context);
            for (const row of manifestRows) {
                const arrivalMs = this.contextModifiedMs(row.__context);
                if (arrivalMs > runStartedMs - manifestAgeMs) {
                    continue;
                }
                if (!config.dryRun) {
                    if (context) this.throwIfMaintenanceInactive(context);
                    // Re-resolve both the immutable recovery value and the
                    // current local head. A same-id re-put after the planning
                    // scan refreshes retention and must not be swept as old.
                    const manifest = await this.getDocument<ChangesetManifest>(
                        row.id
                    );
                    if (context) this.throwIfMaintenanceInactive(context);
                    const currentRow = (await this.entries.index.get(row.id, {
                        local: true,
                        remote: false,
                        resolve: false,
                    })) as any;
                    const plannedHead = row.__context?.head;
                    const expectedHead = currentRow?.__context?.head;
                    if (
                        !(manifest instanceof ChangesetManifest) ||
                        typeof plannedHead !== "string" ||
                        typeof expectedHead !== "string" ||
                        expectedHead !== plannedHead ||
                        this.contextModifiedMs(currentRow.__context) >
                            runStartedMs - manifestAgeMs
                    ) {
                        continue;
                    }
                    if (context) this.throwIfMaintenanceInactive(context);
                    try {
                        // CUT admission through possible immutable recovery
                        // is one critical tail: close joins it but does not
                        // strand a concurrently refreshed manifest deleted.
                        const result: any = await this.entries.del(row.id);
                        const cutTarget = result?.entry?.meta?.next?.[0];
                        if (cutTarget && cutTarget !== expectedHead) {
                            await this.entries.put(manifest);
                            report.cutRecoveries++;
                            continue;
                        }
                    } catch (error) {
                        if (error instanceof NotFoundError) {
                            continue;
                        }
                        throw error;
                    }
                }
                report.manifestsRetired++;
            }
        }

        ledger.lastRunMs = runStartedMs;
        if (!config.dryRun) {
            if (context) this.throwIfMaintenanceInactive(context);
            await this.saveGcLedger(ledger);
            if (context) this.throwIfMaintenanceInactive(context);
            // Reclaim own superseded snapshot segments on the same cadence
            // (manual CLI runs and scheduled runs alike). Best-effort: a
            // reap failure must never fail the GC run.
            try {
                const reaped = await this.reapSnapshotSegments(
                    config.nowMs,
                    context
                );
                report.segmentBlocksDeleted = reaped.deleted;
                report.reclaimedSegmentBytes = reaped.bytes;
            } catch {
                // reported via its own failure-cycle warning
            }
        }
        if (context) this.throwIfMaintenanceInactive(context);
        if (report.chunkCandidatesRecorded > 0) {
            report.warnings.push(
                `${report.chunkCandidatesRecorded} chunk candidate(s) recorded; run collectGarbage again after ${Math.round(config.minOrphanSpanMs / 60000)} minutes to reclaim their bytes`
            );
        }
        return report;
    }
}

export class SharedFsHandle {
    private handleWatchers = new Set<FsWatcher>();

    constructor(readonly program: SharedFileSystem) {}

    /**
     * Subscribe to filesystem-shaped change events for a path or subtree.
     * The watcher belongs to this handle: close() tears it down; the shared
     * program (and other handles' watchers) stay untouched.
     */
    watch(path = "/", options?: FsWatchOptions): FsWatcher {
        const watcher = this.program.watch(path, options);
        this.handleWatchers.add(watcher);
        watcher.on("close", () => this.handleWatchers.delete(watcher));
        return watcher;
    }

    /** Close this handle's watchers. Idempotent; the program stays open. */
    close(): void {
        for (const watcher of [...this.handleWatchers]) {
            watcher.close();
        }
        this.handleWatchers.clear();
    }

    get address() {
        return this.program.address?.toString();
    }

    get accessControlled() {
        return this.program.accessControlled;
    }

    get rootKey() {
        return this.program.rootKey;
    }

    get localPublicKey() {
        return this.program.localPublicKey;
    }

    /**
     * @internal Private mount-profile opt-in: true only while `writeFile`
     * hands its options, including the live `mountProfile` hook, unchanged
     * to SharedFileSystem.writeFile. A subclass that overrides `writeFile`
     * is excluded unless it overrides this too.
     */
    [SHARED_FS_WRITE_FILE_PROFILE_TARGET](): boolean {
        return (
            this.writeFile === SharedFsHandle.prototype.writeFile &&
            this.programAcceptsWriteFileProfile()
        );
    }

    /** @internal The delegated program runs the profiled library write. */
    protected programAcceptsWriteFileProfile(): boolean {
        return this.program.writeFile === SharedFileSystem.prototype.writeFile;
    }

    mutateNamespaceForMount(mutation: SharedFsMountNamespaceMutation) {
        return this.program.mutateNamespaceForMount(mutation);
    }

    /** Namespace-change feed (see SharedFileSystem.onNamespaceChange). */
    onNamespaceChange(
        listener: (change: SharedFsNamespaceChange) => void
    ): () => void {
        return this.program.onNamespaceChange(listener);
    }

    stat(path: string) {
        return this.program.stat(path);
    }

    readFile(path: string) {
        return this.program.readFile(path);
    }

    readFileWithVersion(path: string, options?: { mode?: SharedFsReadMode }) {
        return this.program.readFileWithVersion(path, options);
    }

    writeFile(
        path: string,
        source: Uint8Array | string | AsyncIterable<Uint8Array>,
        options?: WriteFileOptions
    ) {
        return this.program.writeFile(path, source, options);
    }

    /** See SharedFileSystem.writeNodeForMount. */
    writeNodeForMount(
        nodeId: string,
        path: string,
        source: Uint8Array,
        options?: WriteFileOptions,
        guard?: (path: string) => void
    ) {
        return this.program.writeNodeForMount(
            nodeId,
            path,
            source,
            options,
            guard
        );
    }

    readVersion(path: string, versionId: string) {
        return this.program.readVersion(path, versionId);
    }

    readVersionForMount(path: string, versionId: string) {
        return this.program.readVersionForMount(path, versionId);
    }

    /** See SharedFileSystem.readNodeVersionForMount. */
    readNodeVersionForMount(nodeId: string, versionId: string) {
        return this.program.readNodeVersionForMount(nodeId, versionId);
    }

    /** See SharedFileSystem.nodeForMount. */
    nodeForMount(nodeId: string) {
        return this.program.nodeForMount(nodeId);
    }

    /** See SharedFileSystem.listNodeForMount. */
    listNodeForMount(nodeId: string, path: string) {
        return this.program.listNodeForMount(nodeId, path);
    }

    /** See SharedFileSystem.childForMount. */
    childForMount(parentNodeId: string, name: string, path: string) {
        return this.program.childForMount(parentNodeId, name, path);
    }

    mkdir(path: string) {
        return this.program.mkdir(path);
    }

    rm(path: string) {
        return this.program.rm(path);
    }

    rename(from: string, to: string) {
        return this.program.rename(from, to);
    }

    list(path?: string) {
        return this.program.list(path);
    }

    versions(path: string) {
        return this.program.versions(path);
    }

    conflicts(path?: string, options?: { allowPartial?: boolean }) {
        return this.program.conflicts(path, options);
    }

    resolveConflict(path: string, versionId: string) {
        return this.program.resolveConflict(path, versionId);
    }

    setMetadata(
        path: string,
        patch: { mode?: 0o100644 | 0o100755; mtime?: number },
        options?: { expectedNodeId?: string }
    ) {
        return this.program.setMetadata(path, patch, options);
    }

    namingConflicts(path?: string, options?: { allowPartial?: boolean }) {
        return this.program.namingConflicts(path, options);
    }

    resolveNamingConflict(
        nodeId: string,
        action: ResolveNamingAction,
        options?: ResolveNamingConflictOptions
    ) {
        return this.program.resolveNamingConflict(nodeId, action, options);
    }

    collectGarbage(options?: GcOptions) {
        return this.program.collectGarbage(options);
    }

    gcStatus() {
        return this.program.gcStatus();
    }

    writeBatch(entries: WriteBatchEntry[], options?: WriteBatchOptions) {
        return this.program.writeBatch(entries, options);
    }

    versionsByChangeset(
        changesetId: string,
        options?: { allowPartial?: boolean }
    ) {
        return this.program.versionsByChangeset(changesetId, options);
    }

    awaitChangeset(changesetId: string, options?: AwaitChangesetOptions) {
        return this.program.awaitChangeset(changesetId, options);
    }

    changesetStatus(changesetId: string, options?: { allowPartial?: boolean }) {
        return this.program.changesetStatus(changesetId, options);
    }

    watchChangesets(options?: { changesetId?: string; signal?: AbortSignal }) {
        return this.program.watchChangesets(options);
    }

    /** Materialize and publish a cold-start snapshot from this replica. */
    snapshotWrite() {
        return this.program.snapshotWrite();
    }

    /** Fence the current recoverable filesystem closure before disposal. */
    prepareForDisposal(options: PrepareForDisposalOptions) {
        return this.program.prepareForDisposal(options);
    }

    /** Await remote receipts for this replica's own writes; see the program. */
    persistLocalWrites(options?: Partial<PrepareForDisposalOptions>) {
        return this.program.persistLocalWrites(options);
    }

    pendingLocalWrites() {
        return this.program.pendingLocalWrites();
    }

    bootstrapStatus() {
        return this.program.bootstrapStatus();
    }

    /** Resolves when mutations are safe to retry on this open handle. */
    awaitWriteReady(options?: AwaitWriteReadyOptions) {
        return this.program.awaitWriteReady(options);
    }

    /** Operator escape: assume this full replica's view complete. */
    assumeComplete() {
        return this.program.assumeComplete();
    }

    /** Resolves when the bootstrap overlay retires (either path). */
    awaitBootstrapConverged() {
        return this.program.awaitBootstrapConverged();
    }

    authorizeWriter(publicKey: PublicSignKey) {
        return this.program.authorizeWriter(publicKey);
    }

    /** Revoke this identity's trust edge to a writer (see program docs). */
    revokeWriter(publicKey: PublicSignKey) {
        return this.program.revokeWriter(publicKey);
    }

    isTrustedWriter(publicKey: PublicSignKey) {
        return this.program.isTrustedWriter(publicKey);
    }

    trustedWriters() {
        return this.program.trustedWriters();
    }
}

export const openSharedFs = async (options: OpenSharedFsOptions) => {
    if (options.ignore?.onIgnoredWrite === "divert") {
        // Refused BEFORE anything opens. Mounts keep ignored paths local
        // through createSharedFsMountBackend's localOverlay instead.
        throw new SharedFsError(
            "EINVAL",
            'ignore.onIgnoredWrite "divert" is not available; use "reject" (a mount keeps ignored paths local with its localOverlay option)'
        );
    }
    if (options.ignore?.patterns) {
        // Validate BEFORE anything opens: the program may be shared via
        // existing:"reuse", so a post-open failure must never tear it
        // down under another live handle.
        try {
            compileIgnoreRules(options.ignore.patterns, {
                casefold: options.ignore.casefold,
            });
        } catch (error: any) {
            throw new SharedFsError(
                "EINVAL",
                `invalid ignore policy: ${error?.message ?? error}`
            );
        }
    }
    // Reject before loading/saving a program or entering ProgramHandler.
    // beforeOpen repeats this for callers that use Peerbit/Program directly.
    validateBlockStoreAccess(options, localBlockStoreSafety(options.peerbit));
    validateWriteReadiness(options);
    const args: SharedFsOpenArgs = {
        machineLabel: options.machineLabel,
        replicate: options.replicate,
        remoteChunkFetch: options.remoteChunkFetch,
        clock: options.clock,
        dedupSkipHorizonMs: options.dedupSkipHorizonMs,
        // Creating a brand-new filesystem keeps today's open path exactly
        // — there is nothing to bootstrap from and the creator must
        // announce immediately.
        bootstrap: options.address
            ? options.bootstrap
            : (options.bootstrap ?? false),
        allowPartialWrites: options.allowPartialWrites,
        writeReadiness: options.writeReadiness,
        blockStoreAccess: options.blockStoreAccess,
        snapshot: options.snapshot,
        gc: options.gc,
    };
    // Internal provenance: SharedFileSystem.open cannot otherwise
    // distinguish deserializing an existing address from creating a new
    // program (borsh bypasses constructor/field initializers).
    (args as SharedFsInternalOpenArgs).addressOpen =
        options.address !== undefined;
    (args as SharedFsInternalOpenArgs).bootstrapTelemetry =
        options.telemetry?.bootstrap;
    (args as SharedFsInternalOpenArgs).openProfileTelemetry =
        options.telemetry?.openProfile;
    // Test-only jitter rng rides along undocumented.
    (args as any).gcRng = (options as any).gcRng;
    // The CLI's one-shot commands (O15); undocumented, no public option.
    (args as SharedFsInternalOpenArgs).freshnessStart = (
        options as { freshnessStart?: FreshnessStart }
    ).freshnessStart;
    const program = options.address
        ? await SharedFileSystem.open(
              options.address as string,
              options.peerbit as any,
              {
                  args,
              }
          )
        : await options.peerbit.open(
              new SharedFileSystem({
                  id: options.id,
                  rootKey: options.rootKey,
                  sealedIgnoredNames: options.sealedIgnoredNames,
              }),
              {
                  existing: "reuse",
                  args,
              }
          );
    if (
        options.address &&
        options.sealedIgnoredNames &&
        JSON.stringify([...new Set(options.sealedIgnoredNames)].sort()) !==
            JSON.stringify(program.sealedIgnoredNames)
    ) {
        // The sealed list is address-immutable; a caller-supplied list on
        // an address open cannot apply and deserves a signal.
        console.warn(
            `shared-fs: sealedIgnoredNames option ignored — this filesystem is sealed with [${program.sealedIgnoredNames.join(", ")}]`
        );
    }
    if (options.ignore) {
        // Dynamic import: the wrapper extends SharedFsHandle, which this
        // module must finish defining first.
        const { IgnoreAwareFs } = await import("./ignore/ignore-fs.js");
        let engine: IgnorePolicyEngine | undefined;
        try {
            engine = new IgnorePolicyEngine(program, options.ignore);
            await engine.start();
            return new IgnoreAwareFs(program, engine, options.ignore);
        } catch (error: any) {
            // The program may be shared (existing:"reuse"): detach the
            // failed engine, never close under another live handle.
            engine?.stop();
            if (error instanceof SharedFsError) {
                throw error;
            }
            throw new SharedFsError(
                "EINVAL",
                `invalid ignore policy: ${error?.message ?? error}`
            );
        }
    }
    return new SharedFsHandle(program);
};
