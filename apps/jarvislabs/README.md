# JarvisLabs — Executor App

A multi-region REST Executor app for [JarvisLabs](https://jarvislabs.ai) GPU cloud covering `IN2`, `IN1`, and `EU1` instances, Managed & Custom Serverless deployments, and the OpenAI-compatible Token Factory (`models.jarvislabs.net/v1`).

Agents can inspect account balance, live GPU availability/pricing, and templates, launch/pause/resume/rename GPU & CPU VM instances, deploy and manage serverless workers, manage filesystems, VPCs, and startup scripts, and run OpenAI-compatible inference. Destructive operations (destroying instances, deleting serverless deployments/filesystems/VPCs/scripts, and SSH key mutations) require explicit `user-approval`.

### Deploy

```bash
executor apps create --name "JarvisLabs" --files ./apps/jarvislabs
```

Link your JarvisLabs API key in Executor and load the bundled `jarvislabs` skill.
