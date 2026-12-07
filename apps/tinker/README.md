# Tinker — Executor App

A REST and OpenAI-compatible Executor app for the Thinking Machines Lab **Tinker** API, authenticating with a Tinker API key.

Agents can check service health and capabilities, inspect training runs, list/download/publish/unpublish checkpoints, manage sessions, review billing and audit logs, and run OpenAI-compatible chat/completions against both base models and fine-tuned checkpoints. Checkpoint deletes and raw escape-hatch mutations are gated with `user-approval`.

### Deploy

```bash
executor apps create --name "Tinker" --files ./apps/tinker
```

Link your Tinker API key in Executor and load the bundled `tinker` skill.
