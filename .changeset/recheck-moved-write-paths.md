---
"@peerbit/shared-fs": patch
---

Recheck the file name and parent directories when a new save arrives during persistLocalWrites. This includes saves after another writer moves the file.
