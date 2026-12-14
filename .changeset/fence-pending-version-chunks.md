---
"@peerbit/shared-fs": patch
---

Make persistLocalWrites reject a pending version with a missing chunk and require a new receipt if the chunk is replaced during delivery. Overlapping calls on one instance now reject with EINVAL so a weaker wait cannot drain a stronger one.
