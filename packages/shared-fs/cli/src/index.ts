import type {
    BootstrapStatus,
    MergeDirectoryResolutionResult,
    PrepareForDisposalResult,
    ReadinessStatus,
    ResolveNamingAction,
    SharedFsConflict,
    SharedFsHandle,
    SharedFsMountBackend,
    SharedFsMountProfileWriter,
    SharedFsNamingConflict,
    SharedFsVersionInfo,
    Peerbit,
    createSharedFsIpcServer,
    runSharedFsBenchmark,
} from "@peerbit/shared-fs";
import { multiaddr } from "@multiformats/multiaddr";
import chalk, { Chalk, type ChalkInstance } from "chalk";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yargs from "yargs";
import { hideBin, Parser } from "yargs/helpers";
import {
    mountExternalNativeAdapter,
    reportAdapterExit,
} from "./external-native-adapter.js";
import {
    callMountControl,
    MountControlRefusal,
    MountRunningError,
    processAlive,
    readMountControl,
    startMountControl,
    type MountControl,
    type MountControlHandler,
    type MountControlOutput,
    type MountControlPrint,
} from "./mount-control.js";
import {
    localOverlayLines,
    openMountLocalOverlayForCli,
    type MountLocalOverlay,
} from "./local-overlay.js";
import {
    describeNativeAdapterInstall,
    installNativeAdapter,
    nativeAdapterReleaseTag,
    NativeAdapterVersionError,
    readCliPackageVersion,
    resolveMountNativeAdapter,
} from "./native-adapter.js";

type SharedFsRuntime = typeof import("@peerbit/shared-fs");

let sharedFsRuntimePromise: Promise<SharedFsRuntime> | undefined;

/** Keep parser-only CLI paths independent from Peerbit's heavyweight runtime. */
const loadSharedFsRuntime = () =>
    (sharedFsRuntimePromise ??= import("@peerbit/shared-fs"));

/** classic-level's error for a database another process holds open. */
const isLockedDirectory = (error: unknown): boolean =>
    (error as { code?: unknown })?.code === "LEVEL_LOCKED" ||
    (error instanceof Error && isLockedDirectory(error.cause));

/**
 * Opens Peerbit on the state directory. One that a mount holds says so,
 * naming the mount's pid, instead of failing on the database lock;
 * `unreachable` is why the command could not run through that mount.
 */
const createPeerbitForCli = async (
    directory: string | undefined,
    command: string,
    unreachable?: string
) => {
    const { Peerbit } = await loadSharedFsRuntime();
    try {
        return await Peerbit.create({ directory });
    } catch (error) {
        const mount =
            directory === undefined || !isLockedDirectory(error)
                ? undefined
                : readMountControl(directory);
        if (!mount || !processAlive(mount.pid)) throw error;
        throw new MountRunningError(
            mount.pid,
            unreachable === undefined
                ? `peerbit-fs ${command} does not run through it: stop the mount first`
                : `peerbit-fs ${command} could not reach it (${unreachable}): stop the mount to run the command here`
        );
    }
};

/**
 * Where a command prints: this process's console, or the client of a
 * mount's control endpoint, which prints it the same way.
 */
type CliOutput = {
    chalk: ChalkInstance;
    log(text: string): void;
    warn(text: string): void;
    error(text: string): void;
    /** Raw stderr, for the write-readiness progress line. */
    stderr: ProgressStream;
    /** Sets the command's exit status. */
    exit(code: number): void;
    /** Through a mount: aborts once its client went away or it stops. */
    signal?: AbortSignal;
    /**
     * Through a mount: called just before the command changes the
     * filesystem. It throws once `signal` aborted; from then on, the
     * mount's stop waits for the command.
     */
    beginChange?(): void;
};

const consoleOutput: CliOutput = {
    chalk,
    log: (text) => console.log(text),
    warn: (text) => console.warn(text),
    error: (text) => console.error(text),
    stderr: process.stderr,
    exit: (code) => {
        process.exitCode = code;
    },
};

const normalizeCliFsPath = async (value: string) => {
    const { normalizeFsPath } = await loadSharedFsRuntime();
    return normalizeFsPath(value);
};

const DEFAULT_DIRECTORY_NAME = "peerbit-shared-fs";
// Every syncing machine keeps a full replica: a mount must be able to serve
// the entire namespace from its local index, and a writer must never see its
// own files pruned because it stopped being a leader for them. (The previous
// cpu limit was a no-op and left the adaptive replicator free to shard the
// filesystem across peers, which fragments the mounted view.)
const CLI_REPLICATION_ARGS = {
    replicate: {
        factor: 1,
    },
} as const;

type CliProgramArgs =
    | typeof CLI_REPLICATION_ARGS
    | {
          replicate: false;
      };

let peerbitRejectionGuardInstalled = false;

const isPeerbitSelfReceiverError = (error: unknown) => {
    return (
        error instanceof Error &&
        error.message.includes(
            "Unexpected to create a message with self as the only receiver"
        ) &&
        error.stack?.includes("@peerbit/stream")
    );
};

const isPeerbitFanoutJoinTimeout = (error: unknown) => {
    return (
        error instanceof Error &&
        error.message.includes("fanout join timed out") &&
        error.stack?.includes("@peerbit/pubsub")
    );
};

const installPeerbitRejectionGuard = () => {
    if (peerbitRejectionGuardInstalled) {
        return;
    }
    peerbitRejectionGuardInstalled = true;
    process.on("unhandledRejection", (reason) => {
        if (isPeerbitSelfReceiverError(reason)) {
            console.warn(
                chalk.yellow(
                    "Peerbit emitted a known self-addressed RPC during local shared-fs operation; continuing."
                )
            );
            return;
        }
        if (isPeerbitFanoutJoinTimeout(reason)) {
            console.warn(
                chalk.yellow(
                    "Peerbit fanout bootstrap timed out during shared-fs operation; continuing while replication retries."
                )
            );
            return;
        }
        throw reason instanceof Error ? reason : new Error(String(reason));
    });
};

const resolveDirectory = (directoryArg?: string) => {
    if (directoryArg === undefined) {
        const directory = path.join(os.homedir(), DEFAULT_DIRECTORY_NAME);
        fs.mkdirSync(directory, { recursive: true });
        return directory;
    }
    if (directoryArg === "" || directoryArg === "null") {
        return undefined;
    }
    fs.mkdirSync(directoryArg, { recursive: true });
    return directoryArg;
};

export const normalizeNativeMountpoint = (
    mountpoint: string,
    platform: NodeJS.Platform = process.platform
) => {
    if (platform === "win32") {
        const driveRoot = /^([a-zA-Z]):[\\/]?$/.exec(mountpoint);
        if (driveRoot) {
            return `${driveRoot[1].toUpperCase()}:`;
        }
        return path.win32.resolve(mountpoint);
    }
    return path.resolve(mountpoint);
};

/** The parsed --peer and --bootstrap options. */
export type CliNetworkArgs = {
    peer?: string | string[];
    bootstrap?: string | string[];
};

const errorText = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

// Plain strings, so no foreign Multiaddr instances cross module graphs. A
// flag without a value parses as [] or "", which multiaddr() reads as "/".
const coerceAddresses = (flag: string, addrs: string | string[]) => {
    const addresses = [addrs].flat();
    if (addresses.length === 0 || addresses.some((a) => !a.trim())) {
        throw new Error(`${flag} requires a multiaddr`);
    }
    for (const address of addresses) {
        try {
            multiaddr(address);
        } catch (error) {
            throw new Error(
                `${flag} ${address} is not a multiaddr: ${errorText(error)}`
            );
        }
    }
    return addresses;
};

// bootstrap undefined: the public list.
const networkTargets = (network: CliNetworkArgs) => ({
    peers: network.peer ? coerceAddresses("--peer", network.peer) : [],
    bootstrap: network.bootstrap
        ? coerceAddresses("--bootstrap", network.bootstrap)
        : undefined,
});

/**
 * One-shot commands need the network now: an unreachable --peer, or a
 * --bootstrap list none of whose nodes answers, fails the command.
 * `publicNetwork: false` (--no-replicate reads) skips only the public list.
 */
export const connectToNetwork = async (
    peerbit: Pick<Peerbit, "bootstrap" | "dial">,
    network: CliNetworkArgs,
    options?: { publicNetwork?: boolean }
) => {
    const { peers, bootstrap } = networkTargets(network);
    if (bootstrap) {
        try {
            await peerbit.bootstrap(bootstrap);
        } catch (error) {
            throw new Error(
                `Could not reach any --bootstrap address (${bootstrap.join(", ")}): ${errorText(error)}`,
                { cause: error }
            );
        }
    } else if (peers.length === 0 && options?.publicNetwork !== false) {
        await peerbit.bootstrap();
    }
    for (const address of peers) {
        try {
            await peerbit.dial(address);
        } catch (error) {
            throw new Error(
                `Could not dial --peer ${address}: ${errorText(error)}`,
                { cause: error }
            );
        }
    }
};

/**
 * A mount serves its local replica, so nothing unreachable stops it: it
 * warns, naming each address, and returns what it could not reach.
 */
export const connectMountToNetwork = async (
    peerbit: Pick<Peerbit, "bootstrap" | "dial" | "enableBootstrapRecovery"> & {
        services: {
            fanout: Pick<Peerbit["services"]["fanout"], "addBootstraps">;
        };
    },
    network: CliNetworkArgs = {},
    warn: (message: string) => void = (message) =>
        console.warn(chalk.yellow(message))
) => {
    // Every address stays registered with Peerbit's pubsub FanoutTree,
    // whatever its first dial did (Peerbit.dial registers only a peer that
    // answered). The tree redials a down one about once a second while no
    // other registered address is connected. While one is, only the mount's
    // own traffic (a write's provider announce, a peer lookup) and the
    // shared logs' 60 s provider announce dial it, so an idle mount can take
    // a minute. Recovery re-runs Peerbit.bootstrap(), which resets that list
    // and pins pubsub's topic-root candidates to the nodes it reached. A
    // mount that switched so after it was connected stalled other mounts'
    // joins for a minute, so a --peer mount never recovers: its candidates
    // stay what its start made them (automatic without --bootstrap, as
    // before).
    const { peers, bootstrap } = networkTargets(network);
    const unreachable: string[] = [];
    const unreached = (target: string, error: unknown) => {
        const text = `${target} (${errorText(error)})`;
        unreachable.push(text);
        warn(
            `Could not reach ${text}; Peerbit keeps redialling while the mount runs.`
        );
    };
    if (bootstrap || peers.length === 0) {
        await (
            bootstrap ? peerbit.bootstrap(bootstrap) : peerbit.bootstrap()
        ).catch((error) =>
            unreached(
                bootstrap
                    ? bootstrap.map((a) => `--bootstrap ${a}`).join(", ")
                    : "the Peerbit bootstrap network",
                error
            )
        );
    }
    if (peers.length === 0) {
        if (bootstrap) {
            peerbit.enableBootstrapRecovery({ addresses: bootstrap });
        } else {
            peerbit.enableBootstrapRecovery();
        }
        return unreachable;
    }
    // After bootstrap(), which replaces the list.
    peerbit.services.fanout.addBootstraps(peers);
    for (const address of peers) {
        await peerbit
            .dial(address)
            .catch((error) => unreached(`--peer ${address}`, error));
    }
    return unreachable;
};

/** A mount's failed open, naming what it could not reach at start. */
export const mountOpenError = (
    address: string,
    unreachable: string[],
    error: unknown
) =>
    unreachable.length === 0
        ? error
        : new Error(
              `Could not open ${address}: ${
                  errorText(error).includes("Failed to load program")
                      ? "this state directory does not hold it, and no peer that holds it answered"
                      : errorText(error)
              }. At mount start, could not reach ${unreachable.join(", ")}.`,
              { cause: error }
          );

const stopPeerbitForCli = async (
    peerbit: Peerbit,
    options?: { timeoutMs?: number }
) => {
    const timeoutMs = options?.timeoutMs ?? 10_000;
    const timer = setTimeout(() => {
        console.warn(
            chalk.yellow(
                `Peer shutdown exceeded ${Math.round(timeoutMs / 1000)} seconds, forcing CLI exit.`
            )
        );
        process.exit(process.exitCode ?? 0);
    }, timeoutMs);
    timer.unref?.();

    try {
        await peerbit.stop();
    } catch (error) {
        if (!isPeerbitIndexCloseError(error)) {
            throw error;
        }
        console.warn(
            chalk.yellow(
                "Peer shutdown hit a known document-index close race; continuing after successful CLI work."
            )
        );
    } finally {
        clearTimeout(timer);
    }
};

const isPeerbitIndexCloseError = (error: unknown) => {
    if (!(error instanceof TypeError)) {
        return false;
    }
    return (
        error.message.includes("clearAll") &&
        error.stack?.includes("DocumentIndex.close")
    );
};

export const MOUNT_PROFILE_NODE_FILE = "node-daemon.ndjson";
export const MOUNT_PROFILE_NATIVE_ADAPTER_FILE = "native-adapter.ndjson";

/** Validate `--mount-profile` before any Peerbit or mount work starts. */
export const resolveMountProfileDirectory = (value: unknown) => {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || value.trim() === "") {
        throw new Error(
            "--mount-profile requires an output directory, for example --mount-profile ./mount-profile"
        );
    }
    return path.resolve(value);
};

/**
 * Create the daemon profile file exclusively and reserve the adapter's path.
 * Existing profiles are never truncated, appended to, or mixed with a new run.
 */
export const openMountProfileFiles = async (
    directory: string,
    openFile: (path: string) => Promise<SharedFsMountProfileWriter>
) => {
    await fs.promises.mkdir(directory, { recursive: true });
    const nativeAdapterFile = path.join(
        directory,
        MOUNT_PROFILE_NATIVE_ADAPTER_FILE
    );
    const nodeFile = path.join(directory, MOUNT_PROFILE_NODE_FILE);
    for (const existing of [nodeFile, nativeAdapterFile]) {
        if (fs.existsSync(existing)) {
            throw new Error(
                `--mount-profile output already exists: ${existing}; choose a new or empty directory`
            );
        }
    }
    return { writer: await openFile(nodeFile), nativeAdapterFile };
};

const closeMountProfile = async (
    writer: SharedFsMountProfileWriter | undefined
) => {
    if (!writer) return;
    // close() is bounded (default 5 s) and resolves with final counters even
    // when the profile output is wedged.
    const stats = await writer.close();
    if (
        stats.dropped > 0 ||
        stats.lost > 0 ||
        stats.writeErrors > 0 ||
        stats.closeTimedOut
    ) {
        console.error(
            `Mount profile was incomplete: dropped=${stats.dropped} lost=${stats.lost} writeErrors=${stats.writeErrors}${stats.closeTimedOut ? " (close timed out)" : ""}`
        );
    }
};

/**
 * Tear down a mount in dependency order. The profile is closed once the mount
 * and IPC server have stopped producing events, before Peerbit stops, so a
 * slow or failing Peerbit shutdown cannot lose the profile summary. Every
 * step runs, also after one failed (a failed unmount still saves and fences
 * what was written); the first failure is rethrown at the end, unless
 * `ignoreErrors` (error path).
 */
export const stopMountSession = async (
    session: {
        /**
         * The control endpoint: it refuses commands from the start, and the
         * stop waits for those that began a change, so that it is done
         * before the mount detaches and Peerbit stops, and persist-on-exit
         * waits for the filesystem entries they wrote. It is removed just
         * before Peerbit stops, while this process still holds the state
         * directory (a mount started after that writes its own).
         */
        control?: Pick<MountControl, "stopServing" | "close">;
        mounted?: { unmount(): Promise<void> };
        ipc?: { close(): Promise<void> };
        /** Drained (open files commit), then detached from the namespace feed. */
        backend?: Pick<SharedFsMountBackend, "dispose" | "drain">;
        /** After the backend: a temporary overlay is deleted. */
        localOverlay?: Pick<MountLocalOverlay, "remove">;
        profileWriter?: SharedFsMountProfileWriter;
        /** persist-on-exit: after the drain, before Peerbit stops. */
        persist?(): Promise<void>;
        stopPeerbit(): Promise<void>;
    },
    options: { ignoreErrors?: boolean } = {}
) => {
    const failures: unknown[] = [];
    const step = async <T>(run: () => T) => {
        try {
            return await run();
        } catch (error) {
            failures.push(error);
            // Exit 1 also when an aborted persist exits before the end.
            if (!options.ignoreErrors) process.exitCode = 1;
        }
    };
    await step(() => session.control?.stopServing());
    await step(() => session.mounted?.unmount());
    await step(() => session.ipc?.close());
    const drained = await step(() => session.backend?.drain?.());
    for (const { path, error } of drained?.failed ?? []) {
        console.error(
            `persist-on-exit: unsaved ${JSON.stringify({ path, error: String(error) })}`
        );
        process.exitCode = 1;
    }
    await step(() => session.backend?.dispose?.());
    await step(() => session.localOverlay?.remove());
    await step(() => closeMountProfile(session.profileWriter));
    await step(() => session.persist?.());
    await step(() => session.control?.close());
    await step(() => session.stopPeerbit());
    if (failures.length && !options.ignoreErrors) throw failures[0];
};

/** A shutdown under way; persistOnExit sets `waiting` while it waits. */
export type MountShutdown = {
    signal: AbortSignal;
    /** persist-on-exit waits for receipts: a request aborts the wait. */
    waiting: boolean;
    /** Exit now with the exit code set, else 130. */
    exit(): void;
};

const ignore = () => {};

/** The signals that are shutdown requests for a mount. */
const SHUTDOWN_SIGNALS = ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"] as const;

/**
 * While a mount starts, before waitForTermination can run its stop, a
 * shutdown signal exits at once with 130, as a second request does. The
 * exit runs the control endpoint's exit handler, which removes the socket
 * and the record that the signal's default action, killing the process,
 * would leave. The function returned hands the signals over: it runs
 * `next`, which adds the stop's listeners, and then removes these. A signal
 * thus always finds a listener: without one, Node restores the default
 * action.
 */
export const guardMountStart = (
    host: Pick<NodeJS.Process, "on" | "off" | "exit"> = process
) => {
    const request = () => host.exit(process.exitCode || 130);
    for (const name of SHUTDOWN_SIGNALS) host.on(name, request);
    return <T = undefined>(next: () => T = () => undefined as T): T => {
        try {
            return next();
        } finally {
            for (const name of SHUTDOWN_SIGNALS) host.off(name, request);
        }
    };
};

/**
 * A request this soon after the last one acted on is a copy: npm, pnpm and
 * npx pass on the Ctrl-C their child already got, within a millisecond.
 */
const COPY_MS = 100;

// Shutdown requests: SIGINT, SIGTERM, SIGBREAK, SIGHUP and a `shutdown` line
// on a stdin that is not a terminal. The first runs `stop`. A copy is
// ignored, with a hint; any other request aborts the persist-on-exit wait
// while it runs, and otherwise exits at once, also once `stop` has settled
// (the signal listeners stay until the process exits). `ended` settles when
// the mount ends on its own (its adapter exited): that runs `stop` as a first
// request does, unless one came first.
export const waitForTermination = (
    stop: (shutdown: MountShutdown) => Promise<void>,
    host: Pick<NodeJS.Process, "on" | "exit" | "uptime"> = process,
    input: NodeJS.ReadableStream & { isTTY?: boolean } = process.stdin,
    ended?: Promise<unknown>
) =>
    new Promise<void>((resolve, reject) => {
        const abort = new AbortController();
        const shutdown: MountShutdown = {
            signal: abort.signal,
            waiting: false,
            exit: () => host.exit(process.exitCode || 130),
        };
        const keepAlive = setInterval(() => {}, 1 << 30);
        let last = -Infinity;
        const request = () => {
            const at = host.uptime() * 1000;
            if (at - last < COPY_MS)
                return console.error(
                    "shutdown: already stopping; request again to exit now"
                );
            const first = last < 0;
            last = at;
            if (!first)
                return shutdown.waiting && !abort.signal.aborted
                    ? abort.abort(new Error("shutdown requested again"))
                    : shutdown.exit();
            // A closed terminal (SIGHUP) fails every write: ignore that.
            for (const stream of [process.stdout, process.stderr])
                stream.off("error", ignore).on("error", ignore);
            stop(shutdown)
                .finally(() => {
                    clearInterval(keepAlive);
                    input.off("data", onData).pause();
                })
                .then(resolve, reject);
        };
        const onData = (data: unknown) =>
            String(data)
                .split(/\r?\n/)
                .forEach((line) => line.trim() === "shutdown" && request());
        for (const name of SHUTDOWN_SIGNALS) host.on(name, request);
        if (!input.isTTY) input.on("data", onData);
        void ended?.then(() => last < 0 && request(), ignore);
    });

/**
 * Exits with the exit code set once each stream has written what it holds.
 * A stopped mount does not wait for the timers Peerbit's stop leaves, which
 * kept it about a second longer.
 */
export const exitOnceFlushed = (
    host: Pick<NodeJS.Process, "exit"> = process,
    streams: NodeJS.WritableStream[] = [process.stdout, process.stderr]
) => {
    let pending = streams.length;
    for (const stream of streams)
        stream.write("", () => --pending || host.exit(process.exitCode ?? 0));
};

/**
 * How long a command that has finished, its stop included, waits for the
 * event loop to empty before it exits anyway. The timers Peerbit's stop
 * leaves end within about a second. A libp2p relay reservation answered
 * while the peer stops can leave its refresh timer armed for about two
 * hours.
 */
export const EXIT_GRACE_MS = 2_000;

/**
 * Ends the process once its command has finished, its stop included. A
 * process that nothing keeps alive exits on its own, as before: this timer
 * does not keep it alive. One that a dependency keeps alive exits after
 * `graceMs`, as exitOnceFlushed does: with the exit code set, once stdout
 * and stderr have written what they hold. A mount's command finishes only
 * after its stop and persist-on-exit.
 */
export const exitWhenDone = (
    host: Pick<NodeJS.Process, "exit"> = process,
    streams?: NodeJS.WritableStream[],
    graceMs = EXIT_GRACE_MS
) => setTimeout(() => exitOnceFlushed(host, streams), graceMs).unref();

/**
 * Exits once the mount's stop has settled, as exitOnceFlushed does. A stop
 * that failed ran every step, then threw the first failure: that error is
 * printed as one line, with exit code 1. Thrown on, it reached yargs, which
 * printed the `mount` help and a stack trace.
 */
export const exitAfterStop = async (
    stopped: Promise<void>,
    host: Pick<NodeJS.Process, "exit"> = process,
    streams?: NodeJS.WritableStream[]
) => {
    await stopped.catch((error: unknown) => {
        process.exitCode = 1;
        console.error(
            chalk.red(error instanceof Error ? error.message : String(error))
        );
    });
    exitOnceFlushed(host, streams);
};

/** Unacknowledged paths listed one per line; one more line counts the rest. */
const LISTED_PATHS = 200;

// --persist-on-exit. Unless an exit code is set, sets 75 when it gives up;
// aborted by a request, it lists what is left and exits at once (130).
export const persistOnExit = async (
    fsHandle: Pick<SharedFsHandle, "pendingLocalWrites" | "persistLocalWrites">,
    options: { persistOnExit: boolean; persistTimeoutMs: number },
    shutdown?: MountShutdown
) => {
    if (!options.persistOnExit) return;
    const timeout = options.persistTimeoutMs;
    const log = (line: string) => console.error(`persist-on-exit: ${line}`);
    const { entries, remoteReplicaSeen } = fsHandle.pendingLocalWrites();
    if (!remoteReplicaSeen) {
        return log(
            `no other replica seen; not waiting (${entries} entries only here)`
        );
    }
    if (!entries) return;
    log(`waiting up to ${timeout} ms for receipts for ${entries} entries`);
    if (shutdown) shutdown.waiting = true;
    const started = Date.now();
    try {
        const acknowledged = await fsHandle.persistLocalWrites({
            timeout,
            signal: shutdown?.signal,
        });
        log(
            `${acknowledged} entries acknowledged in ${Date.now() - started} ms`
        );
    } catch (error: any) {
        const byPath = new Map<string | null, string[]>();
        for (const { id, path = null } of error?.unacknowledged ?? [])
            byPath.set(path, [...(byPath.get(path) ?? []), id]);
        let listed = 0;
        for (const [path, ids] of byPath)
            if (++listed <= LISTED_PATHS)
                log(`unacknowledged ${JSON.stringify({ path, ids })}`);
        if (listed > LISTED_PATHS)
            log(`unlisted ${JSON.stringify({ paths: listed - LISTED_PATHS })}`);
        log(`gave up: ${error?.message ?? error}`);
        process.exitCode ||= shutdown?.signal.aborted ? 130 : 75;
        if (shutdown?.signal.aborted) shutdown.exit();
    } finally {
        if (shutdown) shutdown.waiting = false;
    }
};

const readNativeStatus = async () => {
    // Resolve the adapter exactly as mount does, so status never reports a
    // mount as available that mount would refuse.
    let externalAdapter: string | undefined;
    let refusal: string | undefined;
    try {
        externalAdapter = (await resolveMountNativeAdapter())?.command;
    } catch (error) {
        if (!(error instanceof NativeAdapterVersionError)) {
            throw error;
        }
        externalAdapter = error.binaryPath;
        refusal = error.message;
    }
    const { getNativeMountSupport } = await loadSharedFsRuntime();
    const support = await getNativeMountSupport({
        externalAdapter: externalAdapter !== undefined,
    });
    return {
        platform: support.platform,
        adapter: support.adapter,
        externalAdapter: externalAdapter ?? null,
        available: support.available && refusal === undefined,
        missing: [...support.missing, ...(refusal ? [refusal] : [])],
        notes: [...support.notes],
    };
};

type NativeStatus = Awaited<ReturnType<typeof readNativeStatus>>;

const printNativeRequirements = (native: NativeStatus) => {
    console.log(chalk.bold("Native mount status"));
    console.log(`platform: ${native.platform}`);
    console.log(`adapter: ${native.adapter}`);
    console.log(`external adapter: ${native.externalAdapter ?? "not found"}`);
    console.log(`available: ${native.available ? "yes" : "no"}`);
    if (native.missing.length > 0) {
        console.log("missing:");
        for (const item of native.missing) {
            console.log(`  - ${item}`);
        }
    }
    for (const note of native.notes) {
        console.log(`note: ${note}`);
    }
    console.log("");
    console.log(chalk.bold("Native mount requirements"));
    console.log(
        "linux: libfuse/FUSE plus the peerbit-shared-fs-native adapter"
    );
    console.log("macOS: macFUSE plus the peerbit-shared-fs-native adapter");
    console.log(
        "windows: WinFsp runtime plus the peerbit-shared-fs-native adapter"
    );
};

const versionForJson = (version: SharedFsVersionInfo) => ({
    ...version,
    size: version.size.toString(),
    createdAt: version.createdAt.toString(),
    parentVersionIds: [...version.parentVersionIds].sort(),
});

const contentConflictForJson = (conflict: SharedFsConflict) => ({
    path: conflict.path,
    nodeId: conflict.nodeId,
    visibleVersionId: conflict.versions[0]?.id ?? null,
    versions: conflict.versions.map(versionForJson),
});

const namingConflictForJson = (conflict: SharedFsNamingConflict) => ({
    type: conflict.type,
    nodeId: conflict.nodeId,
    path: conflict.path,
    eventIds: [...conflict.eventIds].sort(),
    ...(conflict.shadowedNodeIds
        ? { shadowedNodeIds: [...conflict.shadowedNodeIds].sort() }
        : {}),
    ...(conflict.recoverableVersionIds
        ? {
              recoverableVersionIds: [...conflict.recoverableVersionIds].sort(),
          }
        : {}),
});

/**
 * `conflicts --fail-if-any` exit statuses: a conflict found, or none found
 * in a view it could not verify complete. Errors exit with 1.
 */
const CONFLICTS_FOUND_EXIT_CODE = 3;
const CONFLICTS_UNVERIFIED_EXIT_CODE = 4;

const printJson = (value: unknown, out: CliOutput = consoleOutput) => {
    out.log(
        JSON.stringify(
            value,
            (_key, nested) =>
                typeof nested === "bigint" ? nested.toString() : nested,
            2
        )
    );
};

const conflictsInvolvingNode = (
    conflicts: SharedFsNamingConflict[],
    nodeId: string
) =>
    conflicts.filter(
        (conflict) =>
            conflict.nodeId === nodeId ||
            conflict.shadowedNodeIds?.includes(nodeId)
    );

export const conflictScanIsPartial = (
    fullReplica: boolean,
    before: Pick<
        BootstrapStatus,
        "phase" | "pendingDocs" | "snapshotCoverageVerified" | "writeReady"
    >,
    after: Pick<
        BootstrapStatus,
        "phase" | "pendingDocs" | "snapshotCoverageVerified" | "writeReady"
    >
) =>
    !fullReplica ||
    before.phase !== "converged" ||
    after.phase !== "converged" ||
    !before.snapshotCoverageVerified ||
    !after.snapshotCoverageVerified ||
    before.writeReady !== true ||
    after.writeReady !== true ||
    before.phase !== after.phase ||
    before.pendingDocs !== after.pendingDocs ||
    before.snapshotCoverageVerified !== after.snapshotCoverageVerified ||
    before.writeReady !== after.writeReady;

const namingActionFromCli = async (
    action: string,
    to: string | undefined
): Promise<ResolveNamingAction> => {
    if (action === "move") {
        if (!to) {
            throw new Error(
                "resolve-naming-conflict move requires --to <path>"
            );
        }
        return { type: "move", to: await normalizeCliFsPath(to) };
    }
    if (to !== undefined) {
        throw new Error(
            "resolve-naming-conflict --to is only valid with the move action"
        );
    }
    if (
        action === "keep" ||
        action === "restore" ||
        action === "delete" ||
        action === "merge-directory"
    ) {
        return { type: action };
    }
    throw new Error(`Unknown naming conflict action: ${action}`);
};

const assertResolutionReplica = (
    command: "resolve-conflict" | "resolve-naming-conflict",
    replicate: boolean
) => {
    if (!replicate) {
        throw new Error(
            `${command} requires a full replica; --no-replicate is not allowed`
        );
    }
};

const printBenchmarkResult = (
    result: Awaited<ReturnType<typeof runSharedFsBenchmark>>
) => {
    console.log(chalk.bold(`benchmark root: ${result.root}`));
    console.log(`corpus seed: ${result.seed}`);
    console.log(
        `large write: ${result.largeFile.writeMs.toFixed(3)}ms ${result.largeFile.writeMbps.toFixed(2)} Mbps`
    );
    console.log(
        `large read:  ${result.largeFile.readMs.toFixed(3)}ms ${result.largeFile.readMbps.toFixed(2)} Mbps`
    );
    console.log(
        `small write: ${result.smallFiles.writeMs.toFixed(3)}ms ${result.smallFiles.filesPerSecondWrite.toFixed(2)} files/s`
    );
    console.log(`small list:  ${result.smallFiles.listMs.toFixed(3)}ms`);
    console.log(
        `small read:  ${result.smallFiles.readMs.toFixed(3)}ms ${result.smallFiles.filesPerSecondRead.toFixed(2)} files/s`
    );
};

const printPrepareForDisposalResult = (result: PrepareForDisposalResult) => {
    console.log(`guarantee: ${result.guarantee}`);
    console.log(
        `minimum acknowledgements per entry: ${result.minAcksPerEntry}`
    );
    console.log(
        `entries fenced: ${result.entryCount} (${result.entries.chunks} chunks, ${result.entries.versions} version heads, ${result.entries.naming} naming heads, ${result.entries.trust} trusted-writer entries)`
    );
    console.log(`receipt batches: ${result.receiptBatches}`);
    if (result.empty) {
        console.log(
            chalk.yellow(
                "empty filesystem: this is a vacuous success and does not prove that a remote replica exists"
            )
        );
    }
    console.log(
        chalk.yellow(
            "Keep the source and verify offline recovery on the intended replicas before deleting it."
        )
    );
};

const openCliFs = async (
    peerbit: Peerbit,
    options: {
        address?: string;
        machineLabel?: string;
        replicate?: boolean;
        allowPartialWrites?: boolean;
        gc?: false;
        rootKey?: Peerbit["identity"]["publicKey"];
        /**
         * The mount's long-lived open checks a warm replica's freshness at
         * once (`eager`); every other command is one short run, which
         * checks only if a peer asks it (`on-demand`, the default here), so
         * a script that runs `status` in a loop adds no freshness load.
         */
        freshnessStart?: "eager" | "on-demand";
        /** mount --require-fresh. */
        requireFreshOnReopen?: boolean;
    }
) => {
    const { openSharedFs } = await loadSharedFsRuntime();
    const programArgs: CliProgramArgs =
        options.replicate === false
            ? { replicate: false }
            : CLI_REPLICATION_ARGS;
    // The library's internal open argument; no public option.
    const internalArgs = {
        freshnessStart: options.freshnessStart ?? "on-demand",
    };
    const open = () =>
        openSharedFs({
            peerbit,
            address: options.address,
            machineLabel: options.machineLabel || os.hostname(),
            rootKey: options.rootKey,
            allowPartialWrites: options.allowPartialWrites,
            gc: options.gc,
            ...(options.requireFreshOnReopen
                ? { writeReadiness: { requireFreshOnReopen: true } }
                : {}),
            ...programArgs,
            ...internalArgs,
        });
    if (!options.address) {
        return open();
    }
    // Opening by address right after connecting can race the network:
    // the program manifest may not be fetchable for a few seconds.
    // Transient resolution failures are retried within a bounded window;
    // auth/config errors stay fail-fast.
    const deadline = Date.now() + 20_000;
    for (;;) {
        try {
            return await open();
        } catch (error: any) {
            const transient =
                /not found|timed? ?out|resolve|missing|abort/i.test(
                    String(error?.message ?? "")
                );
            if (!transient || Date.now() >= deadline) {
                throw error;
            }
            await new Promise((resolve) => setTimeout(resolve, 1000));
        }
    }
};

/** awaitWriteReady's ETIMEDOUT text; the readiness reason follows ": ". */
const WRITE_READY_TIMEOUT_TEXT =
    "timed out awaiting shared filesystem write readiness";

const KEEP_REPLICATOR_CONNECTED =
    "keep a complete replicator connected and retry";

/**
 * What ends a write-readiness wait, by the state of the snapshot its
 * ETIMEDOUT carries (bootstrapStatus().readiness). A complete replicator
 * helps while the join has no peer, or waits for entries, trust or the
 * bootstrap phase. It does not release a silent peer, peers that are not
 * write-ready themselves, this replica's own fault, or a readiness proof
 * this replica could not persist. A timeout without a snapshot (no
 * readiness join ran) keeps the old advice.
 */
const writeReadyTimeoutAdvice = (readiness?: ReadinessStatus) => {
    switch (readiness?.state) {
        case "waiting-silent":
            return `a required peer that does not answer blocks while it is reachable, and another replicator does not change that: restart the silent peer${
                readiness.silent?.some(({ refused }) => refused)
                    ? " (run this shared-fs release on one that refused)"
                    : ""
            } or stop it, and retry`;
        case "no-qualified-donor":
            return "the peers that answered are not write-ready themselves (gated, partial or observers), so another such replica does not help: connect a write-ready replica, such as the filesystem's creator, and retry";
        case "waiting-left":
            return "a required peer left before it answered and blocks only until its request attempt ends: reconnect it, or retry";
        case "reconciling":
            if (readiness.fault !== undefined) {
                return "this replica's own readiness state failed, which no peer fixes: rerun the command to reopen the filesystem";
            }
            if (!readiness.satisfied) {
                return "the join is still reconciling with the required peers: keep them connected and retry with a longer --write-ready-timeout-ms";
            }
            return "every required peer is accounted for and the filesystem was persisting its readiness proof: retry; if this repeats, check that the Peerbit directory is writable";
        case "ready":
            return "the filesystem became write-ready as the wait ended: retry";
        default:
            return KEEP_REPLICATOR_CONNECTED;
    }
};

/** The readiness reason in awaitWriteReady's ETIMEDOUT message, or "". */
const writeReadyTimeoutReason = (error: { message?: unknown }) => {
    const message = typeof error.message === "string" ? error.message : "";
    return message.startsWith(`${WRITE_READY_TIMEOUT_TEXT}: `)
        ? message.slice(WRITE_READY_TIMEOUT_TEXT.length + 2)
        : message === WRITE_READY_TIMEOUT_TEXT
          ? ""
          : message;
};

/**
 * A command's message for awaitWriteReady's ETIMEDOUT: the library's
 * readiness reason (its describeReadiness line, from the error's message)
 * and advice that fits it. Without a reason it keeps the old form.
 */
export const writeReadyTimeoutMessage = (
    subject: string,
    error: { message?: unknown; readiness?: ReadinessStatus }
) => {
    const reason = writeReadyTimeoutReason(error);
    const advice = writeReadyTimeoutAdvice(error.readiness);
    return reason
        ? `${subject}: ${reason}. ${advice[0].toUpperCase()}${advice.slice(1)}.`
        : `${subject}; ${advice}.`;
};

type BootstrapPhase = BootstrapStatus["phase"];

/**
 * The peers of a readiness snapshot that can still answer: being asked or
 * reconciled, answered BUSY and waiting to be asked again, or required and
 * not listed as silent, refused or parked. The library lists every required
 * peer in exactly one of silent, inFlight and busy, so each part alone finds
 * the same peers; together they stay right if that changes.
 */
const answeringPeers = (readiness: ReadinessStatus) => {
    const silent = new Set(readiness.silent.map(({ peer }) => peer));
    return new Set([
        ...readiness.inFlight.map(({ peer }) => peer),
        ...readiness.busy,
        ...readiness.required.filter((peer) => !silent.has(peer)),
    ]);
};

/** Where --assume-complete applies, as the not-applied lines name it. */
const ASSUME_COMPLETE_APPLIES =
    "no-peer, no-qualified-donor, or waiting-silent with every required peer silent";

/**
 * The readiness snapshots in which no required peer can still answer: no
 * peer, only peers that are not write-ready, or every required peer silent,
 * refused or parked. The library reports waiting-silent as soon as one
 * required peer is, while others can still be asked, reconciled or busy, so
 * the state alone is not enough; no-peer and no-qualified-donor have no
 * required peer at all. Only these take --assume-complete, and only these
 * name it.
 */
const noAnswerComing = (readiness?: ReadinessStatus) =>
    (readiness?.state === "no-peer" ||
        readiness?.state === "no-qualified-donor" ||
        readiness?.state === "waiting-silent") &&
    answeringPeers(readiness).size === 0;

/**
 * The phases in which --assume-complete does not make the replica writable
 * yet: assumeComplete() refuses (EAGAIN) overlay-active, and waits out a
 * fetch, which ends in overlay-active when it succeeds. It acts in `off`,
 * `converged` and `unverified`; in `unverified` it ends that posture, as the
 * join's proof does.
 */
const bootstrapUnsettled = (phase: BootstrapPhase) =>
    phase === "fetching" || phase === "overlay-active";

/**
 * How an unsettled snapshot bootstrap phase settles, and a wait that
 * covers it. The phase changes only inside one open, and a new run starts
 * again from the phase the last one persisted, so neither a retry nor a
 * short run such as peerbit-fs status sees it settle. The library retires
 * an overlay within its 15-minute retirementTimeoutMs, verified once its
 * rows arrived, otherwise unverified; either settles the phase, and a join
 * in the unverified posture leaves it on its proof. A fetch that succeeds
 * installs an overlay.
 */
const bootstrapSettling = (phase: BootstrapPhase) => {
    const retires = "retires within 15 minutes within one run";
    return {
        settles:
            phase === "fetching"
                ? `a snapshot fetch that succeeds installs an overlay, which ${retires}`
                : `a snapshot overlay ${retires}`,
        timeoutMs: 960_000,
    };
};

/**
 * Appended to a timeout of a command that takes --assume-complete, run
 * without it, when no required peer can still answer. While the snapshot
 * bootstrap has not settled, the hint also asks for a wait long enough for
 * it to settle.
 */
export const assumeCompleteHint = (
    readiness: ReadinessStatus | undefined,
    phase: BootstrapPhase
) => {
    if (!noAnswerComing(readiness)) return "";
    if (!bootstrapUnsettled(phase)) {
        return " If no write-ready replica will answer and you vouch that this replica's view is complete, rerun with --assume-complete.";
    }
    const { settles, timeoutMs } = bootstrapSettling(phase);
    return ` If no write-ready replica will answer and you vouch that this replica's view is complete, rerun with --assume-complete and --write-ready-timeout-ms ${timeoutMs} or more: it is refused until the snapshot bootstrap settles (phase: ${phase}), and ${settles}.`;
};

/** How the phase settles, as a sentence that asks for that long a wait. */
const keepOpenAdvice = (phase: BootstrapPhase) => {
    const { settles, timeoutMs } = bootstrapSettling(phase);
    return `${settles[0].toUpperCase()}${settles.slice(1)}, so rerun with --write-ready-timeout-ms ${timeoutMs} or more to keep the command open that long.`;
};

/** assumeComplete() refused a snapshot bootstrap that has not settled. */
const bootstrapUnsettledNotApplied = (phase: BootstrapPhase) =>
    ` --assume-complete was not applied: the snapshot bootstrap has not settled (phase: ${phase}), and assumeComplete() is refused until it does. ${keepOpenAdvice(phase)}`;

/**
 * Why --assume-complete was not applied to a timeout in which a required
 * peer can still answer, every one is accounted for, or that is not about
 * peers at all.
 */
const assumeCompleteNotApplied = (
    readiness: ReadinessStatus | undefined,
    phase: BootstrapPhase
) => {
    if (readiness?.state === "waiting-phase" && bootstrapUnsettled(phase)) {
        return ` --assume-complete was not applied: every required peer is accounted for, and this replica turns writable by itself once the snapshot bootstrap settles (phase: ${phase}). ${keepOpenAdvice(phase)}`;
    }
    const stillAnswering = (detail: string, outcome: string) =>
        ` --assume-complete was not applied: a required peer is still answering (${detail}), so this replica ${outcome}; it applies only once none can (${ASSUME_COMPLETE_APPLIES}).`;
    // A silent peer named the state while another can still answer: its
    // rows would be missing from an assumed view.
    if (readiness?.state === "waiting-silent") {
        const required = readiness.required.length;
        return stillAnswering(
            `waiting-silent, with ${answeringPeers(readiness).size} of ${required} required ${required === 1 ? "peer" : "peers"} in flight or busy`,
            "may yet reconcile with it"
        );
    }
    if (
        readiness !== undefined &&
        readiness.fault === undefined &&
        !readiness.satisfied &&
        (readiness.state === "reconciling" ||
            readiness.state === "waiting-left" ||
            readiness.state === "waiting-fetch" ||
            readiness.state === "waiting-trust")
    ) {
        return stillAnswering(readiness.state, "may yet prove its view");
    }
    return ` --assume-complete was not applied: it applies only when the wait ends with no required peer that can still answer (${ASSUME_COMPLETE_APPLIES}).`;
};

/** Where the readiness progress line goes (process.stderr). */
export type ProgressStream = {
    write(chunk: string): unknown;
    isTTY?: boolean;
    columns?: number;
};

/**
 * The progress line: the library's describeReadiness text, plus how many
 * peers are contained when that text does not already say so.
 */
export const readinessProgressLine = (
    status: ReadinessStatus,
    describe: (status: ReadinessStatus) => string
) => {
    const contained = status.contained.length;
    const suffix =
        contained > 0 &&
        status.state !== "no-qualified-donor" &&
        status.state !== "ready"
            ? ` (${contained} contained)`
            : "";
    return `write readiness: ${describe(status)}${suffix}`;
};

const CLEAR_LINE = "\r\x1b[2K";

/**
 * One progress line while a command waits for write readiness, driven only
 * by awaitWriteReady's onProgress (no timer). A terminal rewrites the line
 * in place and end() clears it; other streams get one line per readiness
 * state and nothing at end().
 */
export const createReadinessProgress = (
    stream: ProgressStream,
    describe: (status: ReadinessStatus) => string
) => {
    let ended = false;
    let written: string | undefined;
    let state: ReadinessStatus["state"] | undefined;
    return {
        update(status: ReadinessStatus) {
            if (ended) return;
            const text = readinessProgressLine(status, describe);
            if (stream.isTTY !== true) {
                if (status.state === state) return;
                state = status.state;
                stream.write(`${text}\n`);
                return;
            }
            const columns = stream.columns;
            const fits =
                columns === undefined ||
                !Number.isFinite(columns) ||
                columns < 2 ||
                text.length <= columns - 1;
            const line = fits ? text : `${text.slice(0, columns - 2)}…`;
            if (line === written) return;
            written = line;
            stream.write(`${CLEAR_LINE}${line}`);
        },
        end() {
            if (ended) return;
            ended = true;
            if (written !== undefined) stream.write(CLEAR_LINE);
        },
    };
};

type CliFs = Awaited<ReturnType<typeof openCliFs>>;

type CliWriteReadyWait = {
    timeoutMs: number;
    /** e.g. "mount did not establish a safe initial write view" */
    subject: string;
    /** Appended to a timeout message (mount's --allow-partial-writes note). */
    note?: string;
    /** The command takes --assume-complete (mount, resolve-*). */
    offersAssumeComplete: boolean;
    /** --assume-complete was given. */
    assumeComplete: boolean;
};

/**
 * --assume-complete after a wait that timed out with no answer coming:
 * assumeComplete(), then the warning of what the operator asserted. Its
 * refusals become CLI errors (cause kept): an unsettled snapshot bootstrap
 * gets `timedOut` (the timeout message) and how to let it settle. A proof
 * that landed since the timeout makes it a no-op.
 */
const assumeCompleteAfterTimeout = async (
    fsHandle: Pick<CliFs, "assumeComplete" | "bootstrapStatus">,
    wait: CliWriteReadyWait,
    timeout: { message?: unknown },
    timedOut: string,
    out: CliOutput
) => {
    try {
        await fsHandle.assumeComplete();
    } catch (error: any) {
        if (error?.code === "EINVAL") {
            throw new Error(`--assume-complete was refused: ${error.message}`, {
                cause: error,
            });
        }
        if (error?.code === "EAGAIN") {
            throw new Error(
                `${timedOut}${bootstrapUnsettledNotApplied(fsHandle.bootstrapStatus().phase)}${wait.note ?? ""}`,
                { cause: error }
            );
        }
        throw error;
    }
    const reason = writeReadyTimeoutReason(timeout);
    out.stderr.write(
        `${out.chalk.yellow(
            `Write readiness was not proven within ${wait.timeoutMs} ms${reason ? `: ${reason}` : ""}. --assume-complete: assuming this replica's view is complete. Rows held only by peers it did not reconcile with are not in it, and writes made now can conflict with them.`
        )}\n`
    );
};

/**
 * awaitWriteReady for a command, with the progress line on the output's
 * stderr while an open that was not writable waits. An ETIMEDOUT becomes
 * writeReadyTimeoutMessage, the --assume-complete hint and `note` (the
 * library error is its cause), or, with --assume-complete and no answer
 * coming, assumeComplete(); with the flag while a required peer can still
 * answer, the message says why it was not applied. Resolves with
 * bootstrapStatus() once writable. Through a mount, the wait ends when its
 * client goes away.
 */
const awaitCliWriteReady = async (
    fsHandle: Pick<
        CliFs,
        "awaitWriteReady" | "assumeComplete" | "bootstrapStatus"
    >,
    wait: CliWriteReadyWait,
    out: CliOutput = consoleOutput
): Promise<BootstrapStatus> => {
    const progress = fsHandle.bootstrapStatus().writeReady
        ? undefined
        : createReadinessProgress(
              out.stderr,
              (await loadSharedFsRuntime()).describeReadiness
          );
    try {
        await fsHandle.awaitWriteReady({
            timeout: wait.timeoutMs,
            ...(progress ? { onProgress: progress.update } : {}),
            ...(out.signal ? { signal: out.signal } : {}),
        });
    } catch (error: any) {
        progress?.end();
        if (error?.code !== "ETIMEDOUT") throw error;
        const timedOut = writeReadyTimeoutMessage(
            `${wait.subject} within ${wait.timeoutMs} ms`,
            error
        );
        if (!wait.assumeComplete) {
            const hint = wait.offersAssumeComplete
                ? assumeCompleteHint(
                      error.readiness,
                      fsHandle.bootstrapStatus().phase
                  )
                : "";
            throw new Error(`${timedOut}${hint}${wait.note ?? ""}`, {
                cause: error,
            });
        }
        // A peer that can still answer may yet prove this view: the flag
        // never makes the replica writable before that is ruled out.
        if (!noAnswerComing(error.readiness)) {
            throw new Error(
                `${timedOut}${assumeCompleteNotApplied(error.readiness, fsHandle.bootstrapStatus().phase)}${wait.note ?? ""}`,
                { cause: error }
            );
        }
        await assumeCompleteAfterTimeout(fsHandle, wait, error, timedOut, out);
        return fsHandle.bootstrapStatus();
    }
    progress?.end();
    return fsHandle.bootstrapStatus();
};

/**
 * "freshness: <state>" of a warm replica's check, or undefined for an open
 * that runs none (a creator, a fresh join, an observer).
 */
const freshnessLine = (status: BootstrapStatus) => {
    const freshness = status.freshness;
    if (!freshness) return undefined;
    const contained = freshness.contained.length;
    return `freshness: ${freshness.state}${
        contained > 0 ? ` (${contained} contained)` : ""
    }`;
};

/** "write readiness: ready (<source>)", printed once a mount is writable. */
const writeReadinessLine = (status: BootstrapStatus) =>
    status.partialWriteOverride
        ? "write readiness: partial writes allowed for this session (--allow-partial-writes)"
        : `write readiness: ready${status.writeReadinessSource ? ` (${status.writeReadinessSource})` : ""}`;

const ASSUME_COMPLETE_OPTION = {
    type: "boolean",
    default: false,
    description:
        "If this replica's view is not proven within --write-ready-timeout-ms and no required peer can still answer (no peer, none write-ready, or every required peer stays silent), assume it is complete and make it writable instead of failing. Use it only when no write-ready replica will answer and you vouch for this replica's view: rows held only by peers it did not reconcile with are missing from its view, and later writes can conflict with them. Unlike --allow-partial-writes, it persists: the replica stays writable on later runs (source operator). Not applied until a snapshot bootstrap settles.",
} as const;

/** Node's setTimeout limit: a longer delay runs after 1 ms instead. */
const MAX_WRITE_READY_TIMEOUT_MS = 2_147_483_647;

/**
 * Checked before anything opens. Above Node's timer limit the wait would
 * time out at once, and --assume-complete would act on that timeout.
 */
const assertWriteReadyTimeout = (
    timeoutMs: number,
    flag = "--write-ready-timeout-ms"
) => {
    if (
        !Number.isInteger(timeoutMs) ||
        timeoutMs < 1 ||
        timeoutMs > MAX_WRITE_READY_TIMEOUT_MS
    ) {
        throw new Error(
            `${flag} must be an integer from 1 to ${MAX_WRITE_READY_TIMEOUT_MS} (milliseconds); got ${timeoutMs}`
        );
    }
};

const awaitConflictResolutionReady = async (
    fsHandle: CliFs,
    peerbit: Peerbit,
    wait: CliWriteReadyWait,
    out: CliOutput
) => {
    await awaitCliWriteReady(fsHandle, wait, out);
    await fsHandle.awaitBootstrapConverged();
    if (
        fsHandle.accessControlled &&
        !(await fsHandle.isTrustedWriter(peerbit.identity.publicKey))
    ) {
        throw new Error(
            `Local writer ${fsHandle.localPublicKey} is not trusted for this filesystem; authorize it with peerbit-fs trust before resolving conflicts`
        );
    }
};

/**
 * The filesystem a served command runs on: the one it opened itself, or,
 * through its control endpoint, a running mount's.
 */
type LiveFs = { fsHandle: CliFs; peerbit: Peerbit };

type ConflictViewArgs = {
    address: string;
    path?: string;
    json: boolean;
    replicate: boolean;
};

type ResolutionArgs = {
    address: string;
    writeReadyTimeoutMs: number;
    assumeComplete: boolean;
    json: boolean;
};

type WriterArgs = { address: string; publicKey: string };

const runStatus = async (
    { fsHandle }: LiveFs,
    argv: {
        address: string;
        json: boolean;
        includeConflicts: boolean;
        replicate: boolean;
        /** Read where the command was run, before the filesystem opened. */
        nativeMount: NativeStatus;
    },
    out: CliOutput
) => {
    const { nativeMount } = argv;
    const bootstrapBefore = fsHandle.bootstrapStatus();
    const rootEntries = await fsHandle.list("/");
    // Whole-store conflict scans are intentionally opt-in: they scale with
    // retained metadata and can dominate a routine readiness/status check on
    // a large workspace.
    const conflictStatus = argv.includeConflicts
        ? {
              content: await fsHandle.conflicts(undefined, {
                  allowPartial: true,
              }),
              naming: await fsHandle.namingConflicts(undefined, {
                  allowPartial: true,
              }),
          }
        : undefined;
    const bootstrapAfter = fsHandle.bootstrapStatus();
    const bootstrapStateChangedDuringScan =
        bootstrapBefore.phase !== bootstrapAfter.phase ||
        bootstrapBefore.pendingDocs !== bootstrapAfter.pendingDocs ||
        bootstrapBefore.snapshotCoverageVerified !==
            bootstrapAfter.snapshotCoverageVerified ||
        bootstrapBefore.writeReady !== bootstrapAfter.writeReady;
    const conflictViewPartial = conflictScanIsPartial(
        argv.replicate !== false,
        bootstrapBefore,
        bootstrapAfter
    );
    const gc = fsHandle.gcStatus();
    if (argv.json) {
        printJson(
            {
                nativeMount,
                filesystem: {
                    address: fsHandle.address,
                    bootstrap: {
                        phase: bootstrapAfter.phase,
                        pendingDocs: bootstrapAfter.pendingDocs,
                        snapshotCoverageVerified:
                            bootstrapAfter.snapshotCoverageVerified,
                        writeReady: bootstrapAfter.writeReady,
                        writeReadinessSource:
                            bootstrapAfter.writeReadinessSource ?? null,
                        // Which peers a join waits for and why (plain data),
                        // or null without a join.
                        readiness: bootstrapAfter.readiness ?? null,
                        // A warm replica's freshness check, or null without
                        // one. A short run checks only if a peer asks it; a
                        // mount checks at once.
                        freshness: bootstrapAfter.freshness ?? null,
                    },
                    localPublicKey: fsHandle.localPublicKey,
                    accessControlled: fsHandle.accessControlled,
                    rootKey: fsHandle.rootKey ?? null,
                    rootEntries: rootEntries.length,
                    conflicts: conflictStatus
                        ? {
                              partial: conflictViewPartial,
                              scope: "local-replica",
                              bootstrapPhaseBefore: bootstrapBefore.phase,
                              bootstrapPhaseAfter: bootstrapAfter.phase,
                              bootstrapStateChangedDuringScan,
                              contentCount: conflictStatus.content.length,
                              namingCount: conflictStatus.naming.length,
                              content: conflictStatus.content.map(
                                  contentConflictForJson
                              ),
                              naming: conflictStatus.naming.map(
                                  namingConflictForJson
                              ),
                          }
                        : null,
                    gc: {
                        scheduled: gc.scheduled,
                        nextRunAtMs: gc.nextRunAtMs ?? null,
                        consecutiveFailures: gc.consecutiveFailures,
                    },
                },
            },
            out
        );
        return;
    }
    out.log(`address: ${fsHandle.address}`);
    if (bootstrapAfter.phase !== "off") {
        out.log(
            `bootstrap: ${bootstrapAfter.phase} (${bootstrapAfter.pendingDocs} documents pending)`
        );
    }
    if (!bootstrapAfter.writeReady && bootstrapAfter.readiness) {
        // status does not wait: this is the join's reason right now.
        const { describeReadiness } = await loadSharedFsRuntime();
        out.log(
            `write readiness: pending (${describeReadiness(bootstrapAfter.readiness)})`
        );
    } else {
        out.log(
            `write readiness: ${bootstrapAfter.writeReady ? "ready" : "pending"}${bootstrapAfter.writeReadinessSource ? ` (${bootstrapAfter.writeReadinessSource})` : ""}`
        );
    }
    const freshness = freshnessLine(bootstrapAfter);
    if (freshness) out.log(freshness);
    out.log(`local public key: ${fsHandle.localPublicKey}`);
    out.log(`access controlled: ${fsHandle.accessControlled ? "yes" : "no"}`);
    if (fsHandle.rootKey) {
        out.log(`root key: ${fsHandle.rootKey}`);
    }
    out.log(`root entries: ${rootEntries.length}`);
    if (conflictStatus) {
        const partial = conflictViewPartial ? " (partial bootstrap view)" : "";
        out.log(`conflicts: ${conflictStatus.content.length}${partial}`);
        out.log(`naming conflicts: ${conflictStatus.naming.length}${partial}`);
    } else {
        out.log("conflicts: not scanned (use --include-conflicts)");
        out.log("naming conflicts: not scanned (use --include-conflicts)");
    }
    const nextIn = gc.nextRunAtMs
        ? ` (next run in ${Math.max(0, Math.round((gc.nextRunAtMs - Date.now()) / 1000))}s)`
        : "";
    out.log(`gc schedule: ${gc.scheduled ? `on${nextIn}` : "off"}`);
};

const runConflicts = async (
    { fsHandle }: LiveFs,
    argv: ConflictViewArgs & { failIfAny: boolean; allowUnverified: boolean },
    out: CliOutput
) => {
    // Conflict listings need the converged view.
    const convergence = await fsHandle.awaitBootstrapConverged();
    const bootstrap = fsHandle.bootstrapStatus();
    const snapshotCoverageVerified =
        argv.replicate !== false &&
        convergence.verified &&
        bootstrap.phase === "converged" &&
        bootstrap.snapshotCoverageVerified;
    const conflicts = await fsHandle.conflicts(argv.path);
    // The gate counts every kind; the listing stays content.
    const namingConflicts = argv.failIfAny
        ? await fsHandle.namingConflicts(argv.path)
        : [];
    if (argv.failIfAny && conflicts.length + namingConflicts.length > 0) {
        out.exit(CONFLICTS_FOUND_EXIT_CODE);
    } else if (
        argv.failIfAny &&
        !snapshotCoverageVerified &&
        !argv.allowUnverified
    ) {
        // No conflict here proves none only in a verified view: a gate must
        // not pass on a partial one.
        out.exit(CONFLICTS_UNVERIFIED_EXIT_CODE);
    }
    if (argv.json) {
        printJson(
            {
                address: fsHandle.address,
                path: argv.path ? await normalizeCliFsPath(argv.path) : null,
                view: {
                    fullReplica: argv.replicate !== false,
                    bootstrapPhase: bootstrap.phase,
                    snapshotCoverageVerified,
                },
                conflicts: conflicts.map(contentConflictForJson),
                ...(argv.failIfAny
                    ? {
                          namingConflicts: namingConflicts.map(
                              namingConflictForJson
                          ),
                      }
                    : {}),
            },
            out
        );
        return;
    }
    if (!snapshotCoverageVerified) {
        out.warn(
            out.chalk.yellow(
                "Conflict results reflect a settled local view without a verified full-replica bootstrap; do not treat absence as proof of no remote conflict."
            )
        );
    }
    if (conflicts.length + namingConflicts.length === 0) {
        out.log("No conflicts");
        return;
    }
    for (const conflict of conflicts) {
        out.log(out.chalk.bold(conflict.path));
        out.log(`  node: ${conflict.nodeId}`);
        for (const [index, version] of conflict.versions.entries()) {
            out.log(
                `  ${version.id} ${version.size} bytes ${version.machineLabel} ${version.authorKey}${index === 0 ? " (visible)" : ""}`
            );
        }
    }
    if (namingConflicts.length > 0) {
        out.log(
            out.chalk.bold(
                `naming conflicts (details: peerbit-fs naming-conflicts ${fsHandle.address}):`
            )
        );
        for (const conflict of namingConflicts) {
            out.log(`  ${conflict.type} ${conflict.path}`);
        }
    }
};

const runNamingConflicts = async (
    { fsHandle }: LiveFs,
    argv: ConflictViewArgs,
    out: CliOutput
) => {
    const convergence = await fsHandle.awaitBootstrapConverged();
    const bootstrap = fsHandle.bootstrapStatus();
    const snapshotCoverageVerified =
        argv.replicate !== false &&
        convergence.verified &&
        bootstrap.phase === "converged" &&
        bootstrap.snapshotCoverageVerified;
    const conflicts = await fsHandle.namingConflicts(argv.path);
    if (argv.json) {
        printJson(
            {
                address: fsHandle.address,
                path: argv.path ? await normalizeCliFsPath(argv.path) : null,
                view: {
                    fullReplica: argv.replicate !== false,
                    bootstrapPhase: bootstrap.phase,
                    snapshotCoverageVerified,
                },
                conflicts: conflicts.map(namingConflictForJson),
            },
            out
        );
        return;
    }
    if (!snapshotCoverageVerified) {
        out.warn(
            out.chalk.yellow(
                "Naming conflict results reflect a settled local view without a verified full-replica bootstrap; do not treat absence as proof of no remote conflict."
            )
        );
    }
    if (conflicts.length === 0) {
        out.log("No naming conflicts");
        return;
    }
    for (const conflict of conflicts) {
        out.log(out.chalk.bold(`${conflict.type} ${conflict.path}`));
        out.log(`  node: ${conflict.nodeId}`);
        out.log(`  events: ${[...conflict.eventIds].sort().join(", ")}`);
        if (conflict.shadowedNodeIds?.length) {
            out.log(
                `  shadowed nodes: ${[...conflict.shadowedNodeIds].sort().join(", ")}`
            );
        }
        if (conflict.recoverableVersionIds?.length) {
            out.log(
                `  recoverable versions: ${[...conflict.recoverableVersionIds].sort().join(", ")}`
            );
        }
    }
};

const runResolveConflict = async (
    { fsHandle, peerbit }: LiveFs,
    argv: ResolutionArgs & { path: string; versionId: string },
    out: CliOutput
) => {
    await awaitConflictResolutionReady(
        fsHandle,
        peerbit,
        {
            timeoutMs: argv.writeReadyTimeoutMs,
            subject: "resolve-conflict did not establish a safe write view",
            offersAssumeComplete: true,
            assumeComplete: argv.assumeComplete,
        },
        out
    );
    const normalizedPath = await normalizeCliFsPath(argv.path);
    const visible = await fsHandle.conflicts(normalizedPath);
    // conflicts() lists one version per content; every head is selectable
    // and becomes a parent of the resolution.
    const observedHeadVersionIds = [
        ...((await fsHandle.stat(normalizedPath))?.headVersionIds ?? []),
    ].sort();
    if (
        !visible.some((conflict) => conflict.path === normalizedPath) ||
        !observedHeadVersionIds.includes(argv.versionId)
    ) {
        throw new Error(
            `Version ${argv.versionId} is not a current conflict head for ${normalizedPath}; rerun peerbit-fs conflicts before retrying`
        );
    }
    out.beginChange?.();
    const resolution = await fsHandle.resolveConflict(
        normalizedPath,
        argv.versionId
    );
    const supersededHeadVersionIds = [...resolution.parentVersionIds].sort();
    const headSetChangedDuringResolution =
        observedHeadVersionIds.join("\0") !==
        supersededHeadVersionIds.join("\0");
    const result = {
        address: fsHandle.address,
        path: resolution.path,
        nodeId: resolution.nodeId,
        selectedVersionId: argv.versionId,
        observedHeadVersionIds,
        supersededHeadVersionIds,
        headSetChangedDuringResolution,
        resolution: versionForJson(resolution),
    };
    if (argv.json) {
        printJson(result, out);
        return;
    }
    out.log(
        out.chalk.green(`Published content resolution for ${resolution.path}`)
    );
    out.log(`selected version: ${argv.versionId}`);
    out.log(`resolution version: ${resolution.id}`);
    out.log(`superseded heads: ${supersededHeadVersionIds.join(", ")}`);
    if (headSetChangedDuringResolution) {
        out.log(
            out.chalk.yellow(
                "The visible head set changed during resolution; inspect conflicts again."
            )
        );
    }
};

const runResolveNamingConflict = async (
    { fsHandle, peerbit }: LiveFs,
    argv: ResolutionArgs & { nodeId: string; action: string; to?: string },
    out: CliOutput
) => {
    const action = await namingActionFromCli(argv.action, argv.to);
    await awaitConflictResolutionReady(
        fsHandle,
        peerbit,
        {
            timeoutMs: argv.writeReadyTimeoutMs,
            subject:
                "resolve-naming-conflict did not establish a safe write view",
            offersAssumeComplete: true,
            assumeComplete: argv.assumeComplete,
        },
        out
    );
    const observedConflicts = conflictsInvolvingNode(
        await fsHandle.namingConflicts(),
        argv.nodeId
    );
    if (observedConflicts.length === 0) {
        throw new Error(
            `Node ${argv.nodeId} is not part of a currently visible naming conflict; rerun peerbit-fs naming-conflicts before retrying`
        );
    }
    const expectedEventIds = [
        ...new Set(observedConflicts.flatMap((conflict) => conflict.eventIds)),
    ].sort();
    out.beginChange?.();
    const resolution = await fsHandle.resolveNamingConflict(
        argv.nodeId,
        action,
        { expectedConflicts: observedConflicts }
    );
    const mergeResolution =
        action.type === "merge-directory"
            ? (resolution as MergeDirectoryResolutionResult)
            : undefined;
    const remainingConflicts = conflictsInvolvingNode(
        await fsHandle.namingConflicts(),
        argv.nodeId
    );
    const result = {
        address: fsHandle.address,
        nodeId: argv.nodeId,
        action,
        expectedEventIds,
        observedConflicts: observedConflicts.map(namingConflictForJson),
        remainingConflicts: remainingConflicts.map(namingConflictForJson),
        ...(mergeResolution ? { resolution: mergeResolution } : {}),
    };
    if (argv.json) {
        printJson(result, out);
        return;
    }
    out.log(
        out.chalk.green(
            `Processed naming action ${action.type} for ${argv.nodeId}`
        )
    );
    if (action.type === "move") {
        out.log(`destination: ${action.to}`);
    }
    if (mergeResolution?.type === "directory-merged") {
        out.log(
            `reparented direct children: ${mergeResolution.movedNodeIds.length}`
        );
    }
    out.log(
        `remaining visible conflicts involving node: ${remainingConflicts.length}`
    );
    if (remainingConflicts.length > 0) {
        out.log(
            out.chalk.yellow(
                "The action did not clear every visible naming conflict; inspect naming-conflicts again."
            )
        );
    }
};

const runTrust = async (
    { fsHandle }: LiveFs,
    argv: WriterArgs,
    out: CliOutput
) => {
    const { decodePublicSignKey } = await loadSharedFsRuntime();
    const key = decodePublicSignKey(String(argv.publicKey));
    out.beginChange?.();
    await fsHandle.authorizeWriter(key);
    out.log(out.chalk.green("Writer trusted"));
};

const runRevoke = async (
    { fsHandle }: LiveFs,
    argv: WriterArgs,
    out: CliOutput
) => {
    const { decodePublicSignKey } = await loadSharedFsRuntime();
    const key = decodePublicSignKey(String(argv.publicKey));
    out.beginChange?.();
    await fsHandle.revokeWriter(key);
    const stillTrusted = await fsHandle.isTrustedWriter(key);
    out.log(
        stillTrusted
            ? out.chalk.yellow(
                  "Edge revoked, but the key is STILL trusted through another path — revoke the remaining grants (only each truster can revoke its own edge)"
              )
            : out.chalk.green("Writer revoked")
    );
};

const DAY_MS = 24 * 60 * 60 * 1000;

const runGc = async (
    { fsHandle }: LiveFs,
    argv: {
        keepVersions?: number;
        retentionDays?: number;
        graceDays?: number;
        chunkGraceHours?: number;
        namingGraceDays?: number;
        settleSeconds?: number;
        minOrphanSpanMinutes?: number;
        scope?: string;
        immediateSweep: boolean;
        dryRun: boolean;
        json: boolean;
    },
    out: CliOutput
) => {
    out.beginChange?.();
    const report = await fsHandle.collectGarbage({
        keepVersions: argv.keepVersions,
        retentionMs: argv.retentionDays
            ? argv.retentionDays * DAY_MS
            : undefined,
        graceMs: argv.graceDays ? argv.graceDays * DAY_MS : undefined,
        chunkGraceMs: argv.chunkGraceHours
            ? argv.chunkGraceHours * 60 * 60 * 1000
            : undefined,
        namingGraceMs: argv.namingGraceDays
            ? argv.namingGraceDays * DAY_MS
            : undefined,
        settleMs: argv.settleSeconds ? argv.settleSeconds * 1000 : undefined,
        minOrphanSpanMs: argv.minOrphanSpanMinutes
            ? argv.minOrphanSpanMinutes * 60 * 1000
            : undefined,
        scope: argv.scope,
        chunkSweep: argv.immediateSweep ? "immediate" : "ledger",
        dryRun: argv.dryRun,
    });
    if (argv.json) {
        printJson(report, out);
    } else {
        const mode = report.dryRun ? " (dry run)" : "";
        out.log(out.chalk.bold(`gc report${mode}`));
        out.log(`retired versions:        ${report.retiredVersions}`);
        out.log(`compacted naming events: ${report.compactedNamingEvents}`);
        out.log(`purged nodes:            ${report.purgedNodes}`);
        out.log(
            `deleted chunks:          ${report.deletedChunks} (${report.reclaimedChunkBytes} bytes)`
        );
        out.log(
            `reclaimed segments:      ${report.segmentBlocksDeleted} (${report.reclaimedSegmentBytes} bytes)`
        );
        out.log(`healed chunks:           ${report.healedChunks}`);
        out.log(`conflicted nodes kept:   ${report.conflictedNodes}`);
        if (
            report.chunkCandidatesRecorded > 0 ||
            report.purgeCandidatesRecorded > 0
        ) {
            out.log(
                out.chalk.yellow(
                    `candidates recorded: ${report.chunkCandidatesRecorded} chunk(s), ${report.purgeCandidatesRecorded} purge(s) — run gc again after the span to reclaim them.`
                )
            );
        }
        for (const warning of report.warnings) {
            out.log(out.chalk.yellow(`warning: ${warning}`));
        }
    }
    if (report.damagedNodeIds.length > 0) {
        out.error(
            out.chalk.red(
                `damaged nodes (missing unrecoverable chunks): ${report.damagedNodeIds.join(", ")}`
            )
        );
        out.exit(1);
    }
};

/**
 * The commands a running mount runs for its state directory, through its
 * control endpoint, on its live filesystem: what each prints and its exit
 * status are those of the command run on the stopped directory.
 */
const SERVED_COMMANDS = {
    status: runStatus,
    conflicts: runConflicts,
    "naming-conflicts": runNamingConflicts,
    "resolve-conflict": runResolveConflict,
    "resolve-naming-conflict": runResolveNamingConflict,
    trust: runTrust,
    revoke: runRevoke,
    gc: runGc,
};

type ServedCommand = keyof typeof SERVED_COMMANDS;

/** A served command's output, printed where its client runs. */
const controlOutput = (
    output: MountControlOutput,
    print: (message: MountControlPrint) => void,
    signal: AbortSignal,
    beginChange: () => void
) => {
    const out: CliOutput & { exitCode?: number } = {
        chalk: new Chalk({ level: output.color }),
        log: (text) => print({ type: "console", method: "log", text }),
        warn: (text) => print({ type: "console", method: "warn", text }),
        error: (text) => print({ type: "console", method: "error", text }),
        stderr: {
            ...output.stderr,
            write: (text) => print({ type: "stderr", text }),
        },
        exit: (code) => {
            out.exitCode = code;
        },
        signal,
        beginChange,
    };
    return out;
};

/**
 * Runs a request a mount's control endpoint received, on `live`, the
 * mount's filesystem once it is open.
 */
export const serveMountRequest = async (
    live: LiveFs | undefined,
    request: Parameters<MountControlHandler>[0],
    print: (message: MountControlPrint) => void,
    signal: AbortSignal,
    beginChange: () => void
) => {
    if (!Object.hasOwn(SERVED_COMMANDS, request.command)) {
        throw new MountControlRefusal(
            `peerbit-fs ${request.command} does not run through it`
        );
    }
    if (!live) {
        throw new MountControlRefusal(
            "it is still opening the filesystem: run the command again once it has"
        );
    }
    if (request.argv.address !== live.fsHandle.address) {
        throw new MountControlRefusal(
            `it serves ${live.fsHandle.address}, not ${String(request.argv.address)}`
        );
    }
    const out = controlOutput(request.output, print, signal, beginChange);
    await SERVED_COMMANDS[request.command as ServedCommand](
        live,
        request.argv as never,
        out
    );
    return out.exitCode;
};

/** Prints what a command printed in the mount that ran it, as it did. */
const printFromMount = (message: MountControlPrint) => {
    if (message.type === "stderr") process.stderr.write(message.text);
    else consoleOutput[message.method](message.text);
};

/**
 * Runs a served command for its state directory: through the control
 * endpoint of a mount running for it, on that mount's live filesystem, or,
 * with no mount running, on a Peerbit of its own, as always. A mount whose
 * endpoint cannot be reached is named instead of the directory's lock.
 */
const runServedCommand = async (
    command: ServedCommand,
    argv: CliNetworkArgs & {
        directory?: string;
        machine?: string;
        replicate: boolean;
        address: string;
        /** The command's own options. */
        [option: string]: unknown;
    }
) => {
    // Checked either way, before anything opens.
    networkTargets(argv);
    const directory = resolveDirectory(argv.directory);
    const mount =
        directory === undefined ? undefined : readMountControl(directory);
    let unreachable: string | undefined;
    if (mount && processAlive(mount.pid)) {
        const columns = process.stderr.columns;
        const outcome = await callMountControl(
            mount,
            {
                cli: await readCliPackageVersion(),
                command,
                argv: JSON.parse(JSON.stringify(argv)),
                output: {
                    color: chalk.level,
                    stderr: {
                        isTTY: process.stderr.isTTY === true,
                        ...(typeof columns === "number" && columns > 0
                            ? { columns }
                            : {}),
                    },
                },
            },
            printFromMount
        );
        if (outcome.reached) {
            if (outcome.exitCode !== null) process.exitCode = outcome.exitCode;
            return;
        }
        unreachable = outcome.reason;
    }
    const peerbit = await createPeerbitForCli(directory, command, unreachable);
    try {
        await connectToNetwork(peerbit, argv, {
            publicNetwork: argv.replicate !== false,
        });
        const fsHandle = await openCliFs(peerbit, {
            address: argv.address,
            machineLabel: argv.machine,
            replicate: argv.replicate,
        });
        await SERVED_COMMANDS[command](
            { fsHandle, peerbit },
            argv as never,
            consoleOutput
        );
    } finally {
        await stopPeerbitForCli(peerbit);
    }
};

/**
 * For a handler that opens the state directory: a mount running for it is
 * named on one line, with exit status 1, not with the help and a stack.
 */
const namingRunningMount =
    <A>(handler: (argv: A) => Promise<void>) =>
    async (argv: A) => {
        try {
            await handler(argv);
        } catch (error) {
            if (!(error instanceof MountRunningError)) throw error;
            console.error(chalk.red(error.message));
            process.exitCode = 1;
        }
    };

/** What the refusal of a boolean flag given a value adds, by option. */
const VALUED_BOOLEAN_HINTS = new Map([
    ["persist-on-exit", "set the wait with --persist-timeout-ms"],
]);

/** yargs-parser's negative number: an argument it can take as a value. */
const NEGATIVE_NUMBER = /^-([0-9]+(\.[0-9]+)?|\.[0-9]+)$/;

/**
 * The refusal of the first argument before `--` that gives a boolean option
 * a value: yargs reads any value but true or false as false, so
 * `conflicts --fail-if-any=1` turned its CI gate off. `booleans` maps each
 * boolean option of the command to the aliases yargs parsed for it.
 *
 * yargs also reads names that are not a spelling of the option as the
 * option, and keeps the value as given there. A <name> with a hyphen sets
 * the camelCase of <name> (--fail-If-any=false and --fail-If-any false set
 * failIfAny to "false", which reads as on): a spelling the option reaches
 * only that way takes no value at all, with = or as the next argument. A
 * dotted <name> sets the option its first segment names to an object, which
 * reads as on (--assume-complete.x=0 and --no-assume-complete.x both turn
 * the override on), so it is refused in every form. Nor does
 * --no-<option>=<value>, which yargs does not read as the option, take a
 * value. Where yargs takes the next argument as the value, the refusal
 * quotes it too.
 */
const valuedBooleanFlagRefusal = (
    args: readonly string[],
    booleans: ReadonlyMap<string, readonly string[]>
) => {
    const spellings = new Map<string, string>();
    for (const [option, aliases] of booleans) {
        for (const spelling of [option, ...aliases]) {
            spellings.set(spelling, option);
        }
    }
    const owner = (name: string) =>
        spellings.get(name) ??
        (name.includes("-")
            ? spellings.get(Parser.camelCase(name))
            : undefined);
    for (const [index, arg] of args.entries()) {
        if (arg === "--") break;
        const flag = /^--([^=]+)(=.*)?$/s.exec(arg);
        if (!flag) continue;
        const [, name, assignment] = flag;
        const [head, ...fields] = name.split(".");
        const negated = head.startsWith("no-");
        const option =
            owner(head) ?? (negated ? owner(head.slice(3)) : undefined);
        if (option === undefined) continue;
        // yargs takes the next argument as the value of a name that is not
        // a spelling of the option, unless the name is negated or the
        // argument starts with a hyphen and is not a negative number.
        const next = args[index + 1];
        const taken =
            assignment === undefined &&
            !negated &&
            next !== undefined &&
            (!next.startsWith("-") || NEGATIVE_NUMBER.test(next));
        if (fields.length === 0) {
            if (assignment === undefined) {
                // A spelling or a negation reads as a boolean, and so does
                // another name while yargs takes no value for it.
                if (negated || spellings.has(name) || !taken) continue;
            } else if (
                spellings.has(name) &&
                /^=(true|false)$/.test(assignment)
            ) {
                continue;
            }
        }
        const hint = VALUED_BOOLEAN_HINTS.get(option);
        const given = taken ? `${arg} ${next}` : arg;
        return `${given}: --${head} takes no value${hint ? `; ${hint}` : ""}`;
    }
    return undefined;
};

/**
 * Before validation, for the command being parsed: a refusal becomes the
 * parse error, which yargs reports as a usage error (the command's usage,
 * then the message; exit 1) before strict mode calls --no-<option>=<value>
 * an unknown argument.
 */
const refuseValuedBooleanFlags = (
    parser: yargs.Argv,
    args: readonly string[]
) => {
    // Not in @types/yargs: the options of the command being parsed.
    const { boolean } = (
        parser as unknown as { getOptions(): { boolean: string[] } }
    ).getOptions();
    const aliases = parser.parsed ? parser.parsed.aliases : {};
    const refusal = valuedBooleanFlagRefusal(
        args,
        new Map(boolean.map((option) => [option, aliases[option] ?? []]))
    );
    if (refusal === undefined) return;
    if (!parser.parsed) throw new Error(refusal);
    parser.parsed.error = new Error(refusal);
};

/**
 * peerbit-fs's parser for `args`, with every command and option. Parse it
 * without arguments: its boolean flag check reads `args`.
 */
export const createCliParser = (args: string[]) => {
    const parser = yargs(args);
    return parser
        .scriptName("peerbit-fs")
        .option("directory", {
            alias: "d",
            type: "string",
            description:
                "Peerbit state directory. Use an empty string for in-memory state.",
        })
        .option("machine", {
            type: "string",
            description: "Machine label stored on every signed file version.",
        })
        .option("peer", {
            type: "string",
            array: true,
            description:
                "Multiaddr of a peer to dial instead of joining the public bootstrap network. Repeatable. mount starts while it is down and redials it; other commands fail.",
        })
        .option("bootstrap", {
            type: "string",
            array: true,
            description:
                "Multiaddr of a bootstrap node to use instead of the public list, which is then not fetched. Repeatable. mount redials these.",
        })
        .option("replicate", {
            type: "boolean",
            default: true,
            description:
                "Help replicate remote data. Disable with --no-replicate.",
        })
        .command(
            "create",
            "create a new experimental shared filesystem",
            (command) =>
                command.option("auth", {
                    type: "boolean",
                    default: true,
                    description:
                        "Create with trusted-writer access control rooted at this peer identity. Disable with --no-auth.",
                }),
            namingRunningMount(async (argv) => {
                if (argv.replicate === false) {
                    throw new Error(
                        "create requires a full replica; --no-replicate is not allowed"
                    );
                }
                const directory = resolveDirectory(argv.directory);
                const peerbit = await createPeerbitForCli(directory, "create");
                try {
                    const fsHandle = await openCliFs(peerbit, {
                        machineLabel: argv.machine,
                        // A creator is the authoritative empty/full initial
                        // replica. Persist that continuity proof so the normal
                        // create -> mount flow in this same state directory is
                        // immediately writable even before any namespace row
                        // exists.
                        replicate: true,
                        rootKey: argv.auth
                            ? peerbit.identity.publicKey
                            : undefined,
                    });
                    // Opening as the creator published the signed
                    // zero-document genesis manifest, which a joiner's
                    // snapshot bootstrap discovery reads (nothing written
                    // yet). Joiners turn write-ready without it, by
                    // containing the creator.
                    const { encodePublicSignKey } = await loadSharedFsRuntime();
                    if (
                        !(await fsHandle.program.entries.index.get(
                            `bootstrap:${encodePublicSignKey(peerbit.identity.publicKey)}`,
                            { local: true, remote: false }
                        ))
                    ) {
                        throw new Error(
                            "create could not publish the genesis manifest that a joiner's snapshot bootstrap discovery reads"
                        );
                    }
                    console.log(fsHandle.address);
                } finally {
                    await stopPeerbitForCli(peerbit);
                }
            })
        )
        .command(
            "whoami",
            "print the local Peerbit writer public key",
            (command) => command,
            namingRunningMount(async (argv) => {
                const { encodePublicSignKey } = await loadSharedFsRuntime();
                const directory = resolveDirectory(argv.directory);
                const peerbit = await createPeerbitForCli(directory, "whoami");
                try {
                    console.log(
                        encodePublicSignKey(peerbit.identity.publicKey)
                    );
                } finally {
                    await stopPeerbitForCli(peerbit);
                }
            })
        )
        .command(
            "trust <address> <public-key>",
            "authorize a writer key on an access-controlled shared filesystem",
            (command) =>
                command
                    .positional("address", {
                        type: "string",
                        demandOption: true,
                    })
                    .positional("public-key", {
                        type: "string",
                        demandOption: true,
                        description:
                            "Base64 public key printed by peerbit-fs whoami.",
                    }),
            namingRunningMount((argv) => runServedCommand("trust", argv))
        )
        .command(
            "revoke <address> <public-key>",
            "revoke this identity's trust edge to a writer key",
            (command) =>
                command
                    .positional("address", {
                        type: "string",
                        demandOption: true,
                    })
                    .positional("public-key", {
                        type: "string",
                        demandOption: true,
                        description:
                            "Base64 public key printed by peerbit-fs whoami.",
                    }),
            namingRunningMount((argv) => runServedCommand("revoke", argv))
        )
        .command(
            "install-adapter",
            "download and install the prebuilt native mount adapter",
            (command) =>
                command
                    .option("prefix", {
                        type: "string",
                        description:
                            "Install directory; the adapter goes in its shared-fs-native-v<version> subdirectory. Defaults to ~/.peerbit/shared-fs/bin.",
                    })
                    .option("adapter-version", {
                        type: "string",
                        description:
                            "Adapter release version. Defaults to this CLI package version, the only release mount uses.",
                    })
                    .option("base-url", {
                        type: "string",
                        description:
                            "Release asset base URL override for mirrors or test builds.",
                    })
                    .option("force", {
                        type: "boolean",
                        default: false,
                        description:
                            "Reinstall even when the installed adapter already matches the requested release.",
                    })
                    .option("print-path", {
                        type: "boolean",
                        default: false,
                        description:
                            "Print the installed adapter path after resolving/installing.",
                    })
                    .option("if-needed", {
                        type: "boolean",
                        default: false,
                        hidden: true,
                    }),
            async (argv) => {
                const result = await installNativeAdapter({
                    installDir: argv.prefix,
                    version: argv.adapterVersion,
                    baseUrl: argv.baseUrl,
                    force: argv.force,
                    ifNeeded: argv.ifNeeded,
                });
                const cliTag = nativeAdapterReleaseTag(
                    await readCliPackageVersion()
                );
                if (result.tag !== cliTag) {
                    console.warn(
                        chalk.yellow(
                            `peerbit-fs mount will not use ${result.tag}: it only uses this CLI's own adapter release, ${cliTag}.`
                        )
                    );
                }
                if (argv.printPath) {
                    console.log(result.binaryPath);
                    return;
                }
                const message = describeNativeAdapterInstall(result);
                console.log(
                    result.installed
                        ? chalk.green(message)
                        : chalk.gray(message)
                );
            }
        )
        .command(
            "mount <address> <mountpoint>",
            "mount a writable shared filesystem using a full replica",
            (command) =>
                command
                    .positional("address", {
                        type: "string",
                        demandOption: true,
                    })
                    .positional("mountpoint", {
                        type: "string",
                        demandOption: true,
                    })
                    .option("native-adapter", {
                        type: "string",
                        description:
                            "External native adapter command. Can also be set with PEERBIT_SHARED_FS_NATIVE_ADAPTER. Bypasses the managed adapter's release pin and is not checked: use an adapter from this CLI's release (one from 0.13.15 or earlier mounts but fails every operation). A wrapper script should start the adapter with exec.",
                    })
                    .option("write-ready-timeout-ms", {
                        type: "number",
                        default: 120_000,
                        description:
                            "Fail the mount if a safe initial write view is not established within this time.",
                    })
                    .option("assume-complete", ASSUME_COMPLETE_OPTION)
                    .option("require-fresh", {
                        type: "boolean",
                        default: false,
                        description:
                            "On a warm reopen (a directory where this replica was already writable), keep the mount from becoming writable until this replica has compared its view with the peers of this filesystem it can see, within --write-ready-timeout-ms. Without it a warm reopen is writable at once from its own earlier proof, also offline, and checks in the background.",
                    })
                    .option("allow-partial-writes", {
                        type: "boolean",
                        default: false,
                        description:
                            "UNSAFE session-only recovery override: expose namespace writes without a proven settled full-replica view.",
                    })
                    .option("mount-profile", {
                        type: "string",
                        description:
                            "Diagnostic: write mounted-path timing records as NDJSON into this new or empty directory (node-daemon.ndjson, plus native-adapter.ndjson from a profiling-capable external adapter).",
                    })
                    .option("persist-on-exit", {
                        type: "boolean",
                        default: true,
                        description:
                            "At shutdown, wait for another replica to hold this mount's writes (see README).",
                    })
                    .option("persist-timeout-ms", {
                        type: "number",
                        default: 30_000,
                        description:
                            "Give up --persist-on-exit after this long (exit 75).",
                    }),
            namingRunningMount(async (argv) => {
                if (argv.replicate === false) {
                    throw new Error(
                        "mount requires a full replica; --no-replicate is not allowed for a writable mount"
                    );
                }
                // Checked here: yargs' conflicts() misfires on boolean
                // defaults.
                if (argv.assumeComplete && argv.allowPartialWrites) {
                    throw new Error(
                        "--assume-complete cannot be combined with --allow-partial-writes: the override never records a readiness proof, and assumeComplete() is refused under it."
                    );
                }
                if (argv.requireFresh && argv.allowPartialWrites) {
                    throw new Error(
                        "--require-fresh cannot be combined with --allow-partial-writes: the override is writable at once and never checks freshness."
                    );
                }
                if (argv.requireFresh && argv.assumeComplete) {
                    throw new Error(
                        "--require-fresh cannot be combined with --assume-complete: to write on a warm replica's own proof without comparing it with peers, mount without --require-fresh."
                    );
                }
                assertWriteReadyTimeout(argv.writeReadyTimeoutMs);
                assertWriteReadyTimeout(
                    argv.persistTimeoutMs,
                    "--persist-timeout-ms"
                );
                const mountProfileDirectory = resolveMountProfileDirectory(
                    argv.mountProfile
                );
                // The adapter refuses FUSE-T without macFUSE only when it
                // starts, after the write-ready wait. Refuse first, so no one
                // is sent to install an adapter this host cannot use.
                const { getNativeMountRefusal } = await loadSharedFsRuntime();
                const refusal = await getNativeMountRefusal();
                if (refusal) {
                    console.error(chalk.red(refusal));
                    process.exitCode = 1;
                    return;
                }
                // Refuse a missing or stale adapter before opening Peerbit.
                const externalAdapter = await resolveMountNativeAdapter(
                    argv.nativeAdapter
                );
                if (!externalAdapter) {
                    console.error(
                        chalk.red(
                            "No native mount adapter found. Run `peerbit-fs install-adapter`, or pass --native-adapter or set PEERBIT_SHARED_FS_NATIVE_ADAPTER."
                        )
                    );
                    printNativeRequirements(await readNativeStatus());
                    process.exitCode = 1;
                    return;
                }
                const {
                    createSharedFsIpcServer,
                    createSharedFsMountBackend,
                    openSharedFsMountProfileFile,
                } = await loadSharedFsRuntime();
                const directory = resolveDirectory(argv.directory);
                const peerbit = await createPeerbitForCli(directory, "mount");
                let control: MountControl | undefined;
                // What the control endpoint runs commands on, once open.
                let live: LiveFs | undefined;
                let ipc:
                    | Awaited<ReturnType<typeof createSharedFsIpcServer>>
                    | undefined;
                let mounted:
                    | Awaited<ReturnType<typeof mountExternalNativeAdapter>>
                    | undefined;
                let backend:
                    | ReturnType<typeof createSharedFsMountBackend>
                    | undefined;
                let profileWriter: SharedFsMountProfileWriter | undefined;
                let localOverlay: MountLocalOverlay | undefined;
                let fsHandle!: Awaited<ReturnType<typeof openCliFs>>;
                // Settles, reported, if the adapter exits on its own.
                let adapterExited: Promise<void> | undefined;
                // What a stop takes down: what the start set up so far.
                const session = () => ({
                    control,
                    mounted,
                    ipc,
                    backend,
                    localOverlay,
                    profileWriter,
                    stopPeerbit: () => stopPeerbitForCli(peerbit),
                });
                // Until waitForTermination below takes over, a shutdown
                // request exits at once and removes the control endpoint.
                const handOver = guardMountStart();
                try {
                    // Now that this process holds the state directory, so
                    // that a command for it names this mount from here on.
                    if (directory !== undefined) {
                        control = await startMountControl({
                            directory,
                            cliVersion: await readCliPackageVersion(),
                            handle: (request, print, signal, beginChange) =>
                                serveMountRequest(
                                    live,
                                    request,
                                    print,
                                    signal,
                                    beginChange
                                ),
                        });
                    }
                    const unreachable = await connectMountToNetwork(
                        peerbit,
                        argv
                    );
                    fsHandle = await openCliFs(peerbit, {
                        address: argv.address,
                        machineLabel: argv.machine,
                        replicate: true,
                        allowPartialWrites: argv.allowPartialWrites,
                        // A mount runs on: its warm reopen checks at once.
                        freshnessStart: "eager",
                        requireFreshOnReopen: argv.requireFresh,
                    }).catch((error) => {
                        throw mountOpenError(argv.address, unreachable, error);
                    });
                    live = { fsHandle, peerbit };
                    // A fresh address-open can serve bootstrap-overlay reads
                    // before its namespace is safe to mutate. Do not expose a
                    // writable OS mount until the full-replica readiness fence
                    // has settled (warm reopens resolve immediately). A
                    // timeout names the readiness reason and fitting advice,
                    // or, with --assume-complete, makes this view writable.
                    const ready = await awaitCliWriteReady(fsHandle, {
                        timeoutMs: argv.writeReadyTimeoutMs,
                        subject:
                            "mount did not establish a safe initial write view",
                        note: argv.requireFresh
                            ? " --require-fresh: this warm replica waits until it has compared its view with a peer of this filesystem; mount without it to write on its own earlier proof."
                            : " --allow-partial-writes is only a session-scoped, data-conflict-risk recovery bypass.",
                        offersAssumeComplete: !argv.requireFresh,
                        assumeComplete: argv.assumeComplete,
                    });
                    console.log(writeReadinessLine(ready));
                    const freshness = freshnessLine(ready);
                    if (freshness) console.log(freshness);
                    let nativeProfileFile: string | undefined;
                    if (mountProfileDirectory) {
                        const profileFiles = await openMountProfileFiles(
                            mountProfileDirectory,
                            openSharedFsMountProfileFile
                        );
                        profileWriter = profileFiles.writer;
                        nativeProfileFile = profileFiles.nativeAdapterFile;
                        console.log(
                            `Mount profile directory: ${mountProfileDirectory}`
                        );
                    }
                    const profile = profileWriter?.sink;
                    // node_modules (the sealed names) stays on this machine.
                    localOverlay = await openMountLocalOverlayForCli(
                        await loadSharedFsRuntime(),
                        {
                            stateDirectory: directory,
                            address: fsHandle.address,
                            sealedNames: fsHandle.program.sealedIgnoredNames,
                        }
                    );
                    for (const line of await localOverlayLines(
                        localOverlay,
                        fsHandle
                    )) {
                        console.log(line);
                    }
                    backend = createSharedFsMountBackend(fsHandle, {
                        profile,
                        localOverlay: localOverlay.overlay,
                    });
                    const mountpoint = normalizeNativeMountpoint(
                        String(argv.mountpoint)
                    );
                    ipc = await createSharedFsIpcServer(backend, undefined, {
                        profile,
                    });
                    mounted = await mountExternalNativeAdapter(
                        externalAdapter.command,
                        ipc,
                        mountpoint,
                        nativeProfileFile === undefined
                            ? {}
                            : { profileFile: nativeProfileFile }
                    );
                    adapterExited = mounted.exited.then((exit) =>
                        reportAdapterExit(exit)
                    );
                    console.log(
                        chalk.green(
                            `Mounted ${fsHandle.address} at ${mounted.mountpoint}`
                        )
                    );
                    console.log(`IPC endpoint: ${ipc.endpoint}`);
                    if (control?.endpoint !== undefined) {
                        console.log(`Control endpoint: ${control.endpoint}`);
                    } else if (control) {
                        console.warn(
                            chalk.yellow(
                                `No control endpoint (${control.failure}): peerbit-fs commands for ${directory} do not reach this mount, and say that it runs.`
                            )
                        );
                    }
                    const gcSchedule = fsHandle.gcStatus();
                    console.log(
                        gcSchedule.scheduled
                            ? `gc schedule: on${gcSchedule.nextRunAtMs ? ` (first run in ~${Math.max(0, Math.round((gcSchedule.nextRunAtMs - Date.now()) / 60000))}m)` : ""}`
                            : "gc schedule: off"
                    );
                } catch (error) {
                    await stopMountSession(session(), { ignoreErrors: true });
                    handOver();
                    throw error;
                }
                // An adapter that exits on its own ends the mount through the
                // same stop as a shutdown request: drain, persist-on-exit and
                // Peerbit's stop still run.
                await exitAfterStop(
                    handOver(() =>
                        waitForTermination(
                            (shutdown) =>
                                stopMountSession({
                                    ...session(),
                                    persist: () =>
                                        persistOnExit(fsHandle, argv, shutdown),
                                }),
                            process,
                            process.stdin,
                            adapterExited
                        )
                    )
                );
            })
        )
        .command(
            "status [address]",
            "show local adapter requirements and optional filesystem status",
            (command) =>
                command
                    .positional("address", {
                        type: "string",
                    })
                    .option("json", {
                        type: "boolean",
                        default: false,
                        description: "Print one machine-readable JSON object.",
                    })
                    .option("include-conflicts", {
                        type: "boolean",
                        default: false,
                        description:
                            "Run whole-store content and naming conflict scans and include their results.",
                    }),
            namingRunningMount(async (argv) => {
                const nativeMount = await readNativeStatus();
                if (!argv.address) {
                    if (argv.json) {
                        printJson({ nativeMount, filesystem: null });
                    } else {
                        printNativeRequirements(nativeMount);
                    }
                    return;
                }
                if (!argv.json) {
                    printNativeRequirements(nativeMount);
                }
                await runServedCommand("status", {
                    ...argv,
                    address: argv.address,
                    nativeMount,
                });
            })
        )
        .command(
            "conflicts <address>",
            "list visible conflict versions",
            (command) =>
                command
                    .positional("address", {
                        type: "string",
                        demandOption: true,
                    })
                    .option("path", {
                        type: "string",
                        description:
                            "Limit results to an exact file or path prefix.",
                    })
                    .option("json", {
                        type: "boolean",
                        default: false,
                        description: "Print machine-readable JSON.",
                    })
                    .option("fail-if-any", {
                        type: "boolean",
                        default: false,
                        description: `Exit with status ${CONFLICTS_FOUND_EXIT_CODE} when any content or naming conflict exists, ${CONFLICTS_UNVERIFIED_EXIT_CODE} when none in a view not verified complete, 0 when none (a CI gate).`,
                    })
                    .option("allow-unverified", {
                        type: "boolean",
                        default: false,
                        description: `With --fail-if-any, exit 0 instead of ${CONFLICTS_UNVERIFIED_EXIT_CODE} when no conflict is found in a view not verified complete.`,
                    }),
            namingRunningMount((argv) => runServedCommand("conflicts", argv))
        )
        .command(
            "naming-conflicts <address>",
            "list visible namespace conflicts and their actionable node ids",
            (command) =>
                command
                    .positional("address", {
                        type: "string",
                        demandOption: true,
                    })
                    .option("path", {
                        type: "string",
                        description: "Limit results to a path prefix.",
                    })
                    .option("json", {
                        type: "boolean",
                        default: false,
                        description: "Print machine-readable JSON.",
                    }),
            namingRunningMount((argv) =>
                runServedCommand("naming-conflicts", argv)
            )
        )
        .command(
            "resolve-conflict <address> <path> <version-id>",
            "publish a selected content version over the currently visible conflict heads",
            (command) =>
                command
                    .positional("address", {
                        type: "string",
                        demandOption: true,
                    })
                    .positional("path", {
                        type: "string",
                        demandOption: true,
                    })
                    .positional("version-id", {
                        type: "string",
                        demandOption: true,
                    })
                    .option("write-ready-timeout-ms", {
                        type: "number",
                        default: 120_000,
                        description:
                            "Fail if a safe write view is not established within this time.",
                    })
                    .option("assume-complete", ASSUME_COMPLETE_OPTION)
                    .option("json", {
                        type: "boolean",
                        default: false,
                        description: "Print machine-readable JSON.",
                    }),
            namingRunningMount(async (argv) => {
                assertResolutionReplica("resolve-conflict", argv.replicate);
                assertWriteReadyTimeout(argv.writeReadyTimeoutMs);
                await runServedCommand("resolve-conflict", argv);
            })
        )
        .command(
            "resolve-naming-conflict <address> <node-id> <action>",
            "apply an explicit keep, restore, delete, move, or merge-directory action to a visible naming conflict",
            (command) =>
                command
                    .positional("address", {
                        type: "string",
                        demandOption: true,
                    })
                    .positional("node-id", {
                        type: "string",
                        demandOption: true,
                    })
                    .positional("action", {
                        type: "string",
                        choices: [
                            "keep",
                            "restore",
                            "delete",
                            "move",
                            "merge-directory",
                        ],
                        demandOption: true,
                    })
                    .option("to", {
                        type: "string",
                        description:
                            "Destination path; required only for the move action.",
                    })
                    .option("write-ready-timeout-ms", {
                        type: "number",
                        default: 120_000,
                        description:
                            "Fail if a safe write view is not established within this time.",
                    })
                    .option("assume-complete", ASSUME_COMPLETE_OPTION)
                    .option("json", {
                        type: "boolean",
                        default: false,
                        description: "Print machine-readable JSON.",
                    }),
            namingRunningMount(async (argv) => {
                // Checked before anything opens; the command runs it again.
                await namingActionFromCli(argv.action, argv.to);
                assertResolutionReplica(
                    "resolve-naming-conflict",
                    argv.replicate
                );
                assertWriteReadyTimeout(argv.writeReadyTimeoutMs);
                await runServedCommand("resolve-naming-conflict", argv);
            })
        )
        .command(
            "benchmark [address]",
            "run a baseline large-file and many-small-files workload",
            (command) =>
                command
                    .positional("address", {
                        type: "string",
                    })
                    .option("large-size", {
                        type: "number",
                        default: 16 * 1024 * 1024,
                        description: "Large file size in bytes.",
                    })
                    .option("small-files", {
                        type: "number",
                        default: 200,
                        description: "Number of small files to write and read.",
                    })
                    .option("small-size", {
                        type: "number",
                        default: 1024,
                        description: "Small file size in bytes.",
                    })
                    .option("root", {
                        type: "string",
                        description:
                            "Benchmark root path inside the shared filesystem.",
                    })
                    .option("seed", {
                        type: "string",
                        description:
                            "Corpus seed to reproduce the exact benchmark bytes.",
                    })
                    .option("cleanup", {
                        type: "boolean",
                        default: false,
                        description:
                            "Delete benchmark files after metrics are collected.",
                    })
                    .option("json", {
                        type: "boolean",
                        default: false,
                        description: "Print machine-readable JSON.",
                    }),
            namingRunningMount(async (argv) => {
                const directory = resolveDirectory(argv.directory);
                const peerbit = await createPeerbitForCli(
                    directory,
                    "benchmark"
                );
                try {
                    if (argv.address) {
                        await connectToNetwork(peerbit, argv, {
                            publicNetwork: argv.replicate !== false,
                        });
                    }
                    const fsHandle = await openCliFs(peerbit, {
                        address: argv.address,
                        machineLabel: argv.machine,
                        replicate: argv.replicate,
                    });
                    const { runSharedFsBenchmark } =
                        await loadSharedFsRuntime();
                    const result = await runSharedFsBenchmark(fsHandle, {
                        root: argv.root,
                        seed: argv.seed,
                        largeFileSize: argv.largeSize,
                        smallFileCount: argv.smallFiles,
                        smallFileSize: argv.smallSize,
                        cleanup: argv.cleanup,
                    });
                    if (argv.json) {
                        console.log(JSON.stringify(result, null, 2));
                    } else {
                        printBenchmarkResult(result);
                    }
                } finally {
                    await stopPeerbitForCli(peerbit);
                }
            })
        )
        .command(
            "prepare-disposal <address>",
            "persist the current recoverable head closure on remote replicas before disposing this machine",
            (command) =>
                command
                    .positional("address", {
                        type: "string",
                        demandOption: true,
                    })
                    .option("min-acks", {
                        type: "number",
                        default: 1,
                        description:
                            "Distinct capable remote leaders required for every fenced entry.",
                    })
                    .option("timeout-ms", {
                        type: "number",
                        description:
                            "Overall disposal-barrier deadline in milliseconds.",
                    })
                    .option("json", {
                        type: "boolean",
                        default: false,
                        description: "Print machine-readable JSON.",
                    }),
            namingRunningMount(async (argv) => {
                if (argv.replicate === false) {
                    throw new Error(
                        "prepare-disposal requires a full replica; --no-replicate is not allowed."
                    );
                }
                const result = await (async () => {
                    const directory = resolveDirectory(argv.directory);
                    const peerbit = await createPeerbitForCli(
                        directory,
                        "prepare-disposal"
                    );
                    let preparation:
                        | { ok: true; value: PrepareForDisposalResult }
                        | { ok: false; reason: unknown };
                    try {
                        await connectToNetwork(peerbit, argv);
                        const fsHandle = await openCliFs(peerbit, {
                            address: argv.address,
                            machineLabel: argv.machine,
                            replicate: true,
                            gc: false,
                        });
                        preparation = {
                            ok: true,
                            value: await fsHandle.prepareForDisposal({
                                minAcks: argv.minAcks,
                                timeout: argv.timeoutMs,
                            }),
                        };
                    } catch (reason) {
                        preparation = { ok: false, reason };
                    }
                    // Unlike ordinary read/write commands, disposal must fail
                    // closed: shutdown failure prevents a success report too.
                    try {
                        await peerbit.stop();
                    } catch (shutdownFailure) {
                        if (preparation.ok) throw shutdownFailure;
                        // Preserve both original failures, including falsy
                        // rejections, instead of replacing receipt evidence.
                        const failures = [preparation.reason, shutdownFailure];
                        const messages = failures.map((failure) => {
                            try {
                                return String(
                                    failure instanceof Error
                                        ? failure.message
                                        : failure
                                );
                            } catch {
                                return "unprintable rejection";
                            }
                        });
                        throw new AggregateError(
                            failures,
                            `Disposal preparation failed: ${messages[0]}; peer shutdown also failed: ${messages[1]}; keep the source machine.`,
                            { cause: preparation.reason }
                        );
                    }
                    if (!preparation.ok) throw preparation.reason;
                    return preparation.value;
                })();
                if (argv.json) {
                    console.log(JSON.stringify(result, null, 2));
                } else {
                    printPrepareForDisposalResult(result);
                }
            })
        )
        .command(
            "gc <address>",
            "reclaim storage: retire old versions, compact naming history, delete unreferenced chunks",
            (command) =>
                command
                    .positional("address", {
                        type: "string",
                        demandOption: true,
                    })
                    .option("keep-versions", {
                        type: "number",
                        description: "Newest versions always kept per file.",
                    })
                    .option("retention-days", {
                        type: "number",
                        description:
                            "Versions younger than this are always kept.",
                    })
                    .option("grace-days", {
                        type: "number",
                        description:
                            "Nothing is retired unless superseded for this long.",
                    })
                    .option("chunk-grace-hours", {
                        type: "number",
                        description:
                            "Unreferenced chunks must be at least this old.",
                    })
                    .option("naming-grace-days", {
                        type: "number",
                        description:
                            "Naming history compacts only when settled this long.",
                    })
                    .option("settle-seconds", {
                        type: "number",
                        description:
                            "Settle wait before re-validating the plan.",
                    })
                    .option("min-orphan-span-minutes", {
                        type: "number",
                        description:
                            "Span between recording and executing chunk/purge candidates.",
                    })
                    .option("scope", {
                        type: "string",
                        description:
                            "Restrict version/naming retirement to this path prefix.",
                    })
                    .option("immediate-sweep", {
                        type: "boolean",
                        default: false,
                        description:
                            "Collapse the two-run safety barrier. Only when this replica is known warm.",
                    })
                    .option("dry-run", {
                        type: "boolean",
                        default: false,
                        description:
                            "Plan and report without deleting anything.",
                    })
                    .option("json", {
                        type: "boolean",
                        default: false,
                        description: "Print machine-readable JSON.",
                    }),
            namingRunningMount(async (argv) => {
                if (argv.replicate === false) {
                    console.error(
                        chalk.red(
                            "gc requires a full replica; --no-replicate is not allowed."
                        )
                    );
                    process.exitCode = 1;
                    return;
                }
                await runServedCommand("gc", argv);
            })
        )
        .command(
            "snapshot <address>",
            "materialize and publish a cold-start snapshot from a fully synced replica",
            (command) =>
                command
                    .positional("address", {
                        type: "string",
                        demandOption: true,
                    })
                    .option("write-ready-timeout-ms", {
                        type: "number",
                        default: 120_000,
                        description:
                            "Fail if this replica has not proven its view within this time.",
                    })
                    .option("json", {
                        type: "boolean",
                        default: false,
                        description: "Print machine-readable JSON.",
                    }),
            namingRunningMount(async (argv) => {
                if (argv.replicate === false) {
                    console.error(
                        chalk.red(
                            "snapshot requires a full replica; --no-replicate is not allowed."
                        )
                    );
                    process.exitCode = 1;
                    return;
                }
                assertWriteReadyTimeout(argv.writeReadyTimeoutMs);
                const directory = resolveDirectory(argv.directory);
                const peerbit = await createPeerbitForCli(
                    directory,
                    "snapshot"
                );
                try {
                    await connectToNetwork(peerbit, argv);
                    const fsHandle = await openCliFs(peerbit, {
                        address: argv.address,
                        machineLabel: argv.machine,
                        replicate: true,
                    });
                    // Write readiness is the proof that this replica holds
                    // every row of every peer it can see (a fresh open) or
                    // was writable here before (a warm reopen);
                    // snapshotWrite() refuses without it. A join's proof
                    // also ends an unverified posture. Then wait for the
                    // snapshot bootstrap to settle: snapshotWrite() also
                    // refuses an unverified phase. No --assume-complete: a
                    // snapshot from an assumed view would outrank complete
                    // ones.
                    await awaitCliWriteReady(fsHandle, {
                        timeoutMs: argv.writeReadyTimeoutMs,
                        subject:
                            "snapshot did not establish a proven write view",
                        offersAssumeComplete: false,
                        assumeComplete: false,
                    });
                    await fsHandle.awaitBootstrapConverged();
                    if ((await fsHandle.list("/")).length === 0) {
                        console.error(
                            chalk.red(
                                "refusing to publish a snapshot of an empty tree — is the network reachable?"
                            )
                        );
                        process.exitCode = 1;
                        return;
                    }
                    const result = await fsHandle.snapshotWrite();
                    if (argv.json) {
                        console.log(
                            JSON.stringify(
                                result,
                                (key, value) =>
                                    typeof value === "bigint"
                                        ? value.toString()
                                        : value,
                                2
                            )
                        );
                    } else {
                        console.log(chalk.bold("snapshot published"));
                        console.log(`manifest:  ${result.manifestId}`);
                        console.log(`sequence:  ${result.snapshotSeq}`);
                        console.log(
                            `contents:  ${result.docs} documents over ${result.nodes} nodes in ${result.segments} segments (${result.bytes} bytes)`
                        );
                    }
                } finally {
                    await stopPeerbitForCli(peerbit);
                }
            })
        )
        .command(
            "unmount <mountpoint>",
            "detach a native mountpoint; the mount process serving it then stops",
            (command) =>
                command.positional("mountpoint", {
                    type: "string",
                    demandOption: true,
                }),
            async (argv) => {
                const { unmountNativeMountpoint } = await loadSharedFsRuntime();
                await unmountNativeMountpoint(
                    normalizeNativeMountpoint(String(argv.mountpoint))
                );
                console.log(chalk.green(`Unmounted ${argv.mountpoint}`));
                console.log(
                    chalk.yellow(
                        "The peerbit-fs mount process serving it stops as on Ctrl-C; wait for it to exit before opening its state directory."
                    )
                );
            }
        )
        .demandCommand(1)
        .strict()
        .middleware(() => refuseValuedBooleanFlags(parser, args), true)
        .help();
};

export const runCli = async (args = hideBin(process.argv)) => {
    installPeerbitRejectionGuard();
    await createCliParser(args).parseAsync();
};
