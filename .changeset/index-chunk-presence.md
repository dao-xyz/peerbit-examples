---
"@peerbit/shared-fs": patch
---

Check local chunk and version references without loading their payloads during garbage collection and recovery. An incomplete index read stops the check before a chunk can be treated as unreferenced.
