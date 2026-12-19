# @peerbit/shared-fs

## 0.20.1

### Patch Changes

- 2815895: Limit concurrent local index lookups during write readiness checks to reduce memory use when joining a busy workspace.
- 0788372: Make persistLocalWrites reject a pending version with a missing chunk and require a new receipt if the chunk is replaced during delivery. Overlapping calls on one instance now reject with EINVAL so a weaker wait cannot drain a stronger one.
- 13db170: Check local chunk and version references without loading their payloads during garbage collection and recovery. An incomplete index read stops the check before a chunk can be treated as unreferenced.
- 5bac855: Recheck the file name and parent directories when a new save arrives during persistLocalWrites. This includes saves after another writer moves the file.
- ce79505: The CLI now asks you to verify offline recovery before deleting the source. Clarify that safeToDispose reports per-entry persistence. The JSON result is unchanged.

## 0.20.0

### Minor Changes

- 8c0fe7e: A mount can keep sealed and ignored paths on its own machine.
  `openMountLocalOverlay({ directory, address, sealedNames })` opens a local
  directory and `createSharedFsMountBackend(target, { localOverlay })` serves
  from it every path at or below a sealed name (such as `node_modules`) or, with
  an ignore-aware target, an ignored boundary: files, directories and symlinks
  with ordinary POSIX behaviour, including permission bits, times, truncate,
  renames inside it, unlink and rmdir. Nothing there is written to the shared
  log or the block store, waited for by `persistLocalWrites()` or shown in
  conflicts, and it is kept across remounts of the same directory. A shared
  entry with such a name is hidden in the mount (it stays in the store and
  keeps its directory from being removed there), a rename between local and
  shared paths fails with `EXDEV`, and a shared directory holding local entries
  cannot be removed or replaced (`ENOTEMPTY`).
  The mount backend gains the error codes `EXDEV`, `ENOSPC`, `EPERM` and
  `EDQUOT`: a rename across an ignore boundary now fails with `EXDEV` instead
  of `EACCES`, and a full or over-quota disk under the store reports `ENOSPC`
  or `EDQUOT` instead of `EIO` (told from the store's error, on Windows in
  English only). Without `localOverlay` a mount is otherwise unchanged. No wire
  or shared storage format changes.

### Patch Changes

- 1beaab2: The README now says that `peerbit-fs unmount` stops the `peerbit-fs mount`
  process serving the mountpoint, as Ctrl-C does, from this release of
  `@peerbit/shared-fs-cli` on.

## 0.19.0

### Minor Changes

- cea4460: A native mount now shows every conflict under `/.peerbit-conflicts`, naming
  conflicts included, as read-only files and directories that ordinary tools can
  read and copy. Before, it showed content conflicts only, as
  `/.peerbit-conflicts/<encoded path>/<version id>`: a version id holds `:`,
  which no Windows name can, and an encoded path could pass 255 bytes.
    - The tree is flat, one entry per hidden version or node, named
      `<kind> <path> <writer> <time> <hash>[.<ext>]` (see the README's
      "Conflicts"). `content` entries are the distinct contents among the heads
      of a file in conflict and `delete-vs-edit` entries the contents a delete
      did not see; `duplicate-name` entries are shadowed claimants, `multi-head`
      entries nodes whose concurrent renames disagree, and `unreachable` entries
      the top-most nodes whose parents no longer reach `/`, a directory browsable
      with its files. Names are valid on Windows, macOS and Linux, at most 160
      bytes and distinct ignoring case. A `content` or `delete-vs-edit` entry is
      named for its file and bytes, so a `chmod`, `touch` or recorded copy that
      keeps the bytes keeps its name; its writer and time can still move to an
      older save of those bytes that arrives late, or to a newer one once GC
      retires it.
    - Every write there fails with `EROFS`: create, `mkdir`, open for writing,
      truncate, `setattr`, `symlink`, `unlink`, `rmdir`, and rename into, out of or
      within the tree, also before the mount is write-ready, where some failed
      with `EAGAIN`. As everywhere in a mount, `chown`, an atime-only `touch -a`
      and, on Windows, `chmod` succeed and change nothing.
    - `/` no longer lists `.peerbit-conflicts`; it is reachable by name, so git,
      backup tools and indexers do not walk hidden versions. Listing the tree
      scans every conflict, about 1 s per 10k files, the first time after a
      change that may alter it; any create, delete or rename counts. Looking up
      one entry checks that entry alone, a name no entry can have fails with
      `ENOENT` at once, and only a mount's first lookup or a well-formed name
      the last scan did not hold scans. Listing `/` or looking up the tree
      itself scans nothing.
    - Artifact-ignore rules apply in the tree as in `/`: `IgnoreAwareFs` leaves
      out conflicts on ignored paths and lists a hidden directory's children as
      `list()` does.
    - `SharedFileSystem` and `SharedFsHandle` gain `nodeForMount()`,
      `listNodeForMount()`, `childForMount()` and `readNodeVersionForMount()`,
      which reach a node wherever, or whether, it is named; `nodeForMount()`
      returns it as the tree shows it (`SharedFsMountNode`).
      `SharedFsMountBackendTarget` gains them and `namingConflicts()` as optional
      members; a target without them shows content conflicts only. An
      `unreachable` naming conflict carries the node's `parentId`, and the
      namespace feed sets `versionForkOrMerge` when a version lands on a node
      whose name is deleted or not yet known (a delete-vs-edit).
      `conflictEntryNames()` builds the entry names and `conflictEntryNameHash()`
      reads an entry name's hash back; `encodeConflictPathName()` and
      `decodeConflictPathName()` are removed.

    The stored format and the wire are unchanged. The new layout replaces the old
    one without a compatibility window, a break allowed because shared-fs has no
    production users.

- 966915c: `persistLocalWrites({ minAcks = 1, timeout, signal })` awaits remote receipts
  for every entry this replica wrote since it opened (its naming events,
  versions and changeset manifests, and the chunks those versions reference)
  and for the naming heads of their nodes and of every directory above them,
  an earlier session's included, on `prepareForDisposal`'s receipt path. It runs until none is left,
  so entries written while it runs are fenced too. Unlike that whole-store
  fence, other writers' arrivals do not fail it, an entry deleted or put again
  under it (GC, a chunk re-linked or written again) starts it over, and an entry
  acknowledged once is not sent again (a naming head a later write resolves
  through is). With a timeout it waits for a replica to join until the
  deadline. It fails with `PersistLocalWritesError`, whose `unacknowledged`
  lists ids and paths. `pendingLocalWrites()` reports what is left and whether
  another replica joined in this session. The mount backend gains `drain()`,
  which releases every open descriptor as a close would. The ledger is in
  memory: the files of an earlier session that crashed are not covered. The
  snapshot manifest is maintenance and is not fenced.
- 18125fd: FUSE-T no longer counts as a macOS mount runtime. On a Mac with FUSE-T but
  not macFUSE, `getNativeMountSupport()` now reports native mounts as
  unavailable, with `macFUSE` missing and a note that FUSE-T is not supported,
  how to install macFUSE and which libraries it checked; before, it reported
  them as available and noted that mounts would use FUSE-T. The new
  `getNativeMountRefusal()` returns that note on such a Mac and `undefined`
  everywhere else, so a caller can refuse before it opens a filesystem; the
  native adapter refuses there with the same text. Shared-fs does not support
  FUSE-T: it is licensed for non-commercial use only, and shared-fs CI does not
  test it. A Mac with macFUSE, with or without FUSE-T, is unchanged. No wire or
  storage format changes.

## 0.18.0

### Minor Changes

- 11a32ab: A warm replica's freshness check now also compares with the peers that show up
  after it turned fresh (M2 PR-5a), so replicas reopened at the same moment no
  longer stay fresh without having compared with each other. As for a join, a
  peer known only by its replicator row, with no sign of life, such as a replica
  that is still opening, is asked once and stops counting if it does not answer;
  `bootstrapStatus().freshness.unconfirmed` now lists such peers.
    - Once fresh, the check rests: it asks nothing and arms no timer, but keeps
      listening. A sign of life from a peer that never answered it (its readiness
      subscription, any readiness message or a replication announcement) has that
      peer asked. So do the first readiness message of a peer it has not met, such
      as a replica reopened after it, and the return of a peer that left before
      answering, if it showed life since it was last asked. The state is then
      `checking`, and the replica tells peers of this release `warm` instead of
      `warm-fresh`, until that peer is contained, gone or excluded; then it is
      `fresh` again, with `freshness:change` at each change and the `WARM_FRESH`
      notices sent again. In an access-controlled store, a removal from the trust
      set has the contained peers asked again the same way.
    - At rest, a peer that answered (a header, `BUSY` or a refusal) is not asked
      again; one that left with a gap is asked again if it is back when the check
      next runs, unless it closed its store. A peer that never showed a sign of
      life costs no request at rest, however its route moves. A subscription
      relayed for a dead peer that never answered, whose route lingers, counts as
      a sign of life, as while the check runs, and keeps the state at `checking`
      until that route goes.
    - Under `writeReadiness.requireFreshOnReopen` the first `fresh` still releases
      the write gate; a later return to `checking` changes the label only, and the
      replica stays writable.
    - `freshness.ms` is the time from the end of the open to the latest `fresh`.
      The bootstrap telemetry's `freshness` event gains an `unconfirmed` count, and
      `peerbit-fs status --json` shows `unconfirmed` with the rest of `freshness`.

- 7aaac2d: Every replica now refuses rows outside fixed limits, at ingest (local writes,
  replication, repair) and when it installs a snapshot segment, so one buggy or
  hostile writer can no longer publish them. Before, ingest checked only that
  `causalDepth` was at least 1, so a row at 2^64-1 won its file or name for
  good: no write could follow it, since a child's depth no longer fits in a
  u64. A chunk list, a parent list and a name had no bound.
    - A name is at most 255 bytes of UTF-8 (`MAX_NAME_BYTES`) and holds no `\`,
      NUL, other control character (U+0001-U+001F, U+007F) or lone surrogate,
      besides the rules before (not empty, `.` or `..`, no `/`). Every library
      path reads `\` as `/`, so no write could reach such a name. `writeFile`,
      `writeBatch`, `mkdir`, `rename`, `resolveNamingConflict` (`move`) and the
      mount backend's create, `mkdir`, `rename` and `symlink` fail before writing
      anything, with the new code `ENAMETOOLONG` (too long) or with `EINVAL`.
      The mount backend no longer reads a `\` in a Linux or macOS name as a
      separator: creating such a name, or renaming from or to one, fails with
      `EINVAL`, and other calls on it with `ENOENT`, where `x\y` used to reach
      `x/y`.
    - `chunkSize` is an integer from 1 to 4 MiB (`MAX_FILE_CHUNK_SIZE`), else
      `EINVAL`. A version lists at most 65,536 chunks (`MAX_FILE_VERSION_CHUNKS`,
      repeats included, so a sparse file of repeated zero chunks fits) and 8,000
      distinct ones, and exactly as many as some chunk size up to 4 MiB gives its
      size. A write that needs more chunks fails with the new code `EFBIG`, and
      one with more distinct chunks with `EINVAL` as before (about 3.9 GiB of
      distinct bytes at the default chunk size); the mount backend refuses to
      grow a file past 65,536 default chunks (32 GiB) with `EFBIG`. A read sums
      and hashes a version's chunks before assembling them, so a version whose
      chunks do not match its size or hash fails with `EIO` without being
      allocated.
    - A version or naming event lists at most 8,000 parents. A longer list used to
      fail in the indexer after its log append (more than 8,191 parents), so a
      flood of concurrent heads blocked every write to a file with a raw SQLite
      error, and a write reported as failed could show after a reopen. A write
      over more than 8,000 content heads now supersedes the 8,000 best-ranked and
      still shows; later writes supersede the rest (a conflict until then, where
      their bytes differ).
    - `causalDepth` is at most 2^53-1 (`MAX_CAUSAL_DEPTH`). Writers saturate
      there, so a child of a row at the cap keeps the cap, still supersedes its
      parent, and ties with concurrent heads on depth, which then order as at
      any equal depth (for names, a head that keeps the node beats a removal;
      then the smaller id wins). A depth is still the writer's claim: a row at
      the cap outranks concurrent edits until a write follows it.

    This tightens the format without a migration: releases before it accept rows
    newer ones refuse, so in a mixed fleet older peers can hold such rows; newer
    peers refuse them, still become write-ready and keep syncing everything else.
    A snapshot segment holding one fails the joiner's bootstrap. Rows a store
    accepted before upgrading stay in it. A file or directory whose name breaks
    the new rules can be read and renamed, but writing, removing or keeping it
    under that name fails with `EINVAL` or `ENAMETOOLONG`: rename it first (by
    node id, with `resolveNamingConflict`, when its name holds `\`). Newer peers
    refuse an older peer's removal of such a node. Chunk sizes between 4 MiB and
    the 5 MB document cap, which earlier releases accepted, are now refused.

- 0c066da: A warm reopen now checks whether it is still fresh (M2 freshness, labels only).
  At the end of a warm full-replica open, the replica runs the join's readiness
  exchange with every peer of the filesystem it can see, with no write-readiness
  decision: it is fresh once every visible peer is contained, gone or excluded,
  at least one is contained and, with access control, the trust rules hold. No
  qualified donor is needed, so two warm replicas reopened together check each
  other; a peer that left before answering is recorded in `freshness.gaps`, as a
  join records it. The check runs once per open, arms no timer and asks nothing
  again once it held; only the state file's `hlcProved` hint is updated. The warm
  replica stays writable throughout: no joiner's decision changes, and `warm`
  still qualifies a donor.
    - `bootstrapStatus().freshness` (`FreshnessStatus`, `FreshnessState`) reports
      the check on a warm full-replica open, and `freshness:change` is dispatched
      on `fs.program.events` at each state change. The bootstrap telemetry gains a
      `freshness` event with the state, the peer counts, `ms` and the requests the
      check sent. `bootstrapStatus().readiness` stays undefined on a warm reopen.
    - New option `writeReadiness: { requireFreshOnReopen: true }`: a warm reopen
      stays write-gated (`EAGAIN`, resurrection guard armed) until its check holds,
      then turns writable with the source and proof its state file already holds,
      and dispatches `write:ready`. Offline it stays gated, and so it does while a
      visible peer stays silent or answered `BUSY` with no message or capacity
      notice since (a refusal on a fault of that peer's own readiness state);
      `assumeComplete()` releases it as `operator`. It is refused with
      `allowPartialWrites`.
    - Once fresh, a replica tells askers of this release `warm-fresh` instead of
      `warm` and sends each peer it exchanged requests with a `WARM_FRESH` notice.
      A joiner now advertises readiness caps bit 0 (`CAP_FRESHNESS`) in its OPEN
      and counts a `warm-fresh` donor as qualified, as it counts `warm`. No wire
      layout, store salt or format tag changes: 0.17.x already decodes the bit, the
      source and the notice reason.

    A mixed 0.17.x / this-release pair behaves as before. A 0.17.x joiner never sets
    the bit, so a warm donor of this release answers it `warm`, which it qualifies,
    and labels its notices to it `warm` as well: a 0.17.x joiner that met a
    `requireFreshOnReopen` replica while it was gated qualifies it on the notice of
    its flip, and a `WARM_FRESH` notice changes none of its records.
    A joiner of this release still qualifies a 0.17.x warm donor through `warm`. A
    0.17.x warm replica runs no check and never reports `warm-fresh`; a warm replica
    of this release checks against it like any other peer, and a 0.17.x joiner
    answers that check as it answers a join.

### Patch Changes

- ddea63e: A native mount no longer drops what was written through an open file when
  another machine renames, replaces or deletes that file before the bytes are
  saved. The mount discarded the buffered bytes of such a descriptor while
  `flush`, `fsync` and close reported success, or failed the save with `EAGAIN`
  and closed the descriptor. Now the save goes to the same file node: after a
  rename the bytes land at the file's new path, and after a delete or replace
  the delete stays visible and the save is a `delete-vs-edit` naming conflict,
  as for `writeFile`. A naming-conflict `move` brings it back (and lists both
  versions as a content conflict if the other side had also edited the file);
  `restore` brings it back only at its old path. The fence succeeds only once
  that save is committed and fails with an error otherwise, keeping the bytes.
  The stored format and the wire are unchanged.
    - This mount's own `unlink`, or a rename over the open file, still leaves the
      descriptors whose writes that path showed an anonymous file that is never
      saved, as in POSIX. An older descriptor of the same file, whose bytes that
      path never showed because another machine had moved the file, still saves
      them, as a `delete-vs-edit`.
    - When the version an open file builds on is unavailable (not yet replicated,
      or retired), its fence now fails with `EIO` and the descriptor keeps its
      path and bytes, instead of being treated as a path change.
    - `SharedFileSystem.writeNodeForMount()` and
      `SharedFsHandle.writeNodeForMount()` write to a file node wherever it is
      named now; an optional `guard` vets that path first.
      `SharedFsMountBackendTarget` gains it as an optional member. On a custom
      target without it, such a save fails with `EIO` and keeps the bytes.
      `IgnoreAwareFs` applies its write policy to both the path the mount last
      saw and the path the save lands at.
    - Not covered yet: a new file the mount has never saved. If another machine
      renames, removes or replaces a directory on its path before the first save,
      that save still fails and the bytes are lost.

- 4861f64: A joining replica of an access-controlled filesystem no longer turns writable
  without the files of a writer whose grant left its trust graph during the join
  while a peer still held that grant. When a writer is revoked and later granted
  again, the owner's old revocation can reach a joiner while the new grant is
  still being indexed, and then removes the new grant from the joiner's trust
  graph again. Before, a peer's trust view checked against the joiner's trust
  graph before that removal still counted afterwards: the joiner explained the
  writer's rows as untrusted and turned writable without them, so it accepted
  writes on a view that lacked that writer's files.

    Now a trust check made before any removal from the joiner's trust graph no
    longer counts. The joiner checks that peer again, in the same session when the
    check had not finished yet, or by asking the peer again, and the writer's rows
    stay pending. Such a joiner now stays gated instead (not writable;
    `awaitWriteReady` keeps waiting, and `bootstrapStatus().readiness` reports it
    waiting) for as long as its trust graph lacks a grant its peers hold;
    `assumeComplete()` still releases it. The readiness coordinator's debug output
    records the last removal (`trustRemovedAt`) and counts the checks asked again
    (`staleTrust`).

    A join also no longer stalls when a change to the joiner's trust graph, or a
    peer's trust check completing, arrives just as its check of a peer's waiting
    rows ends: the check now runs again instead of leaving those rows waiting with
    nothing scheduled.

- 322420a: `close()` no longer waits on the `writers-unheard` telemetry. With
  `telemetry.bootstrap` set, an access-controlled replica reports
  `writers-unheard` once after its join turns writable, and `close()` waits for
  that report to end. The report read the trusted writer keys through the trust
  graph's peers (`TrustedNetwork.getTrusted()`), which waits out a search timeout
  for each peer that does not answer: once the peers it had asked stopped,
  closing the replica took about two minutes. The report now reads the trusted
  keys from this replica's own trust graph and stops when the filesystem closes,
  so `close()` no longer waits on other peers for it. The event's fields are
  unchanged. `trustedWriters()` still asks the trust graph's peers, so it can
  wait on peers that do not answer.

## 0.17.2

### Patch Changes

- 3d25ea2: Snapshot manifest discovery asks only the peers that run the filesystem: the
  subscribers of its readiness topic and the replicators of its namespace log,
  each while reachable. Connected peers that do not run it, such as the relays
  `peer.bootstrap()` dials, are no longer asked, so a joiner beside them no
  longer waits `discoveryTimeoutMs` (5 s by default) for an answer that never
  comes once the filesystem's peers have answered. Discovery ends when every peer
  asked has answered, or once a usable manifest has arrived and every readiness
  subscriber has answered. A replicator that never subscribed the readiness topic
  is still asked, but its row can outlive the peer, so it no longer holds
  discovery after a usable manifest, nor once every readiness subscriber asked
  has returned a manifest (a zero-document one counts). A pending peer is asked
  again when it announces itself as a replicator, and every still-silent peer at
  half the deadline, as before.

    In mode `"require"`, answers with nothing no longer end discovery while no
    manifest has been found: a donor that becomes visible later is still asked,
    until `discoveryTimeoutMs`.

    A snapshot whose signer is not trusted yet is checked again on each
    trust-graph change instead of every 250 ms, until the same deadline as before.

    `manifest-discovery:end.targets` counts the peers asked, which no longer
    include up to 16 other direct neighbours. A donor visible neither as a
    readiness subscriber nor as a replicator is no longer found, nor one visible
    only as a replicator once every readiness subscriber returned a manifest; such
    a joiner replicates the log instead (the plain-join fallback), and in mode
    `"require"` the open fails, as before when discovery missed a donor.

## 0.17.1

### Patch Changes

- e6b7cdb: A joining full replica no longer waits for snapshot discovery to time out once
  write readiness has proved its view. When every peer it must account for is
  contained, with one write-ready donor, while its snapshot bootstrap is still
  looking for or fetching a snapshot, the bootstrap stops: no snapshot from those
  peers could add a row. The join falls back to a plain join (`lastFailure` and
  the `fallback` telemetry reason: "readiness proved the view before a snapshot
  was needed"), `awaitBootstrapConverged()` resolves `{ verified: false }`, and
  the replica turns writable on the next readiness evaluation. Before, a joiner
  connected to a peer that does not run the filesystem, such as a relay that
  `peer.bootstrap()` dials, waited the whole `discoveryTimeoutMs` (5 s by
  default) whenever no peer served a usable snapshot: a never-written or young
  filesystem, or one whose snapshots were stale or from untrusted signers.

    `manifest-discovery:end` reports `aborted: "readiness"` when this ends
    discovery or the wait for a trusted signer. A snapshot overlay already in use
    is not stopped. A bootstrap stopped before it accepted a snapshot manifest still
    takes the advisory ignore patterns of the manifest a full bootstrap would have
    chosen (the newest usable one from a trusted signer), so a fleet with no
    `/.artifactignore` passes its ignore rules on to such a joiner. Readiness does
    not wait for snapshot manifests: one the joiner holds by then is taken at once,
    and until the ignore policy has found the rules file or settled without it, a
    manifest arriving later, or one whose signer becomes trusted later, is taken
    when it arrives. Until then the policy does not conclude that the rules file is
    absent, and write readiness never waits for it. The joiner never takes its own
    manifest, and while it waits it advertises no patterns of its own: its
    automatic snapshot publication waits for the answer, and a `snapshotWrite()`
    without `advisoryIgnorePatterns` carries none. Only a handle opened with an
    `ignore` policy that reads the defaults file and merges into it waits this
    way. An ignore policy also no longer concludes the rules file absent while
    the open's bootstrap has yet to decide whether to fetch a snapshot, so a full
    bootstrap's manifest accepted after that still applies its patterns. Patterns
    taken late apply as when a full bootstrap accepts its manifest after the handle
    opened: new writes under ignored paths are rejected, and files already written
    there stay in the shared store, hidden from `list()` by default.
    `mode: "require"` is unchanged: it still waits for a snapshot and fails when
    none is usable. A store resuming an interrupted bootstrap that is stopped this
    way keeps its crash marker until the readiness proof is written, so a crash in
    between reopens gated, as before.

- b69a933: A joining replica in the unverified bootstrap posture now becomes writable as
  soon as its readiness join proves its view, instead of after about 10 minutes
  without new rows. The posture follows a snapshot overlay that retired before
  its rows were covered, or a bootstrap resumed over a partial store. Neither
  serves overlay rows, and the proof covers the store, so the proof now decides
  there too. Its state-file write also clears the posture's marker, and the
  replica continues in phase `off` like a plain join that reconciled: the
  resurrection guard arms, `bootstrap:converged` fires with `verified: false`,
  and the replica may publish snapshots and pass the disposal checks, which a
  replica that only waited the posture out could not; a proof that lands after
  the quiet period ended the posture moves the replica to `off` too. A crash
  before that write leaves the marker, so the next open is gated again.
  `assumeComplete()` is now also accepted in the unverified posture and, on a
  replica that is not yet writable, ends it the same way; it still fails with
  `EAGAIN` while a snapshot overlay is fetching or active. An open that runs no
  join (a warm reopen, `allowPartialWrites`, or a partial replica) still leaves
  the posture only after the quiet period.

## 0.17.0

### Minor Changes

- 64805ab: A joining full replica now becomes writable when it proves its view, instead
  of after a quiet window. It asks every peer it can see running the filesystem
  for a signed summary of that peer's namespace rows, pulls the rows it lacks,
  explains the rows it will never index (superseded, older or refused), and
  checks a set hash against the peer's. It turns writable once every such peer
  is contained, has left, or was caught in a provable lie, at least one contained
  peer answered as a write-ready full replica, and any snapshot bootstrap has
  settled. The proof is persisted before the first write. There is no 5-second
  floor, and a donor that writes continuously no longer keeps a joiner gated. A
  donor that answered and then left still counts, where a live replicator used to
  be required.

    In an access-controlled store the joiner also reconciles the trust graph with
    each peer, explains a revoked writer's rows only once every peer's trust graph
    is reconciled, and counts a peer as a donor only if it trusts that peer's
    identity. Readiness does not wait out the window in which a stale peer can
    re-introduce a revoked grant.

    Some joins that were released before are now held: one next to a reachable
    peer that never answers, one whose only peers are not write-ready themselves
    (gated joiners, observers or partial replicas), and, in an access-controlled
    store, one whose only write-ready peers have identities it does not trust.
    `assumeComplete()` is the operator escape: it persists source `operator` and
    makes the replica writable. Readiness covers namespace rows, not chunk bytes,
    so a joiner can now be writable while file contents are still replicating.
    Reads fetch missing chunks from peers (`remoteChunkFetch`, on by default); with
    `remoteChunkFetch: false` a read can return an older complete version or fail
    with `EIO` until the chunks arrive.
    - `bootstrapStatus().readiness` (`ReadinessStatus`, `ReadinessState`) names
      the peers a join waits for and why. `awaitWriteReady({ timeout })` rejects
      with `SharedFsWriteReadyTimeoutError` (`ETIMEDOUT`), whose message gives the
      reason and whose `readiness` carries the snapshot. The CLI's timeout
      messages carry that reason and advice that fits it.
    - `writeReadinessSource` is `creator`, `reconciled` or `operator`;
      `remote-settled` is gone, here and in the `write-ready` telemetry event. The
      local state file stores the proof with a `reconciled` source.
    - Telemetry adds `readiness-session`, one event each time an exchange contains
      a peer's scope, and removes `synchronizer-idle`; a `BootstrapTelemetryEvent`
      consumer that switches on it must drop that case.
    - `drop()` now stops readiness work as `close()` does.
    - `peerbit-fs create`'s error when it cannot publish the genesis manifest now
      names what the genesis is for: a joiner's snapshot bootstrap discovery.

- 9f080b5: Maintain proof-based write readiness state on every replica, in shadow mode.
  This change by itself moves no write readiness decision; the proof-based write
  readiness entry of this release describes what does.

    This is a format break. The program variant is now `peerbit_shared_fs_v9_2`,
    the entries salt is `/shared-fs/v9.2`, and the program gains a `readiness`
    RPC. Filesystems created by earlier releases, including those the CLI
    created, fail loudly when opened and must be recreated; shared-fs has no
    production users, so no migration is kept.
    - Every open replica keeps, per scope (namespace rows, and trust relations in
      access-controlled stores), the live set of entry heads from the store's
      change events, with a keyed id map, IBLT cells and an anchor digest kept by
      a worker thread.
    - Every open replica answers readiness requests from peers with a snapshot of
      that state and an honest report of how it became writable. This entry adds
      nothing that reads the answers.
    - The namespace state is written to `<directory>/shared-fs-readiness/` at a
      clean close and restored at the next open; a missing, torn, foreign or
      stale file is rebuilt from the index. The trust state is rebuilt from the
      index at every open.
    - `@peerbit/rpc` is now a direct dependency.

- 5431fdb: Write readiness reports its progress and every source.
    - A `readiness:progress` event on `fs.program.events` carries the
      `bootstrapStatus().readiness` snapshot whenever a joining replica's peers
      change state, and `awaitWriteReady({ onProgress })` calls back with it while
      it waits. Neither fires once the replica is writable.
    - `write:ready` is dispatched for every source, once per open, including a
      creating open and a warm reopen (as the open's last step).
    - Open option `writeReadiness: { requestTimeoutMs }` (default 5000, from 100
      to 25000): how long a join waits for a peer's first answer; the next two
      attempts wait twice and four times as long. A shorter value never releases
      an unanswered peer sooner (a replicator with no sign of life is still asked
      for at least 5000 ms).
    - Telemetry adds `readiness-peer`, `writers-unheard` (access-controlled
      stores) and `write-ready-timeout`; `write-ready` adds `warm`, `contained`,
      `excluded` and `gaps`. A `BootstrapTelemetryEvent` consumer that switches
      exhaustively on `type` must add the new cases.
    - `describeReadiness()` is exported, with the `ReadinessPeerState` and
      `ReadinessPeerReason` types.
    - `bootstrapStatus().msSinceLastArrival` is removed; wait with
      `awaitWriteReady()` instead of for a quiet store.
    - `awaitWriteReady({ timeout })` refuses a timeout above 2147483647 ms with
      `EINVAL`, as it does other invalid values; Node would run such a timer after
      1 ms.

### Patch Changes

- 9f080b5: `awaitBootstrapConverged()` called right after a joining replica opens now
  waits for the snapshot bootstrap that the open is still deciding on. The open
  decides in the background, after it checks the local index for content. A
  call made before that check answered resolved `{ verified: false }` at once,
  as if no bootstrap would run. The CLI's conflict listings and its snapshot
  command make this call right after opening, so they could read a view that
  was still partial.
- d696ec5: A joining replica no longer waits forever for a peer it cannot reach. A
  replica that reopens without a write-readiness proof can still hear about a
  stopped peer through other peers: pubsub relays the stopped peer's
  subscription, and the replication index then announces it as a replicator.
  Each of these counts as a sign of life, so the replica kept asking the stopped
  peer, and `awaitWriteReady()` timed out naming it ("1 of 1 required peer in
  flight"). When no network event followed, the replica never became writable.

    The replica now checks whether it can reach a peer whenever that peer starts
    or keeps blocking it: when it is first listed, when it shows a sign of life,
    when the replication index says it left, and when each request attempt ends.
    This check is the same one a network event triggers. A peer the replica cannot
    reach is treated as gone, as on a disconnect, and is recorded as a gap in
    `bootstrapStatus().readiness.gaps` and in the proof. Replicators that are still
    reachable and announce themselves still count and are waited for, and so is a
    peer that is still answering. A gone peer that becomes reachable again is
    asked again. A peer that goes silent is checked too and leaves if the replica
    cannot reach it, so `readiness-peer` reports a silent peer only as
    `reachable-silent`.

- 64805ab: `drop()` puts the local state file back to gated before the store goes. A
  write-ready replica, a creator included, that was dropped and then opened by
  address in the same directory used to reopen writable over the empty store,
  admitting writes that clash with rows its peers hold and answering other
  joiners as a write-ready donor. It now joins afresh.

    Garbage collection's heal step repairs a missing chunk only once a version
    naming it arrived on the replica at least `chunkGraceMs` ago. A younger one
    may still be replicating, as on a replica that just turned writable or is
    catching up a backlog: healing it re-put the chunk as a new entry that every
    replica received again in full, and with `remoteChunkFetch: false` reported
    the node as having unrecoverable missing chunks. Such a node is now only kept
    out of deletion for the run, with a warning. A chunk that arrives while its
    heal fetch runs is no longer put again.

- baf7629: A write-ready replica now stays write-ready when a reopen ends while its
  snapshot bootstrap is still running. A reopen of a write-ready replica whose
  store holds no content (for example the creator's own directory before anything
  was written) starts a snapshot bootstrap, and that bootstrap wrote an
  interrupted-bootstrap marker to the local state file. When the process stopped
  before the bootstrap decided, the next open read the marker, dropped the
  replica's write readiness and waited for a proof from another replica. So
  `peerbit-fs create` followed by `peerbit-fs status <address>` twice left the
  creator's own directory gated. Such a bootstrap no longer writes the marker. An
  open without write readiness still writes it.

## 0.16.6

### Patch Changes

- cf3d429: Garbage collection after reopening a large filesystem is faster, and the
  filesystem's own index reads in snapshots and garbage collection no longer
  grow with the square of the file count. Both list every file by scanning the
  local index. Those scans read the index in pages of 100 rows, and each page
  skipped over every row before it. Scans that only need index rows now take a
  single read. Garbage collection's scans of arrival times read only each
  row's id and arrival metadata, 8,192 rows at a time, so a store with many
  chunks does not need more memory for them than before. Scans that load
  documents read 20,000 at a time. Path lookups that are served from index
  rows no longer load a log entry for each row.

    The check on reopen for whether the store already holds files now looks up
    each content kind separately. Before, it sorted every content row first.

    Index reads that run while the filesystem is closing, such as path lookups
    and directory listings, now fail with a closed error. Before, they could
    report a file or directory as missing.

    Results are unchanged. The first snapshot after a reopen takes about as long
    as before: it runs while Peerbit's shared log rebalances the reopened store,
    and that rebalance dominates its time. Most of the time spent opening a large
    filesystem is in Peerbit's own index scans at open, and this change does not
    affect those either.

- 3b0de31: Two kinds of save made on a machine that had not yet received another
  machine's newer change are no longer lost, and a native-mount save that
  writes back another machine's bytes unchanged no longer hides that change.
    - Saving a file with the bytes it already showed was skipped, so if another
      machine had changed the file meanwhile, that change won and no conflict was
      listed. Now, when the shown bytes came from another machine, the save is
      recorded as one version that reuses the stored bytes (no new chunks) and
      ranks exactly where the shown version ranked. A change made elsewhere on top
      of that version then shows up as a conflict and stays the visible version,
      and a delete made elsewhere stays visible with the save restorable. Garbage
      collection keeps such a version while it is among the newest
      `keepVersions` without counting it, so it never pushes an older version
      out. Through `writeFile` and `writeBatch`, saving bytes this machine
      already wrote still costs nothing, and each machine records at most one
      such version of the same bytes, so machines taking turns re-saving a file
      add one version each, not one per save.
    - A `chmod` on one machine and a `touch` on another kept only one of the two
      changes. Both now survive: `stat()`, `list()`, the next write,
      `resolveConflict()` and a naming restore take the mode and the
      modification time each side changed, and the later of two changed
      modification times. Garbage collection keeps the version this merge needs,
      except on a machine that collects before the other side's change reaches it
      (see the README's Conflicts section).
    - A write through a native mount advances the modification time, so every
      mount save still publishes one version, as before. When it saves the bytes
      and mode the open file showed, that version is now recorded the same way
      as above, carrying the new modification time, whichever machine wrote
      those bytes, so a change made elsewhere on top of them stays visible
      instead of tying with it. This holds for every such save, not only the
      first, and also when that change arrived while the file was open. These
      versions count toward `keepVersions` like the ones such saves published
      before, and each lists at most one version besides the ones it was saved
      over. Only a save that also sets another modification time (`cp -p`,
      `touch -r`) over bytes this machine wrote counts as a `touch`, which ties
      with a change made elsewhere. A shell redirect (`cmd > file`) on Linux no
      longer publishes an empty version before the bytes, so it counts as one
      such save. A change that only empties a file (`: > file`) now publishes
      when the descriptor that emptied it is released, which Linux does just
      after `close(2)` returns; a background job started with `> file` keeps the
      previous bytes visible until it closes the file, or writes and flushes. A
      save that writes a new file and renames it over
      the original replaces the file, so a change made elsewhere to the original
      is listed as a delete-vs-edit naming conflict, as before.

    Applications that open one Peerbit identity on several devices must pass each
    device its own `machineLabel`: the default label is "unknown-machine", and
    two devices with the same label count as one machine, so each one's save of
    the other's bytes is still skipped.

- 104b195: Scheduled garbage collection now waits for proven write readiness, as manual
  `collectGarbage()` already did. A joining peer that was still write-gated when
  its first scheduled run came due (5 to 95 minutes after open) could plan GC
  against an incomplete view; that run now skips and the schedule tries again a
  full interval later. An `allowPartialWrites` session skips scheduled runs too,
  also on a reopen that had a warm readiness proof.

    `allowPartialWrites` no longer arms the resurrection guard on a view that was
    never proven complete. Before, a bootstrap that fell back to a plain join, a
    verified snapshot retirement, or a quiet unverified store armed it in such a
    session. A warm reopen with the override keeps the guard armed, since its view
    was proven before.

    These were found in design review, not reported by a user.

## 0.16.5

### Patch Changes

- 213c1ff: Fix a join that could stay write-gated on a quiet filesystem. This affected a
  join that did not install a snapshot, such as a `bootstrap: false` open or one
  whose peers had no usable snapshot. When the last batch of file metadata from
  the other peers landed exactly as the local store finished opening, the joiner
  lost track of it and waited for a new change before it allowed writes. If
  nobody wrote again, it waited indefinitely.

    Reopening the same filesystem object after closing it no longer leaves the
    previous session's change handler running beside the new one.

    These were found in code review, not reported by a user.

- 0eca757: A joining peer becomes writable about a second sooner when both peers called
  `peer.bootstrap()`. In that setup snapshot discovery waits out its 5 s
  deadline, and the bootstrap decision used to settle just after a once-a-second
  readiness check, so writes stayed blocked until the next one. The readiness
  check now runs within about a tenth of a second of the decision settling. What
  a join must see before it becomes writable is unchanged.

## 0.16.4

### Patch Changes

- ca4e7ae: Stop asking each directly connected peer for the filesystem's subscribers on
  open. shared-fs added this in 0.15.0 after a cold join in CI waited 90 s with
  "Path does not exist", because the joiner never learned that the replicator
  next to it held the filesystem. Since the Peerbit 5.4.9 cohort, pubsub covers
  the same neighbours with its own direct exchange: it sends each direct
  neighbour its subscriptions, with a request to answer, when it subscribes and
  when a neighbour's stream opens. In normal operation the shared-fs request is
  therefore redundant.

    A cold-join soak of the multi-party workload with the shared-fs request
    turned off stalled 0 of 1,500 times on Peerbit 5.4.10, against 3 of 542 on
    5.4.6 (Fisher p=0.019; 95% upper bound 0.2%). Cold-join time did not change
    (median 1.41 s without it, 1.47 s with it).

    One induced case is not covered. When a test drops every subscription
    announcement the joiner sends for the log topic, including the direct one to
    its neighbour, and the joiner happens to be that topic's shard root, the join
    stalls without the shared-fs request (10 of 10 runs on 5.4.10) and recovers
    with it (0 of 10). The joiner then finds no snapshot and stays write-gated
    rather than becoming writable. This needs the direct neighbour message itself
    to be lost, which never happened in the soak, and the fix belongs in Peerbit:
    the shard root should announce again once it subscribes. A new test checks
    that pubsub keeps sending the direct exchange.

- 562dd09: A fresh join no longer stays write-gated for ten minutes or more when the
  donor's files reach it while its store is still opening. That happens when the
  open is slow, for example on a heavily loaded machine, so the donor's history
  arrives before the joiner's own store has finished opening. The join then
  treated the files it had just received as a partial bootstrap left by an
  interrupted earlier session. When the donor had no snapshot to install, the
  join held the unverified posture, which lifts only after two quiet checks five
  minutes apart. The same mix-up held a `bootstrap: false` retry of a stopped
  join in that posture too.

    The join now checks what the store held before it stores anything it receives,
    so only files an earlier session stored count as a partial bootstrap. A fresh
    join without a snapshot now joins plainly and becomes write-ready after the
    usual remote evidence and quiet window. A store with files from an interrupted
    earlier session still reopens in the unverified posture, and a marker left by a
    bootstrap that retired unverified keeps that posture.

    No user reported this. A test that slowed the store open by 3 seconds found it:
    the join was not write-ready within 45 seconds in both runs, and was ready in
    about 6 seconds without the delay. New tests hold the open until the donor's
    files have arrived, and they fail without the fix.

- 1555c79: A joining peer no longer spends about 15 s looking for a snapshot when it is
  also connected to peers that do not run the filesystem, such as the public
  relays `peer.bootstrap()` dials. Those peers never answer, and the snapshot
  query waited 5 s for them three times. The query now asks each peer
  separately, with one deadline (`discoveryTimeoutMs`, 5 s by default) and one
  repeat at half of it:
    - When a peer has served a usable snapshot, discovery ends as soon as the
      peers visible as running the filesystem have answered. In the tests that
      takes tens of milliseconds.
    - When no usable snapshot has arrived, discovery waits for every connected
      peer until the deadline, once. A peer that never answers cannot be told
      apart from a donor whose answer is still on its way, so an empty answer
      from one peer does not end the wait for another. An address-open that sees
      no peer running the filesystem now also waits up to `discoveryTimeoutMs`
      for one before it falls back, instead of falling back at once.

    Connected peers are asked before they show up as filesystem peers, so a
    connected donor whose subscription has not arrived yet is still found if it
    answers before the deadline. A donor that is neither connected directly nor
    visible yet can still be missed. The joiner then replicates normally, without
    the snapshot speed-up.

    Copies of a manifest served by several peers are now checked one by one, so a
    corrupted copy no longer hides the genuine one. Each author's newest manifest
    counts once in `candidates`.

    The `manifest-discovery:end` telemetry event gains `targets` (peers asked)
    and `zeroDocument`. A creator's genesis manifest, published before anything
    was written, installs nothing and was reported only as "0 candidates". It is
    now counted in `zeroDocument`.

## 0.16.3

### Patch Changes

- d3ba05e: Move to the Peerbit 5.4.10 cohort: peerbit 5.4.10, @peerbit/document 15.1.11,
  @peerbit/program 6.0.68 and @peerbit/trusted-network 6.0.142 (with
  @peerbit/shared-log 16.0.40, @peerbit/log 6.2.38 and @peerbit/pubsub 5.4.13).
  It recovers interrupted replication and drains cancelled joins, and releases a
  failed replay's resources.
- 2bbbacb: Move to the Peerbit 5.4.9 cohort: peerbit 5.4.9, @peerbit/document 15.1.10,
  @peerbit/program 6.0.67 and @peerbit/trusted-network 6.0.141 (with
  @peerbit/shared-log 16.0.39, @peerbit/pubsub 5.4.12 and @peerbit/log 6.2.37).
  Among its fixes, pubsub now exchanges subscriptions directly between neighbours
  whether they bootstrapped or only dialled, so a peer that only dials another
  replicates with it.
- 450984a: A `bootstrap: false` open no longer stays write-gated for ten minutes or more
  after an earlier join of the same directory stopped (Ctrl-C, a mount timeout, a
  crash) while its cold-start bootstrap was still looking for a snapshot. That
  join leaves its bootstrap marker on disk, and a bootstrap-off open took any
  marker for a possibly partial store: it held the unverified posture, which lifts
  only after two quiet checks five minutes apart, whatever the retry received.
  Such an open now checks the store first, as a bootstrap-enabled open already
  did. When the store holds no file content (no names, versions or chunks), the
  stopped join installed nothing, so the open clears the marker and joins like a
  fresh bootstrap-off join, gated by the usual remote evidence and quiet window.
  A store with content, or a marker left by a bootstrap that retired unverified,
  keeps the unverified posture. Partial replicas (such as `replicate: false`)
  make the same check, so in that case they report phase `off` instead of
  `unverified`.

    This was the load-sensitive failure of the cold-start bootstrap test "lets a
    join of a never-written filesystem that ended before it was ready be retried":
    its second joiner was sometimes stopped before its bootstrap decided, and the
    bootstrap-off retry timed out awaiting write readiness. A new test stops a join
    at that point every time.

## 0.16.2

### Patch Changes

- 3c79fa5: Windows mounts create file and directory symlinks, and a delete-on-close file
  disappears when its handle closes:
    - Creating a file link from Windows (`mklink`,
      `New-Item -ItemType SymbolicLink`, `CreateSymbolicLinkW`) failed with access
      denied and left an empty file. WinFsp turns the file it has just created
      into a link by renaming a hidden symlink over it, and the mount refused to
      rename over a file it was still creating. Mount backends now give such a
      file POSIX name semantics: a rename onto it and an unlink of it succeed, and
      its descriptors keep an anonymous file that is never committed. A Windows
      delete-on-close file therefore no longer survives on the mount, and a
      temporary file that is created, unlinked, written and closed through the
      backend is never published. Linux and macOS mounts do not reach this path:
      libfuse renames a still-open file to a hidden name instead of unlinking it,
      which still answers `EAGAIN` for a pending create. An open still in flight,
      a create below the path, a pending create as a rename source and a create
      whose commit is in flight or failed (it may still have published the file)
      still answer `EAGAIN` too.
    - The Windows adapter stores an absolute target on the mount relative to the
      link (`P:\a\b` linked from `P:\a\x\l` becomes `../b`), so the link resolves
      inside every peer's mount and WinFsp can read it back, which it refuses for
      absolute targets.
    - A link to a directory gets the Directory attribute on Windows, so Windows
      lists through it and removes it as a directory. The adapter answers
      WinFsp's `<link>/.` probe with `ENOENT`, so WinFsp stats the link's target
      instead of the link.
    - Still unsupported on Windows: targets off the mount, junctions, hard links,
      and reading a link a POSIX peer created with an absolute target.
    - The hosted Windows mount smoke now gates on file and directory links, an
      absolute target, delete-on-close and no `.fuse_hidden` names left behind.

    The adapter change reaches users through this CLI version's adapter release
    (`shared-fs-native-v<version>`), which the release publishes automatically.
    Installing the CLI fetches it; otherwise run `peerbit-fs install-adapter`.

## 0.16.1

### Patch Changes

- f223ca7: Native mounts report directory mtime and ctime as per-mount change stamps
  instead of the directory's creation time, so git's untracked cache, make and
  file watchers see when a directory's names change:
    - A directory's time changes when a name in it appears, disappears or is
      renamed, whether through this mount or replicated from another peer
      (including naming-conflict winner changes and directory merges), and when
      the directory itself moves. File writes, chmod and utimens inside it, and
      changes deeper in the tree, leave it unchanged. `/` follows the same rule
      instead of reporting the mount time; `.peerbit-conflicts` moves when a fork
      appears or merges and with every name change, which can reveal or hide a
      conflicted file.
    - The stamps live in memory, come from the mount's clock and are never
      replicated: no format, IPC or adapter change. A directory shows the time this
      mount first read it or last saw its names change, and a remount makes git's
      untracked cache rescan once. A changed directory moves to the next whole
      second when that is at most 1 s ahead of the clock; a further change within
      that second, after a tool read the first, stays in it. A time never runs
      more than 1 s ahead of the clock, even under bursts of changes and stats.
      `utimens` on a directory is still ignored.
    - The Linux mount smoke now requires `git update-index --test-untracked-cache`
      to pass on the mount. `core.untrackedCache` is safe for a `.git` one peer
      uses; set it to `false` for a `.git` several peers use.
    - Library: `onNamespaceChange()` on `SharedFileSystem`, `SharedFsHandle` and
      `IgnoreAwareFs` reports namespace-relevant index changes; `stat()` and
      `list()` entries carry `parentId`. Mount backends accept `clock` and
      `servedLimit` options, follow a target's optional `onNamespaceChange()` and
      gain an optional `dispose()`, which `peerbit-fs mount` calls on shutdown.

- 246161d: macOS native mounts:
    - The adapter reports ready, and `peerbit-fs mount` prints `Mounted`, only once
      the mountpoint is attached. It waits for the kernel's mount event (kqueue
      `EVFILT_FS`) and checks the mount table, without polling. A FUSE runtime that
      calls Init before macOS attaches the mount (FUSE-T does) could otherwise let a
      write right after `Mounted` land in the bare mountpoint directory.
    - `getNativeMountSupport` and `peerbit-fs status` look for the FUSE library the
      adapter will load, in cgofuse's order, instead of only the macFUSE bundle.
      When macFUSE is absent and FUSE-T is installed, the adapter falls back to
      FUSE-T; status now says so and that shared-fs does not test FUSE-T, and the
      adapter mounts it with `-o noattrcache` so the macOS NFS client's attribute
      cache does not hide other peers' changes.

## 0.16.0

### Minor Changes

- 3f34885: Authenticate every native mount IPC connection. On macOS and Windows,
  `peerbit-fs mount` serves the adapter on TCP loopback, and any local user could
  connect to that port, negotiate IPC v2, and read, write, or delete files in
  another user's mounted filesystem.

    `createSharedFsIpcServer` now generates a random 256-bit token for each server
    and exposes it as `token` on the returned server. The IPC v2 negotiation offer
    carries it in a new `token` member. The server compares it in constant time,
    answers an offer without it, or with any other value, with an `EACCES` error,
    and closes the connection before it selects a version or runs any operation.
    The check applies on every endpoint, including the Linux owner-only Unix
    socket, so a private socket path is no longer needed to keep a macOS or
    Windows daemon private. `peerbit-fs mount` hands the token to the adapter it
    starts, managed or chosen with `--native-adapter` or
    `PEERBIT_SHARED_FS_NATIVE_ADAPTER`, in the `PEERBIT_SHARED_FS_IPC_TOKEN`
    environment variable, never in its arguments, which other local users can
    list. The adapter unsets the variable, so no process it starts inherits it.

    Wire break: an adapter from an earlier release does not send the token, so the
    daemon refuses it at mount startup with an error that says to run
    `peerbit-fs install-adapter --force`. Embedders that drive the server with
    their own client must present `server.token` in the offer (see
    `IPC_PROTOCOL_V2.md`, whose golden negotiation vector now carries a token).

    The adapter change reaches users through this CLI version's adapter release
    (`shared-fs-native-v<version>`), which the release publishes automatically.
    Installing the CLI fetches it; otherwise run `peerbit-fs install-adapter`.

### Patch Changes

- 4eb1b5f: Make each native mount callback's IPC round trip cheaper. The native adapter
  now reads and writes its daemon connection with blocking system calls (except
  on Windows). A FUSE callback runs on a thread that cgo locks to it; while it
  waited in Go's network poller, each response woke another thread that then
  had to hand the wakeup over.

    On Linux, `peerbit-fs mount` now serves the adapter on a Unix socket in a new
    owner-only directory under `/tmp`, removed on exit, instead of TCP loopback. A
    round trip skips the TCP stack, and other local users can no longer connect to
    the daemon. macOS and Windows keep TCP loopback: macOS Unix sockets buffer
    only 8 KiB, which Node cannot raise, and made 128 KiB reads 1.7 times slower.

    The gains were measured on macOS only, from a C thread as FUSE calls the
    adapter, in four runs of 5,000 getattr-shaped round trips per transport. Over
    TCP loopback, blocking calls took 32.3 µs instead of 40.7 µs at the median,
    and 470 ms instead of 624 ms per 5,000 calls on average. The Linux
    configuration, a Unix socket with blocking calls, took 22.5 µs and 379 ms
    there. Linux itself has not been measured yet.

    `createSharedFsIpcServer` without an endpoint uses the same transport, and
    `defaultSharedFsIpcEndpoint` is removed. On macOS the default therefore moves
    from a Unix socket under `/tmp`, which other users could not connect to, to
    TCP loopback, which they can.

    The adapter change reaches users through this CLI version's adapter release
    (`shared-fs-native-v<version>`), which the release publishes automatically.
    Installing the CLI fetches it; otherwise run `peerbit-fs install-adapter`.

## 0.15.0

### Minor Changes

- a3fd415: Let a peer that opens a never-written filesystem by address become
  write-ready. Readiness needs positive evidence that log sync started, and
  until now only replicated namespace metadata (or a snapshot found by
  discovery) counted. A filesystem nobody has written has no metadata, so a
  joiner of a freshly created one stayed read-only, and
  `peerbit-fs mount <address>` failed after 120 s with "did not establish a
  safe initial write view".

    Two behaviour changes make this a minor release. A program loaded from an
    address through the Program API is now write-gated like any address open,
    and a creating open ignores `bootstrap` options, including
    `mode: "require"`.
    - Creating a filesystem now publishes a signed zero-document genesis
      manifest when the creator is a trusted full replica and automatic
      snapshots are enabled, before the creating open returns. A creating open
      no longer runs a cold-start bootstrap: a new filesystem has nothing to
      bootstrap from. `peerbit-fs create` no longer publishes its own; the
      library does it for every creator, and `create` now fails if the genesis
      is missing instead of printing an address nobody can join.
      `snapshot: { disabled: true }` skips it.
    - Only a program constructed locally creates. A program loaded from an
      address, whichever API opens it (`SharedFileSystem.open(address, ...)`,
      `peer.open(address)`), is now an address open like `openSharedFs` with an
      address: it stays gated until it settles a remote view, and it never
      publishes a genesis. Before, it was write-ready at once as a "creator".
    - Until something is written, the author of a genesis puts that manifest
      again (a linked put) whenever a peer session subscribes to the filesystem,
      and when it reopens while peers are subscribed. A joiner whose first join
      ended before it was ready (Ctrl-C, a crash, a mount timeout) already holds
      the genesis, so without a new entry every retry stayed gated until someone
      wrote. A session subscribes even when it returns after a crash, for which
      shared-log may emit no `replicator:join`. Retrying needs the creator
      online. Each peer session adds one small entry while the filesystem stays
      never-written. Only the author of a zero-document manifest listens for
      sessions, and it stops once something is written; closing the filesystem
      also removes the listener.
    - The first real snapshot CUTs that chain. A zero-document manifest counts
      as no snapshot, so the publisher replaces it at its first check after
      something is written, as it would publish a missing manifest, instead of
      waiting for 50 changes or an hour. A peer that was offline across that
      snapshot can still bring older chain entries back as orphan log heads.
      They cost a little log space and change nothing else; removing them needs
      upstream log support. The entries are not CUT sooner: a peer that returns
      holding an entry an earlier CUT removed would put it back for good.
    - A replicated snapshot manifest now counts as readiness evidence, like
      replicated metadata. A gated joiner cannot publish one, so it came from
      another peer.
    - A zero-document manifest is no longer a bootstrap candidate. It installs
      nothing, and its overlay retired at once, counting as verified coverage
      and readiness evidence without covering any log entry, though a genesis
      can be older than the data. Such joiners now plain-join, where the
      manifest's replication is the evidence. A join with
      `bootstrap: { mode: "require" }` of a never-written filesystem fails and
      says that only zero-document manifests were found. Snapshots with
      documents are unchanged. This also stops a reopen of an empty filesystem
      from briefly rejecting `prepareForDisposal` while it "bootstrapped" from
      its own genesis.
    - `snapshotWrite` replaces the previous manifest with one put that CUTs its
      head, instead of a delete followed by a put. A joiner that never held the
      old manifest could keep the delete entry pending in its sync and never
      become write-ready. In a local repro this hit about half of the joins to
      any filesystem whose author had published twice.

    The rest of the gate is unchanged: a settled bootstrap, a connected
    replicator, an idle synchronizer and the quiet window. A joiner that reaches
    no replicator stays closed. There is no format change: the genesis is an
    ordinary bootstrap manifest and each re-publication an ordinary put.

    Known gap: the genesis proves only that sync with some replica started, and
    a replica vouches from its own view. One that missed writes while it was
    offline, such as a creator restarting after another machine wrote and left,
    still vouches that the filesystem is empty, so a joiner that reaches only
    that replica becomes write-ready on an empty view. Nothing is lost: the
    missed writes merge when a peer holding them comes back, and clashing paths
    become conflict copies. This is the same exposure as settling on any donor's
    partial view. Closing it needs a per-peer sync frontier from Peerbit
    upstream.

### Patch Changes

- 267dae5: Keep a peer that joins next to a replicator from missing it. A joiner used to
  learn which peers hold a filesystem from one Subscribe announcement, sent
  through the topic's shard overlay. When that announcement was lost, the joiner
  could be connected directly to a replicator and still see no subscriber, so
  `list` failed with "Path does not exist" until something else repaired
  discovery. CI hit this once: a cold join of a 500-file tree waited out its
  90 s budget, and the automatic retry passed in seconds.

    Opening a filesystem now asks each directly connected pubsub neighbour for
    the log topic's subscribers, and asks each new neighbour once its outbound
    stream is ready. The request is Peerbit's `requestSubscribers(topic, peer)`,
    sent over the neighbour's own stream, so it does not depend on the shard
    overlay. The neighbour answers directly, and shared-log's capability exchange
    then makes it ask back, so both sides learn each other.

    A local harness drops the joiner's overlay announcement on purpose. With it,
    17 of 50 joins without this change still saw no subscriber after 30 s.
    With this change, 0 of 50 stalled, and the joiner could read the tree 0.35 s
    (median) and at most 2.3 s after open started.

    This covers a subscriber that is a direct neighbour: the test topology and
    the usual `peerbit-fs mount <address> --peer <multiaddr>` join. A joiner that
    reaches the replicators only through a relay that does not subscribe is not
    helped, and the separate ~90 s open stall seen with several concurrent fresh
    joiners still needs an upstream fix.

## 0.14.0

### Minor Changes

- 2612110: The mount backend and its IPC protocol expose the exec bit, mtime and
  symlinks.
    - `getattr` and `readdir` stats report each file's stored mode (`0o100644` or
      `0o100755`) and mtime; atime and ctime equal mtime. A symlink has kind
      `"symlink"`, mode `S_IFLNK|0777` and its target's byte length. Entries
      without a mode, and conflict copies of any version (links included), are
      regular `0644` files. `/` and the conflict directories report one time
      captured when the backend is created instead of the current time.
    - New backend and IPC ops `setattr(path, { mode?, mtimeMs? })`,
      `symlink(target, path)` and `readlink(path)`, and `open` takes the create
      mode as a third argument. chmod keeps only the exec bit (any x bit gives
      `0o100755`); chmod and utimens of a directory, `/` or a symlink are no-ops,
      and modes outside `0..0o7777` fail with `EINVAL`. On a file with buffered
      writes, including a new `O_CREAT` file, `setattr` folds into the next
      commit, so git's lock-file chmod or `cp -p` mints one version; otherwise it
      calls the target's `setMetadata` and moves no bytes. `open` of a symlink
      fails with `EINVAL`, and `readlink` fails with `EIO` while the link's
      version is not readable locally.
    - A write or truncate sets mtime to its own time, and a dirty handle's stat
      equals the stat after its commit. A commit always sends the handle's mtime,
      so a `utimens` before close (`cp -p`) is kept even when it equals the stored
      time, and sends the mode only when it changed locally, so another peer's
      chmod survives a local edit.
    - `SharedFsMountBackendTarget` requires `setMetadata`, and `writeFile` results
      must carry `mode` and `mtime`; a commit fails with `EIO` otherwise.
    - Breaking: saving identical bytes through a mount is no longer a no-op. Any
      write, including `> file` and in-place editor saves, advances mtime and
      publishes one version that reuses the stored chunks, with one `modified`
      watch event and one `keepVersions` slot. A flush, fsync or close without a
      write still mints nothing.

- 7c74a2c: Store the exec bit and mtime on every file version, and add symlinks. This is
  a store break: the program variant is now `peerbit_shared_fs_v9_1` and new
  filesystems use the entries salt `/shared-fs/v9.1`, so filesystems created by
  earlier releases no longer open. Recreate them; shared-fs has no production
  users, so no migration path is kept.
    - `FileVersion` gains the required `mode` (`SHARED_FS_MODE.file`,
      `.executable` or `.symlink`: `0o100644`, `0o100755`, `0o120000`) and `mtime`
      (ms) fields, mirrored on index rows. Ingest rejects other modes, an mtime
      above `2^53 - 1`, and a symlink version whose size is outside 1-1023 bytes.
    - `WriteFileOptions.mode` and `mtime`. Without them a write keeps the
      best-ranked parent's mode, and its mtime only when the bytes are unchanged
      (otherwise the write time). `writeBatch` and naming restores keep the mode;
      `resolveConflict()` keeps the selected mode, and its mtime only for the
      visible bytes. Both no-op saves also require unchanged metadata, and a write
      of a current head's bytes with new metadata reuses its locally stored chunks
      without chunk IO (unless it sets `chunkSize` or `dedup: "off"`).
    - New `setMetadata(path, { mode?, mtime? }, { expectedNodeId? })` on
      `SharedFileSystem`, `SharedFsHandle` and `IgnoreAwareFs` (which rejects
      ignored paths with `EIGNORED`): one chunk-reusing version that merges every
      head with the same bytes.
    - A symlink is a file node written with `mode: SHARED_FS_MODE.symlink` whose
      bytes are its target (1-1023 bytes of UTF-8 without NUL; never followed).
      A node never changes between symlink and regular file, nor builds on a base
      version of the other type (`EINVAL`), and `writeBatch` and `setMetadata`
      reject symlinks.
    - A content conflict now needs heads with different bytes. Heads that differ
      only in mode or mtime are not a conflict: `conflicts()` lists one version
      per content and `SharedFsEntryInfo.conflict` follows it, while
      `headVersionIds` still lists every head. An explicit-base write also merges
      current heads that hold a base's bytes.
    - `SharedFsEntryInfo.mode`, and `updatedAt` is the visible version's mtime for
      files. `SharedFsVersionInfo.mode` and `mtime`, which the CLI's
      `conflicts --json` and `resolve-conflict --json` now print.

    Mounts expose these fields; see the mount backend changeset.

- d2f9e69: Remove the mount backend's fallback path for custom mount targets that lack
  the verified read, guarded namespace and self-hashing write capabilities, and
  the `writeFileInput` commit-copy option. This is a breaking change made before
  1.0; shared-fs has no production users, so no migration path is kept. Wire and
  on-disk formats are unchanged. The CLI already used the remaining path.

    `SharedFsMountBackendTarget` changes:
    - `readVersionForMount`, `mutateNamespaceForMount` and `stat` are required.
      For files, `stat` must include `versionId`, `contentHash`, `size` and
      `headVersionIds` matching `readVersionForMount`.
      Mounts read file contents only through `readVersionForMount` (including
      `.peerbit-conflicts` version files), remove and rename only through
      `mutateNamespaceForMount`, and look paths up only through `stat`.
    - `readFile`, `readVersion`, `rm` and `rename` are no longer part of the
      target type; mounts never call them. A `SharedFsHandle` or
      `SharedFileSystem` subclass (or any delegating wrapper) that customizes
      read, remove or rename policy must apply it in `readVersionForMount` and
      `mutateNamespaceForMount` at the layer it overrides, as `IgnoreAwareFs`
      does. Overriding `rm`, `rename` or `readVersion` no longer switches a mount
      to a slower path that honours the override.
    - `writeFile` must resolve to `{ id, nodeId, contentHash, mountWriteOutcome }`.
      A `void` result or a missing or unknown `mountWriteOutcome` now fails the
      commit with `EIO`. Mounts always pass `noOpIfHeadVersionIds`, and the target
      must hash its input itself; the mount no longer hashes commits or opened
      bytes locally.
    - `writeFile` may retain its input `Uint8Array` indefinitely but must never
      mutate it or transfer/detach its `ArrayBuffer`. Mounts now always lend their
      exact-size handle buffer instead of copying it (an oversized buffer is still
      copied to its logical length).
    - A lost `O_CREAT|O_EXCL` commit race is always reported as `EEXIST` (custom
      targets previously got `EAGAIN`).

    Removed exports and methods:
    - `SHARED_FS_MOUNT_READ_SEMANTICS`, `SHARED_FS_MOUNT_WRITE_SEMANTICS` and
      `SHARED_FS_MOUNT_NAMESPACE_SEMANTICS`, and the `SharedFsMountReadSemantics`,
      `SharedFsMountWriteSemantics` and `SharedFsMountNamespaceSemantics` types.
      `SharedFsMountWriteOutcome` stays.
    - `SharedFileSystem.mountNamespaceSemantics()`,
      `SharedFsHandle.mountReadSemantics()`, `mountWriteSemantics()` and
      `mountNamespaceSemantics()`, and `IgnoreAwareFs.mountNamespaceSemantics()`.
    - The optional `mountReadSemantics`, `mountWriteSemantics` and
      `mountNamespaceSemantics` members of `SharedFsMountBackendTarget`.
    - `SharedFsMountBackendOptions.writeFileInput`.

- 2126c15: Remove pre-release compatibility machinery. This is a breaking change made
  before 1.0; shared-fs has no production users, so no migration path is kept.

    Library API removals:
    - `SharedFileSystem.trustLegacyLocalReplica()` and
      `SharedFsHandle.trustLegacyLocalReplica()`, and the exported
      `TrustLegacyLocalReplicaOptions` type.
    - `BootstrapStatus.legacyPromotionEligible`.
    - The `"legacy-operator-assertion"` value of
      `BootstrapStatus.writeReadinessSource` and of the cold-join telemetry
      `write-ready` event `source`. Both are now `"creator" | "remote-settled"`.
    - `SharedFsVersionInfo.deleted` (deprecated and always `false`). It also
      disappears from `writeFile()`, `writeBatch().results`, `versions()`,
      `conflicts()` and `versionsByChangeset()` results. Deletion is reported by
      naming events.
    - The exported `FileHead` type and `isFileHead()` guard. Use `FileVersion` and
      `instanceof FileVersion`.

    CLI removals:
    - The `peerbit-fs trust-legacy-replica` command.
    - `filesystem.bootstrap.legacyPromotionEligible` in `status --json`, and the
      `legacy promotion eligible:` line in text `status`.
    - The `deleted` key in version objects printed by `conflicts --json`,
      `status --include-conflicts --json` and `resolve-conflict --json`.
    - The mount write-readiness timeout message no longer suggests
      `trust-legacy-replica`.

    Local readiness sidecar (`<directory>/shared-fs-bootstrap/<address>.json`):
    - New writes contain only `writeReady`, `writeReadySource` and `bootstrap`.
      The `openedBefore` and `legacyUnproven` keys are no longer written.
    - The reader ignores those keys, so an existing sidecar that still contains
      `openedBefore` or `legacyUnproven: false` stays valid, and its readiness
      proof is kept.
    - A sidecar whose `writeReadySource` is `"legacy-operator-assertion"` is now
      malformed. The store fails closed: it reopens gated (not write-ready, guard
      disarmed) until remote-settled readiness, with no data loss. Missing,
      unreadable and malformed sidecars are still fail-closed.
    - Downgrading to an older release after this change makes warm reopens gated,
      because older readers require `openedBefore`. That costs availability, not
      safety.

    Write-readiness donor check: a transport without the DirectStream route API
    (`routes.isReachable` and `routes.getBestRouteHint`) and the live `peers` map
    can no longer prove a donor, so readiness fails closed. The pinned Peerbit
    transports provide both, so current behavior is unchanged.

    There is no wire-format change.

- 673320d: Retire the in-process `fuse-native` mount fallback. The Go cgofuse adapter
  (`peerbit-shared-fs-native`, installed with `peerbit-fs install-adapter`) is
  now the only native mount path on Linux, macOS and Windows. `fuse-native` was
  never a declared dependency, and its callbacks implemented none of chmod,
  chown, utimens, symlink or readlink. shared-fs has no production users, so no
  replacement is kept.

    Removed from `@peerbit/shared-fs`:
    - `mountNativeSharedFs` and its `NativeMountOptions` and `NativeMountSession`
      types.
    - `sharedFsBackendErrno`, the errno mapping only that adapter used. The Go
      adapter maps error codes itself.
    - The `"fuse-native"` member of `SharedFsMountProfileSource`.

    Changed:
    - `NativeMountSupport.adapter` is `"fuse"` instead of `"fuse-native"` on Linux
      and macOS. `getNativeMountSupport` no longer probes for `fuse-native` and
      lists the `peerbit-shared-fs-native adapter binary` as missing when no
      adapter is found, as it already did on Windows.
    - `peerbit-fs mount` with no adapter now fails before opening Peerbit with an
      error that says to run `peerbit-fs install-adapter` (or to pass
      `--native-adapter` or set `PEERBIT_SHARED_FS_NATIVE_ADAPTER`) and lists the
      native mount requirements, instead of trying `fuse-native`.
      `peerbit-fs status` no longer lists `fuse-native` as an alternative, and
      `nativeMount.adapter` in `status --json` follows
      `NativeMountSupport.adapter`.

- ab2f1b9: Retire the shared-fs native IPC protocol v1 and pin the managed native adapter
  to the CLI's own release. This is a deliberate wire break between releases:
  old adapters and CLIs are refused, not supported.

    Wire break (IPC v1 retired):
    - The Node IPC server (`createSharedFsIpcServer`) speaks only negotiated binary
      IPC v2. It no longer serves base64 JSONL v1: an un-negotiated first operation
      is answered with an `EPROTONOSUPPORT` error that says to run
      `peerbit-fs install-adapter --force`, and the connection is closed without
      dispatching it. An offer is only accepted if it includes version 2, and v2 is
      always selected. Native adapters from 0.13.15 or earlier (v1 only) no longer
      work with this CLI: used through `--native-adapter`,
      `PEERBIT_SHARED_FS_NATIVE_ADAPTER`, or `PATH`, they still mount, but every
      operation fails.
    - The Go native adapter offers only `[2]` and fails closed when a server rejects
      or closes the negotiation. It no longer falls back to v1 or starts in v1
      under a tiny request limit, so it cannot serve a CLI from 0.13.15 or earlier.
      It now negotiates before mounting, so an incompatible server fails the mount
      at startup instead of returning EIO on every operation.
    - The IPC handshake line has its own fixed 64 KiB bound, independent of the
      server's `maxRequestFrameBytes`. The `ipc.service` profile records always
      report `protocol: "v2"`. The golden negotiation vector now offers `[2]`.

    Public API break: the v1-only `createSharedFsIpcClient` export is removed from
    `@peerbit/shared-fs`. It had no non-test caller; embedders that drove a mount
    backend over IPC need a v2 client (see `IPC_PROTOCOL_V2.md`).
    `getNativeMountSupport` accepts `{ externalAdapter }` so a caller that already
    resolved an adapter does not have to publish it through the environment.

    Adapter version pin:
    - `peerbit-fs install-adapter` (and the global-install postinstall, which runs
      it with `--if-needed`) installs into one directory per release,
      `~/.peerbit/shared-fs/bin/shared-fs-native-v<version>/`, and writes
      `peerbit-shared-fs-native.install.json` next to the binary, recording its
      release tag, target, and SHA-256. CLIs of different versions (for example
      under two Node versions) therefore keep their own adapters side by side.
      Adapters that CLI 0.13.18 or earlier installed directly in
      `~/.peerbit/shared-fs/bin` are no longer used and can be deleted. An
      existing adapter in the release directory is kept only when its record names
      that release and this platform and still matches the binary; a stale,
      modified, or unrecorded adapter is replaced. `--force` always reinstalls. A
      failed download or replacement leaves the previous adapter and its record in
      place.
    - Downloads give up after 30 seconds without data, and the postinstall
      auto-install gives up after two minutes, so a stalled connection no longer
      hangs `npm install -g`.
    - `peerbit-fs mount` refuses the managed adapter before opening Peerbit when
      its record is missing, names another release or platform, or no longer
      matches the binary. The error names the installed and required versions and
      says to run `peerbit-fs install-adapter --force`. `peerbit-fs status`
      resolves the adapter the same way and reports the mount as unavailable,
      with that reason under `missing`, when mount would refuse it.
    - An adapter chosen with `--native-adapter` or
      `PEERBIT_SHARED_FS_NATIVE_ADAPTER`, or found on `PATH`, is not checked and is
      the user's responsibility: an adapter from 0.13.15 or earlier (IPC v1 only)
      still mounts, but every operation fails.
    - The undocumented `PEERBIT_SHARED_FS_NATIVE_VERSION` environment variable and
      the standalone installer's `--version` flag are removed.
      `install-adapter --adapter-version` remains for release validation and now
      warns that mount uses only the CLI's own adapter release.

    Release note: this CLI requires the native adapter built from this change. The
    release script dispatches the `shared-fs-native-v<cli version>` adapter release
    when the CLI version is unpublished. Users upgrading from an earlier CLI must
    run `peerbit-fs install-adapter` if the postinstall did not already install
    this release's adapter.

### Patch Changes

- 90768cc: Make small edits to large files cheap by batching the per-chunk dedup
  bookkeeping of `writeFile` (and `writeBatch`). W1 now works in slices of up
  to 128 chunks: one presence probe per slice, then the slice's witness
  queries and puts, finished before the next slice is probed, so a put never
  acts on a presence verdict older than its slice. The W2 re-verification after
  the version lands is one batched probe instead of one per chunk. A fresh parent
  version the write loaded (the mount's explicit base, or the current head)
  witnesses the chunks it references without a witness query: it is re-read
  from the local index in the first slice's presence probe and counts only when
  that row is a file version younger than the skip horizon. The remaining
  present chunks share batched fresh-witness queries. These reads come straight
  from the local index rows, without loading each row's log head. A 4 KiB
  overwrite into a 32 MiB file (64 chunks) now issues one presence probe, no
  witness query and one W2 probe, instead of 64 probes, 63 witness queries and
  64 W2 probes.

    Every skip/put decision is unchanged: a chunk is skipped only when it is
    present and a file version created within the skip horizon references it;
    dedup defaults, the horizon, GC rules, formats and public APIs are unchanged,
    and `dedup: "off"` behaves as before. The `writeFile.touchChunks` profile
    detail adds `probeQueries` and `baseWitnessed`; `probes` still counts chunks,
    `witnessQueries` now counts batched witness rounds, and `probeNs`/`witnessNs`
    are the wall time of those queries.

- c1e3e70: Break the library `writeFile` behind each profiled mount commit into
  sequential sub-phases. With `--mount-profile` (or a backend `profile` sink),
  `node-daemon.ndjson` now also holds `writeFile.*` records: `prepare`,
  `resolvePath`, `readHeads`, `hash`, `loadBase`, `chunk`, `touchChunks` (W1
  dedup probes, witness queries and chunk puts, with counts, bytes and dedup
  skips), `guard`, `versionPut`, `cacheApply`, `verifyChunks` (W2),
  `resolveParent`, `namingPut` and `result`. They carry a `writeId` that joins
  them to their `mount.target.writeFile` record, lie inside it, and are
  contiguous, so they partition the call instead of adding to it. `versionPut`,
  `namingPut` and each chunk put time one whole `Documents.put`; signing, log
  append and indexing inside it are not separated. The summary script adds a
  "writeFile breakdown" table (per sub-phase p50/p95 per write and share of
  `writeFile` time).

    The request is a live function in the write options, so the backend passes it
    only to `SharedFsHandle` and the artifact-ignore wrapper while they keep their
    default `writeFile` delegation (a private opt-in). Every other target,
    including a third-party custom mount target, sees exactly the unprofiled
    options. The summary counts sub-phase
    gaps and incomplete chains (for example records dropped by a full profile
    writer) and keeps those writes out of its tables. Profiling stays off by
    default: an unprofiled write only checks that the internal option is absent and
    reads no clock.

## 0.13.17

### Patch Changes

- cfa9c2f: Add opt-in mounted-path profiling. `peerbit-fs mount --mount-profile <dir>`
  writes `node-daemon.ndjson` (IPC backend service, one `mount.localCommit`
  record per flush/fsync/release/truncate fence, and the nested target
  `writeFile`) through a bounded asynchronous writer that drops and counts
  records instead of slowing the mount, and ends with a summary record. Records
  carry a schema version, Unix-nanosecond start anchors, failure codes, and the
  IPC request id and connection port needed to join them with the native
  adapter's records. The library exports `openSharedFsMountProfileFile` and
  `createSharedFsMountProfileWriter`. Profiling is off by default and adds only a
  sink check when disabled.

    The CLI asks the external adapter for `native-adapter.ndjson` through the
    `PEERBIT_SHARED_FS_NATIVE_PROFILE_FILE` environment variable, so adapters built
    before this change ignore it and mount unprofiled. Native callback, IPC queue,
    and round-trip records require a native adapter release that includes this
    change.

- 4a450e7: Resolve paths in wide directories that have not been listed with an exact `(parent, name)` index query instead of reading the whole directory. A lookup in a directory that is not known to be wide reads it with a bounded query (at most 2,049 naming rows, using the existing directory index). If the directory fits, it is cached whole exactly as before. If it does not, it is remembered as wide, and it and later lookups use exact-slot queries, so a cold `stat` in a wide directory costs about 2,000 rows plus one small query instead of a full directory scan. Exact-slot results are kept in a separate bounded cache: at most 4,096 slots, 16,384 rows and about 8 MiB (estimated). A name history too large for that cache is still returned in full, just not cached, and never evicts other entries. Filesystems without wide directories never create the extra index that exact-slot queries need. Waiting lookups at the 64-query cap are admitted in FIFO order, and identical lookups share one query. Results are unchanged.

## 0.13.16

### Patch Changes

- 475d60f: Compact emitted JavaScript whitespace while preserving declarations, source maps, module surfaces, and the CLI shebang.
- dbf5321: Plan garbage collection over deep version and naming histories without
  recursion. The common-ancestor walk used one stack frame per history level and
  threw `RangeError` at a few thousand levels, and it kept a full ancestor set for
  every document. It now walks each head's ancestors with an explicit stack.
  Retirement decisions for acyclic histories are unchanged.
- 31356ed: Remove redundant head filtering and row conversions when assembling writeBatch results. Returned version fields and head flags are unchanged; publication ordering and chunk-presence repair are unaffected.
- dd79d42: Trim implementation comments from the published JavaScript and source maps while preserving API documentation in the declaration files.
- a7eb210: Release watcher and changeset lifecycle state promptly on close, detach abort
  listeners, and cancel superseded retry timers.
- 630ac12: Add experimental, generation-isolated Merkle v1 block and content-root codecs,
  codec-local structural verification, bitmap helpers, and cross-runtime golden
  vectors as the first bounded random-write storage slice.
- e30a8d4: Define the generation-isolated Merkle v1 file-version wire model and its
  strict, derived reverse-index projection, bounded canonical decode APIs, and
  cross-runtime golden vectors.
- fde5d3f: Add an opt-in, generation-isolated Merkle v1 exact-range read session with
  fail-closed block verification, authenticated sparse holes, bounded verified
  LRU caches, cancellation-safe concurrent fetch coalescing, and structural work
  counters.
- 31356ed: Adopt the coherent published Peerbit 5.4.6 cohort: Documents 15.1.7, Shared
  Log 16.0.36, Program 6.0.64, Trusted Network 6.0.138, RPC 6.2.0 and PubSub
  5.4.9. Since the 5.3.35 cohort this brings upstream indexed-query policy
  compatibility, cooperative receive shutdown, subscription lifecycle and routing
  fixes, stopped pubsub idle timers, and opt-in persisted-delivery, query and RPC
  diagnostics. The shared-fs storage format, replication policy, writer
  authorization and persisted-disposal acceptance requirements are unchanged.
- 31356ed: Reduce work and temporary allocations when matching artifact-ignore rules without directory globstars, while preserving ignore verdicts and subtree boundaries.
- 31356ed: Reject trust checks invalidated by a local trust-graph change or retirement of their filesystem open, preventing stale positive or negative verdicts from refilling the cache. Keep stable verdict caching and trust invalidation active while already-admitted writes drain during close, and fail closed without retrying an invalidated admission. This closes a downstream cache race, not the separate distributed revocation-convergence window.
- c26a600: Bound per-node cache epoch metadata under high-cardinality filesystem churn.
  Epochs are evicted in batches only after advancing a global generation, so an
  in-flight row-cache fill cannot mistake a pruned counter for an unchanged node
  and install stale metadata. The generation also remains monotonic across a
  same-program reopen, preventing an old public read from populating fresh
  lifecycle caches.
- a05b7c1: Remove unused recursive history-depth calculations from naming and content
  head resolution. Preserve head and conflict-winner ordering while avoiding
  stack overflow on deep, reverse-ordered histories.
- a7279fb: Add `readFileWithVersion(path, { mode })`, which returns verified bytes with the
  id of the version actually read, the visible head, all current heads and
  whether an ancestor was substituted for an unavailable head. The `"exact"` mode
  never substitutes and throws `SharedFsVersionUnavailableError` (code `EIO`),
  matching exact-version mount reads. `readFile()` returns the same bytes as
  before. The artifact-ignore `rulesFileAuthors` gate now checks the advisory
  author of the rules-file version it installs, so an unavailable allowed head can
  no longer cause rules from an unchecked ancestor to be installed.
- 31356ed: Upgrade Shared FS to the coherent Peerbit persisted-readiness and cold-open
  cohort. Forward advisory SharedLog open/profile spans through the existing
  telemetry surface, migrate durability tests to the public exact-entry readiness
  waiter, and require caller-exclusive upstream block-store safety metadata in
  addition to the Shared FS ownership assertion before physical snapshot segment
  reclamation.

## 0.13.15

### Patch Changes

- ac1ed98: Optionally include snapshot-consistent stat metadata in Shared FS directory
  entries and publish native adapter binaries that request it only when cgofuse
  can use readdir-plus on Linux FUSE 3 or WinFsp, avoiding per-entry IPC lookups
  without bloating compact listings on other mounts.
- 19e001f: Negotiate binary IPC v2 with the native Go adapter so read and write payloads use bounded raw frame bodies while preserving JSONL v1 compatibility and fail-closed no-replay semantics. Publish matching rebuilt native adapter binaries with the CLI patch.

## 0.13.14

### Patch Changes

- 2672fa4: Bound IPC frame buffering under adversarial stream fragmentation while preserving
  the existing JSONL wire protocol, and document the negotiated binary v2 protocol
  planned for native adapters.
- e987ba9: Bound native-mount JSONL request and response frames, process each adapter
  connection serially with write backpressure, and isolate malformed clients.
  The CLI patch publishes matching rebuilt native adapter binaries.
- c73663e: Make baseline benchmark runs use reproducible unique byte corpora, measure only
  filesystem I/O with high-resolution timers, and clean up only owned benchmark
  paths.
- 69f62f9: Ship a self-contained Apache-2.0 license with both Shared FS packages. Exclude
  the CLI's internal cross-OS CI driver from its tarball and accurately declare
  the executable modules that have import-time side effects.

## 0.13.13

### Patch Changes

- 263f30e: Add an exact-conflict-fenced directory merge repair that reparents observed
  direct children without changing node identities, preserves destination child
  collisions, and exposes the action and structured result through the CLI.

## 0.13.12

### Patch Changes

- 4f63d3a: Schedule joined-replica write-readiness checks directly on the required quiet
  deadline, then revalidate after the minimum independent-check gap. This removes
  up to two seconds of timer quantization without shortening the five-second
  settled-view window or weakening remote-replica, synchronizer-idle, durable
  marker, cancellation, and lifecycle checks.

## 0.13.11

### Patch Changes

- 4e6e4e2: Harden snapshot segment-ledger locking and recovery. Lifecycle cancellation now reaches contended publish and reap ledger writes, existing ownerless lock paths fail closed on POSIX, and deterministic lock/fault checkpoints cover stale-owner races, atomic replacement, and process-crash recovery.

## 0.13.10

### Patch Changes

- 509b0ed: Gate snapshot segment deletion on an explicit store-exclusive block-store
  contract while keeping snapshot publication available for shared and unknown
  custom stores.

## 0.13.9

### Patch Changes

- 9cb4d97: Add operator-grade conflict inspection and resolution commands. The CLI now
  lists content and naming conflicts in stable JSON, resolves selected content
  heads and explicit namespace actions from full write-ready replicas, and
  optionally reports both conflict classes through machine-readable status
  output. Naming resolution adds an observed-topology fence, and repeated delete
  actions now acknowledge newly visible delete-vs-edit content heads instead of
  quiescing too early. Naming actions revalidate the complete observed conflict
  topology, while status and listing JSON distinguish verified snapshot coverage
  from off, observer, plain-join, and changing partial views. Guarded delete and
  restore actions no longer absorb content heads that arrive after their final
  validated snapshot.

## 0.13.8

### Patch Changes

- 102b5fa: Serialize filesystem lifecycle transitions and drain admitted write, disposal,
  snapshot, and garbage-collection critical tails before storage closes. Persist
  snapshot segment ownership through a locked, atomic, fsynced ledger and recover
  or fail closed when reclamation races concurrent document updates.

## 0.13.7

### Patch Changes

- e6616a8: Add an exact node-guarded remove/rename capability for native mounts, including
  typed compare-and-set mismatches, atomic replacement event publication,
  artifact-ignore forwarding, active descendant binding, and detached open-file
  handling after unlink or replacement.
- 83325b3: Share one backend-local open-file state across descriptors for the same file identity. Sibling reads now observe buffered writes and truncation immediately, backend-local appends allocate from one logical length, provisional creates share one expected-absent commit chain, and overlapping flushes coalesce without manufacturing local conflict heads. `fsync` and `release` use bounded generation cutoffs so later sibling writes cannot starve a fence, verified read snapshots are loaded once per live state, and the state is discarded after its last descriptor closes. Typed existing-node mismatches quarantine stale state across later path repair, while zero-byte writes no longer extend or dirty files.

## 0.13.6

### Patch Changes

- 3f84891: Correct shared mount-backend flag handling and the external cgofuse adapter on Linux, macOS, and WinFsp: enforce descriptor access, require explicit creation, bind nested creates to the exact parent directory node, honor append and exclusive flags, materialize read-only creates, reject read-only truncation, forward cgofuse callback flags, preserve existing files during Mknod and the conservative fuse-native create shim, atomically identify expected-node and create-parent fence losses, serialize overlapping local creates and namespace transitions, and prevent buffered creates from resurrecting paths across mkdir, remove, or either side of rename. Failed one-shot Mknod releases now discard their unreachable local reservation while normal handles retain retryable buffered data. The fuse-native create callback does not expose the caller's flags and retains the documented conservative limitation; WinFsp translates Windows create semantics before the cgofuse callback.

## 0.13.5

### Patch Changes

- 56df5fc: Reuse SharedFileSystem's target-verified exact-version snapshot when opening an existing file for native-mount writes, removing the mount's duplicate whole-file SHA-256 pass without changing chunk or whole-file verification. Custom mount targets retain the legacy local-hash fallback unless they explicitly implement the versioned verified-read capability.

## 0.13.4

### Patch Changes

- 08653c2: Delegate native-mount commit hashing and exact-head no-op checks to capable SharedFS targets, avoiding one redundant full-file SHA-256 pass on version-creating commits while preserving legacy target behavior.

## 0.13.3

### Patch Changes

- 62104e4: Reduce large mount-write peak memory by transferring exact-sized immutable commit buffers to trusted targets and detaching on later handle mutation, while preserving isolated copies for custom targets by default.

## 0.13.2

### Patch Changes

- cd4bc22: Reuse one serialized IPC connection for each external native mount session, reconnect only after surfacing a transport failure, make mount startup and IPC-server shutdown terminate retained resources, and add portable transport benchmarks across metadata and 4 KiB through 1 MiB payloads.
- 92cb810: Return isolated byte snapshots from mount reads and remove redundant buffer copies from native IPC encoding and decoding.

## 0.13.1

### Patch Changes

- e8762e4: Fence mounted `fsync` and `release` across concurrent buffered writes so every
  buffer mutation accepted before the fence is included in a published stable
  generation, and late writes to a closing handle fail instead of disappearing.
  Add a portable forced-process-termination campaign that reopens a disk-backed
  `fsync` result and both remote custodians after a persisted `minAcks: 2`
  disposal barrier, while documenting that process recovery is not a universal
  host power-loss guarantee.

## 0.13.0

### Minor Changes

- cf0d415: Add opt-in, exception-isolated cold-join telemetry for snapshot discovery,
  fetch, overlay convergence, synchronizer idle, fallback, and write readiness.
  Gate the repeatable cold-join benchmark behind an explicit environment flag.
- 5967703: Fail closed on fresh-join writes until a full replica has a settled initial
  view, expose retryable write-readiness APIs and EAGAIN across mount adapters,
  and make writable mount commits use the exact visible version with a path/node
  compare-and-set so replacement races cannot overwrite the new file. Add an
  audited one-time legacy-replica trust workflow; keep partial-write recovery
  session-only and block it from snapshots, GC, ACL changes, and disposal.
  Persist readiness transitions with crash-safe, synchronized fail-closed
  sidecar updates and recognize same-log replicators reached through relays, not
  only direct neighbors.

    Fence live trusted-writer grants and revocation tombstones alongside filesystem
    content during durable machine disposal, and cancel/join cold-bootstrap work so
    close and same-instance reopen cannot leak late state changes.

### Patch Changes

- 63b553f: Retire verified cold-start snapshot overlays after the existing 300 ms removal
  quiet window instead of waiting for the next five-second supersession sweep.
  Fence retirement queries and timers across close and reopen generations.

## 0.12.0

### Minor Changes

- c6b102d: Add persisted per-entry machine-disposal barriers and the
  `peerbit-fs prepare-disposal` workflow, with explicit safe-disposal reporting
  and receipt-scope caveats.

## 0.11.0

### Minor Changes

- ef25101: Unattended resource lifecycle: scheduled GC, naming-compaction unstarving, and snapshot segment reclamation.
    - Scheduled garbage collection on full replicas (default every 6 h, jittered,
      first runs spread so fleets never herd; disable with `gc: false`). The
      executing half of the two-run chunk/purge barrier chains automatically once
      candidates mature, anchored to the recording run's start so it can never
      fire early. Gates: bootstrap phase, peer evidence on unverified replicas,
      the manual-run mutex, and a courtesy deferral while a snapshot publishes.
      Failures back off exponentially and surface as gc:error events; successes
      as gc:run. New gcStatus() accessor; scheduled run options are allowlisted
      (dryRun, nowMs, and immediate chunk sweeps are stripped with a warning).
    - Naming compaction no longer starves under active heads: the gate is now
      per-head arrival stability (visible locally for namingHeadStabilityMs,
      default 1 h, backdate-proof) instead of every-head author age; retired
      events still stay past namingGraceMs by both stamps. A per-node batch cap
      (namingCompactionBatchLimit, default 500, shallowest-first with the
      fixpoint re-run) bounds upgrade-day delete bursts. The resurrection guard
      gains a split-flush damper so reordered mid-chain deletes from a
      compaction burst cannot plant permanent spurious heads, while genuinely
      lagging peers keep full resurrection protection.
    - Superseded snapshot segment blocks are reclaimed after a grace period
      (snapshot.segmentReclaim, default 3 h, floored at the bootstrap staleness
      cap). Only positively recorded own segments are ever deleted, re-verified
      at deletion time against every locally known live manifest, with a
      generation-CAS side-state ledger so CLI and daemon writers never lose
      records and publish intent recorded before any throw-capable step.
      GcReport gains segmentBlocksDeleted and reclaimedSegmentBytes; the CLI gc
      report prints them and status/mount show the schedule state.
    - Fixes a pre-existing indexing bug: replicated bootstrap manifests indexed
      with an undefined kind (class initializers are bypassed on
      deserialization), leaving other authors' manifests invisible to kind
      queries on non-author replicas.

## 0.10.0

### Minor Changes

- 32a42ec: Writer revocation: `revokeWriter(publicKey)` on the handle and `peerbit-fs revoke <address> <public-key>` remove the caller's outgoing trust edge, so de-provisioned machines lose write access as each replica's trust-graph copy converges. Built on trusted-network 6.0.101's owner-authorized revocation, which also closes the admin-grade delete hole (a trusted member can no longer remove trust edges it does not own). Revocation is not retroactive: pre-revocation documents remain, and a writer trusted through another live path stays trusted until every path is revoked (the CLI warns when that is the case).

    Also upgrades the engine cohort to peerbit 5.3.34 / document 15.0.15 / shared-log 16.0.14, and re-measures the crash-then-join scenario: upstream's stale-provider rotation removes the old total-unavailability failure even without our connected-peers fetch routing, but 1 in 4 unrestricted joins still hit an ~80s delivery-timeout tail, so the routing restriction stays (consistent ~0.2-2s joins).

## 0.9.0

### Minor Changes

- d3afda2: Write-set barriers: `writeBatch(entries, { manifest: true })` publishes an inner-signed changeset manifest recording the batch's exact membership, committed after every member so a crashed prefix never certifies. Any replica gates on the turn with `awaitChangeset` — resolving when every member document has been admitted locally. Store salt v8 -> v9 (new document kind): recreate filesystems and upgrade all peers together.
    - Honest verdicts: historic turns whose members were garbage-collected resolve "collected-or-incomplete"; unknown ids time out (default 30s) with the full status attached to the error.
    - `changesetStatus()` snapshots the same view; `watchChangesets()` streams manifest arrivals and once-per-transition completions, queued during a bootstrap overlay so a triggered read always sees the whole turn.
    - Manifest-scoped barriers are unforgeable: member ids are unguessable 32-byte identities bound under the manifest's inner signature, so no other writer can satisfy or extend the barrier.
    - Same-changesetId retries after a crash are safe: no-op entries adopt the young documents that already satisfy them (48h adoption horizon, the GC grace floor), and applied edits and deletes adopt their young naming context.
    - Hostile manifests are bounded at ingest (payload/member caps, store binding, authenticated author mirrors, 1h future-clock skew); manifests retire by local arrival age in `collectGarbage` (`GcReport.manifestsRetired`).

## 0.8.0

### Minor Changes

- b09682c: Change notification: `fs.watch(path?, options?)` subscribes to
  filesystem-shaped events for a path or subtree, replacing polling as the way
  embedders observe a live multi-party filesystem.
    - Events are transitions of the view the read API serves: `created`,
      `modified`, `deleted`, `renamed` with `path`/`oldPath`, `nodeId`,
      `parentId`, `kind`, the visible `versionId`/`contentHash`, write-set
      attribution (`changesetId`, `author`, `origin: "local"|"remote"`), and a
      `cause` tag (`data`, `policy`, `overlay-timeout`, `snapshot`).
    - Delivery is batch-shaped: one settle window (`settleMs`, default 20 ms;
      `0` = microtask latency with `maxSettleMs` as the liveness cap) coalesces
      churn, so a whole `writeBatch` typically arrives as one batch with per-node
      net transitions. Applying a batch in order to a path-keyed mirror
      reproduces recursive `list()`; a directory `deleted`/`renamed` carries its
      subtree (descendants get no individual events).
    - The watcher maintains a per-subscription materialized view diffed through
      the same winner pipeline as `list()`/`stat()` (extracted as
      `listByParentId`/`resolvePathDetailed`), so late-arriving causal history
      that flips a winner surfaces as the correct rename/modify/delete — and
      garbage collection, history retirement, and resurrection-guard re-puts
      emit nothing. Removal-caused losses are quarantined until the guard
      settles (`guardHoldMs`) before an honest `deleted` is emitted.
    - Cold-start aware: a watcher attached before or during a snapshot-overlay
      bootstrap re-snapshots at overlay activation (`cause: "snapshot"`) and
      reports an unverified-timeout view shrink as `cause: "overlay-timeout"`.
    - Ignore-aware handles filter the stream through their own policy; a rules
      change reconciles the emitted stream with `cause: "policy"` events;
      `includeIgnored: true` bypasses. `initial: "snapshot"` delivers the
      existing tree as a first batch; `maxNodes` bounds the view (typed
      `EWATCHLIMIT` error); `AbortSignal` and async iteration are supported,
      and slow consumers get composed batches (bounded memory, never a stale
      mirror). `SharedFsHandle.close()` closes that handle's watchers only.

    No store schema change and no salt bump: peers with and without the watch
    layer interoperate freely; the hot-path cost with no watchers is one null
    check per change burst.

### Patch Changes

- 69915dd: Upgrade the Peerbit cohort to peerbit 5.3.33 / @peerbit/document 15.0.13
  (shared-log 16.0.13 with batch signature verification under application
  authorization, indexer-sqlite3 3.0.18 with ordered write sessions, program
  6.0.54, trusted-network 6.0.99) and rebaseline the multi-party workload.

    Measured on the 2,000-file / ~6,200-document cold join (three instrumented
    runs per cohort, identical instrumentation): complete convergence median
    12.7s → 9.6s (~25% faster) with ~24% less joiner CPU and 1.9x faster SQLite
    insert statement time; receive-batch shape (13 batches, p50 ~84 docs) and
    message counts unchanged, so the gain is genuinely per-entry ingest cost —
    consistent with upstream's 21.5% elapsed improvement claim. The 500-file
    live-join case (ten counterbalanced runs per cohort) is unchanged within
    noise and revealed a pre-existing bimodal structure on BOTH cohorts (~0.8s
    fast path vs 3-4.5s slow path) now reported upstream.

    No shared-fs code change; full suite green. The install recipe matters:
    pin the whole cohort (including program/trusted-network) before installing,
    never run `pnpm dedupe` (it evicts the subtree peerbit copy and splits the
    class registries — replication silently drops every document).

- 1d7fdbc: Internal read-path extraction: list() and resolvePath() now delegate to a
  shared winner pipeline (listByParentId / resolvePathDetailed), and the
  in-memory row shapes carry the changesetId the index rows already store.
  Behavior-preserving; groundwork for the change-notification layer.

## 0.7.1

### Patch Changes

- ea3279a: Upgrade the Peerbit cohort to peerbit 5.3.32 / @peerbit/document 15.0.12
  (shared-log 16.0.12, indexer-sqlite3 3.0.17, program 6.0.53, trusted-network
  6.0.98) and rebaseline the multi-party scenarios on the new engine. No
  shared-fs code change; full suite green (89 library + 9 CLI tests).

    Measured on the standing scenarios, old cohort → new cohort, same machine:
    - Plain 2,000-file / ~6,200-document cold join: converge 5.14s → 3.48s wall,
      6.48s → 4.40s joiner CPU (~1.5x). The SQLite-batching engine win reaches
      the join at roughly one third of its microbenchmark headline: joiner-side
      INSERT statement time fell 7.33s → 2.21s (3.3x) under identical
      instrumentation, but per-entry signature verification and decode now
      dominate, so the 4.96x index-engine result does NOT translate 1:1.
    - 100-file write burst: 137ms → 113ms sequential median, 67ms → 51ms as one
      write batch.
    - 60-file remote convergence: 0.6–1.0s → 0.5–0.8s, zero timeout incidents in
      every round on both cohorts.
    - Dead-provider scenario (a fully converged replica crashes, then a cold
      peer joins via the live donor): on the old cohort the join was IMPOSSIBLE —
      the program-manifest fetch hit the 30s delivery timeout four times in a
      row (>120s, both with and without the connected-peers fetch routing, which
      never covered the Program.load path). On the new cohort the same join
      opens in 2.1s and converges in 7.4s. The connected-peers routing
      (`remote.from`) is retained: with it disabled the join still succeeds but
      takes 63s to first read, so upstream's reachable-provider prioritization
      removes the unavailability, not the whole penalty.
    - Cross-network relayed joins and live write→visible latency: unchanged
      (~11–12s and ~16ms respectively).

## 0.7.0

### Minor Changes

- 56edf8d: Artifact ignores: keep derivable, high-churn build trees out of the
  replicated store, in two tiers chosen by what can be deterministic.
    - Sealed tier (ingest): an immutable `sealedIgnoredNames` list on the
      program — part of the store address, so identical on every peer
      forever — rejects DIRECTORY basenames (default `["node_modules"]`) at
      ingest, replication-order-independent. The canonical catastrophic
      flood bounces fleet-wide before any replication, index, GC or
      snapshot cost is paid. Files with sealed names stay legal; changing
      the sealed list means a new filesystem. Names under `.peerbit-` are
      now reserved for control surfaces at ingest too.
    - Policy tier (write/view): a per-open ignore policy — gitignore-subset
      patterns (prefix-closure semantics: every rule is a subtree boundary;
      no negation by design) from open args plus the replicated
      `/.artifactignore` file, read strictly as data with validate-compile-
      swap and last-good fallback. The wrapper rejects writes into ignored
      paths (typed `EIGNORED`), refuses boundary-crossing renames
      (`EXDEV`), skips-and-reports batch entries under `onIgnored: "skip"`,
      hides (or annotates) leaked store entries in views while keeping them
      readable by exact path, and always surfaces boundary-path conflicts.
      The contract, pinned by tests: a peer's mutable policy may influence
      what it WRITES and SHOWS — never what the store ACCEPTS, RETIRES,
      RESURRECTS, or SNAPSHOTS, so divergent configs can only waste
      resources, never corrupt shared state.
    - Bootstrap window: snapshot manifests carry the publisher's effective
      patterns as signed advisory rules, installed into a joiner's matcher
      at manifest-accept time — before any content lands — until the real
      rules file is readable.
    - New surface: `ignore` and `sealedIgnoredNames` open options,
      `ignoreCheck()` / `ignoreStatus()`, `ignore:rules-changed` /
      `ignore:rules-file-degraded` / `ignore:rules-file-conflict` events,
      `ARTIFACT_IGNORE_STARTER` pattern set, `WriteBatchResult.skipped`,
      `SharedFsEntryInfo.ignoredLeak`.

    The machine-local overlay ("divert" mode), hygiene tooling for
    already-leaked trees, and mount-tier passthrough are staged follow-ups.
    Schema note: program schema extended and manifests widened; store salt
    bumped to /shared-fs/v8. Recreate filesystems and upgrade all peers
    together.

## 0.6.0

### Minor Changes

- 1a35ea3: Cold-start bootstrap: a new party opening an existing filesystem reaches a
  readable, winner-correct tree in about a second, independent of log size,
  then converges to a normal full replica in the background.
    - Trusted full replicas periodically materialize their retained HEAD
      state (all naming heads including deletes, all version heads, no
      history, no chunks) into content-addressed segments plus a signed
      manifest (`snapshotWrite()`, automatic publication on long-running
      replicas, `peerbit-fs snapshot` for one-shot use).
    - A cold joiner discovers the newest manifest, verifies the inner
      signature against its OWN trust graph, re-hashes every fetched segment
      against the signed manifest, structurally validates every document,
      and serves reads from an in-memory read-through overlay — nothing
      bootstrap-vouched ever enters the log, index, or block store. Segment
      count adapts to snapshot size and fetches route to currently connected
      peers only, so joins stay fast even when the replicator set carries
      dead ex-members; content streams lazily through the existing
      hash-verified remote chunk fetch.
    - The overlay retires per document (arrival, removal, or supersession
      proven by a causal descendant); on verified retirement the caches are
      cleared and the resurrection guard arms. Until then the guard stays
      disarmed and garbage collection is gated, and a persisted marker keeps
      both across a crashed bootstrap. Every failure falls back silently to
      a plain join (`bootstrap: { mode: "require" }` throws instead).
    - Whole-store conflict/changeset scans throw a typed
      `BootstrapPendingError` while the overlay is active (pass
      `{ allowPartial: true }` for partial-index results). New surface:
      `bootstrapStatus()`, `awaitBootstrapConverged()`, `bootstrap:ready` /
      `bootstrap:converged` events, `bootstrap` and `snapshot` open options.
    - Fixed in passing: remote chunk fetch was silently disabled on every
      peer that opened an existing address with default options (a field
      initializer bypassed by deserialization), and empty remote answers are
      now retried within the configured fetch budget instead of failing the
      read while the serving peer is saturated.

    Measured (2000 files / 4201 head documents): tree readable 1.2s after
    open with the entire log still pending, first lazy content read 1.7s,
    background convergence 6.3s — versus 3.1s to readability on a plain join,
    a gap that grows linearly with retained history.

    Schema note: new bootstrap-manifest document kind; store salt bumped to
    /shared-fs/v7. Recreate filesystems and upgrade all peers together.

### Patch Changes

- 8b65660: Fix a cache fill/event race: the per-node row caches computed a fill epoch
  but never checked it, so a cache-miss fill whose row query raced a
  concurrently arriving document could install a stale bucket that silently
  hid the superseding row (a newer version or rename) for as long as the
  bucket stayed warm. Fills now install only when the node's epoch is
  unchanged across the fill's awaits, matching the directory-sweep cache.
- 32c6681: Cold-join accelerators: roughly halve the time and CPU a new party spends
  replicating an existing filesystem.
    - Raw exchange-heads sync is enabled on the entries store: senders ship
      raw entry blocks and the receiver batch-computes content addresses and
      batch-verifies signatures (using the wasm verifier when available),
      marking entries preverified. Negotiated per connection with a
      compatible fallback; per-document validation still runs unchanged.
    - Trust verdicts are memoized: the trust-graph reachability check ran
      once per replicated document for a handful of distinct signers. Positive
      verdicts live until any trust-graph change flushes the cache (so
      revocations apply immediately); negative verdicts expire after one
      second so writers whose trust relation is still replicating are
      retried.

    Measured on the multi-party cold-join benchmark (2000 files, 6200
    documents): full convergence 6.0-7.1s before, 3.1s after, with receiver
    CPU halved.

## 0.5.0

### Minor Changes

- 30776f7: Write batches: apply a multi-file change set as one unit with a queryable
  changeset identity.
    - `writeBatch(entries, { changesetId? })` applies many writes and deletes
      together: parents are resolved once against a shared overlay (missing
      directories are created), chunk-dedup probes and chunk IO are batched
      across the whole set — measured ~40% faster than sequential writes for
      a 100-file change — and unchanged-content entries are skipped for free.
      Batches are serialized per instance, conflicting paths (one entry's
      path under another's) are rejected up front, and directory deletes
      throw EISDIR rather than silently skipping.
    - Atomicity contract: per file always — chunks land before the version
      that references them, and a new file's naming event lands last, so a
      crashed or replicated prefix never shows a partially present new file.
      Across entries the batch is not transactional: edits become visible as
      their versions land. Delete events are appended after all creates, so
      intermediate states preserve data (a delete+create rename never
      transiently shows neither file).
    - Every applied version and naming event carries the batch's `changesetId`
      (generated when omitted, bounded 1-256 chars at ingest), projected into
      the index and queryable on any peer via
      `versionsByChangeset(changesetId)` — a commit-like handle over
      multi-file changes for tracking and review flows. The identity is
      advisory attribution among trusted writers, and the record is a view
      over retained history that shrinks as GC retires superseded versions.

    Schema note: index projection widened; store salt bumped to /shared-fs/v6.
    Recreate filesystems and upgrade all peers together.

## 0.4.0

### Minor Changes

- 4033782: Garbage collection: bounded version history, naming compaction, and real
  chunk-byte reclamation — explicit-only, converging, and layered against data
  loss.
    - `SharedFsHandle.collectGarbage(options)` / `peerbit-fs gc <address>`:
      retires superseded file versions (always keeping current heads, the newest
      `keepVersions`, everything younger than retention/grace, conflict-recoverable
      versions, and in-flight reads), compacts settled per-node naming histories,
      purges fully-deleted nodes after a barrier, and deletes chunks no surviving
      version references. `--dry-run` and `--json` supported.
    - Safety stack: winner selection now reads a stored causal depth (validated at
      ingest), so compaction can never change visible winners on any peer; plans
      are pure functions of the local set with a grace-closure fixpoint (deleting
      history can never promote spurious heads); a two-run ledger barrier means a
      freshly-bootstrapped or long-offline replica records candidates and deletes
      nothing; every deletion is head-verified with automatic restore on races;
      and every full replica runs a resurrection guard that re-puts any removed
      chunk still referenced, removed content head, or removed naming head.
    - Writers close the dedup/GC race: a chunk put is skipped only when a version
      younger than the skip horizon references it, presence is re-verified after
      every save, and partial replicas always re-put (`dedup: "off"` forces
      re-puts everywhere).
    - Restoring a deleted file now carries content (a fresh version reference) and
      fails loudly with ENOENT when nothing recoverable survives, instead of
      resurrecting a contentless ghost. Deletion tombstones are kept forever, so
      purges stay sticky against stale writers.
    - Honesty note: version/naming GC reclaims index rows and hot-path CPU;
      metadata deletions each leave a small permanent log tombstone. Only chunk
      GC reclaims real bytes, and by default it lags one run (the safety barrier).

    Schema note: breaking (store salt bumped to /shared-fs/v4; stored causal
    depth and a chunk reference index were added). Recreate filesystems and
    upgrade all peers together.

- 0682058: Index-served metadata plane with per-node row caches: flat hot-path latency
  under high-churn multi-party workloads.
    - Causal references, depths, sizes, content hashes and attribution are
      projected into the document index; head selection and path resolution run
      on index rows and, for warm nodes, entirely on in-memory row caches
      maintained from change events (local writes upsert directly). Reads resolve
      exactly the winning version document.
    - Measured on the new multi-party workload benchmark: stat/read of a file
      with 300 retained versions dropped from ~6.5 ms (linear in versions) to
      ~0.3–0.6 ms (flat); listing a directory containing hot files 6.7 ms →
      0.4 ms; 2000-entry directory listing 169 ms → 80 ms; cross-peer write→
      visible latency unchanged at ~16 ms.
    - New benchmark suite (multi-party-workload.test.ts) with budgets: hot-file
      version pileup, 100-file write bursts, wide directories, write→visible
      propagation, and 500-file cold joins — medians print to CI for trend
      tracking.
    - The dedup-skip witness horizon is configurable per deployment
      (`dedupSkipHorizonMs`, floor 5 minutes; all writers should agree), and GC
      retention clamps to horizon + grace — enabling short-retention
      deployments where files are saved hundreds of times a day.

    Schema note: breaking (index projection widened; store salt bumped to
    /shared-fs/v5). Recreate filesystems and upgrade all peers together.

## 0.3.0

### Minor Changes

- 88694a3: Causal naming: placement and deletion as an append-only event DAG.

    Naming is rewritten as per-node immutable naming events with causal parent
    pointers, mirroring the content version DAG. The LWW records
    (FileRecord/DirectoryRecord/DeleteMarker) are removed; wall clocks no longer
    participate in any convergence decision.
    - Content writes never touch naming: a concurrent rename can no longer be
      silently reverted by a save.
    - Concurrent renames of one node converge to a deterministic winner on
      every peer and are surfaced as a `multi-head` naming conflict.
    - Deleting a file records the content heads the delete observed; a
      concurrent edit the delete did not observe is surfaced as
      `delete-vs-edit` with the recoverable version ids —
      `resolveNamingConflict(nodeId, { type: "restore" })` resurrects the file
      with the edit intact. Concurrent-delete data loss is now recoverable
      instead of silent.
    - Concurrent same-name creates keep one deterministic visible winner; the
      shadowed node is surfaced as `duplicate-name` and healed with `move`.
    - Unreachable nodes (deleted parents, cross-move cycles) are surfaced as
      `unreachable` and healed with `restore`/`move`.
    - New APIs: `namingConflicts(path?)` and
      `resolveNamingConflict(nodeId, action)` with quiescent no-op semantics
      (concurrent identical resolutions converge without ping-pong);
      `SharedFsEntryInfo.namingConflict` flags contested paths.
    - Writing over a deleted path creates a fresh node; restoring the old
      node surfaces a deterministic duplicate-name conflict.

    Schema note: breaking. The store derivation salt is bumped so 0.2.x and
    0.3.x peers can never attach to the same log; existing filesystems must be
    recreated (addresses change) and all peers upgraded together. Mount-level
    surfacing of naming conflicts follows in a later release.

## 0.2.0

### Minor Changes

- e0d4d09: Content-addressed chunk storage.

    A chunk's id is now derived from its bytes (`chunk:<sha256>`) instead of being
    scoped to the version that wrote it. Consequences:
    - Identical content is stored and replicated exactly once — across versions of
      one file and across entirely different files. Rewriting a large file with a
      small in-place edit stores only the changed chunks (previously every save
      re-stored the entire file).
    - Saving identical content over a single unchanged head is a no-op at the
      library level: no new version, no chunks, nothing to replicate. Explicit
      `baseVersionIds` (conflict flows) still publish.
    - Files with repeated identical blocks store that block once and fetch it once
      per read.
    - Chunk documents are self-certifying: peers reject any chunk whose bytes do
      not hash to its id at replication time (`canPerform`), and reads verify
      again — a corrupt local copy is healed from remote peers when possible.
    - Chunks are sharing-safe (append-only, immortal), which is the precondition
      for garbage collection; a queryable chunk-reference index and the GC design
      itself remain future work.
    - Dedup trade-off, documented in the README: chunk ids reveal content
      equality, so anyone with the filesystem address can confirm whether known
      content exists in it.

    Schema note: the FileChunk document layout changed (dropped `versionId`/
    `index`). Stores written by 0.1.x and peers running 0.1.x are not compatible
    with this release; recreate filesystems and upgrade all peers together.

### Patch Changes

- 3c6d81c: Add a five-peer convergence test suite and a scaling latency guard.

    The multi-peer suite locks in the sync invariants that previously had no CI
    coverage: multi-chunk replication to all peers (the pre-0.1.0 fragmentation
    regression), deterministic convergence of concurrent same-name file and
    directory creates, agreed outcomes for delete-vs-write and rename-vs-write
    races, cold joins of access-controlled filesystems reading full history, and
    a no-torn-reads invariant while chunks replicate.

    The scaling guard grows the store 20x and fails if per-operation medians
    (stat, read, list, write) grow more than 4x — catching any return of
    O(store)-per-operation behavior long before it reaches the old linear cost.

## 0.1.0

### Minor Changes

- 83ed391: Make shared-fs metadata operations scale with the result instead of the store,
  and fix the mount write/truncate path.

    Performance and scalability:
    - Replace the full-store projection (which resolved every document — including
      all file chunk bytes — on every operation) with indexed queries on the local
      document index. `stat`/`readFile` latency is now flat as the store grows
      (measured 84.6 ms → 0.34 ms at 1600 files; per-file write cost during a bulk
      ingest dropped from ~53 ms to ~1 ms), and large files no longer slow down
      unrelated operations.
    - Chunk documents are fetched by id (bounded concurrency) and never scanned;
      chunk appends use unique puts and bounded concurrency.
    - Mount backend writes use a growable buffer with a logical length (O(n) for a
      sequential write instead of O(n²) copies; a 32 MiB sequential write loop went
      from 813 ms to 8 ms with flat per-write latency).

    Replication and durability:
    - Filesystem entries and the trust graph now default to a full replica
      (`replicate: { factor: 1 }`) with `keep: "self"`, so every mount serves the
      whole namespace locally and a writer never loses its own files to adaptive
      rebalancing. The CLI's previous cpu-limit replication default was a no-op
      that let the store shard across ≥4 peers, fragmenting the mounted view.
    - `readFile` falls back to the newest complete ancestor version when the
      visible head's chunks have not replicated yet, and can fetch missing chunks
      from remote peers (`remoteChunkFetch`, on by default).

    Mount correctness:
    - New `truncate(pathOrHandle, size)` across the backend, IPC protocol, the
      fuse-native wiring (`truncate`/`ftruncate`), and the Go adapter (which also
      fixes the `fh == ^uint64(0)` sentinel; non-zero truncates previously returned
      ENOTSUP and zero truncates silently committed stale bytes).
    - Numeric open flags are parsed with per-platform `O_*` tables (Darwin/Windows
      previously misparsed O_TRUNC/O_APPEND with Linux constants, corrupting
      overwrites through macOS/Windows mounts).
    - Flush/fsync/release commits are coalesced per handle and skip minting a new
      version when content is unchanged; mounted saves record the head versions the
      handle was opened from so concurrent remote edits become conflicts instead of
      silent overwrites; rename updates open handles.
    - Typed error codes (ENOENT/EEXIST/EISDIR/ENOTDIR/ENOTEMPTY/EINVAL) propagate
      through the backend, IPC, and both adapters instead of collapsing into EIO;
      the IPC server survives client aborts, validates operation names, and the
      client fails fast when a connection drops. Renaming a directory into its own
      subtree is rejected (it previously orphaned the subtree and could hang
      conflict scans).
    - `stat(path)` on the library handle and `SharedFsEntryInfo` now expose
      `versionId`/`headVersionIds`/`contentHash`; same-named concurrent creates
      resolve deterministically on every peer.

    Module-graph integrity: `@peerbit/shared-fs` now re-exports `Peerbit`, and the
    CLI constructs the client through it. Hoisted installs previously gave the CLI
    its own physical copies of the same `@peerbit/*` versions as the library, so
    message classes failed identity checks — peers connected but never exchanged
    replication info. Building the client from the library's module graph removes
    the split; the CLI no longer declares its own `peerbit` dependency and dials
    plain multiaddr strings.

    Dependencies: peerbit 5.3.25, @peerbit/document 15.0.6, @peerbit/program
    6.0.51, @peerbit/trusted-network 6.0.92, @peerbit/crypto 3.1.6. Note: the
    underlying replication protocol requires all peers of a shared filesystem
    address to upgrade together; 0.0.x peers will not exchange replication info
    with 0.1.x peers.

## 0.0.6

### Patch Changes

- bb5c9ac: Align Shared FS with the Peerbit 5.3.22 runtime cohort and Node.js 22 so trusted-writer keys and log entries share one package identity graph.

## 0.0.5

### Patch Changes

- c013794: Update peerbit dependencies to the native-move release (peerbit 5.3.0, @peerbit/document 13.1.0, @peerbit/shared-log 13.2.0). No code changes required — the release is API-compatible; native paths remain opt-in and off by default.

## 0.0.4

### Patch Changes

- 9b3932d: Refresh shared-fs dependencies to the Peerbit release that keeps
  `@peerbit/libp2p-test-utils` out of production installs.

## 0.0.3

### Patch Changes

- 4bae531: Document and test the lean npm install path using `--omit=peer` so Node.js CLI
  installs avoid optional browser and React Native peer packages.

## 0.0.2

### Patch Changes

- 6f2ec6e: Document the published shared filesystem install path, native adapter setup,
  platform prerequisites, and authenticated multi-machine mount flow.
