# Gemini Notebook — Executor App

A lightweight pure-REST Executor app for Google's `notebook.googleapis.com/v1` API over Google OAuth2, letting any Executor-connected agent manage Gemini Notebooks directly without browser automation.

It wires up listing, reading, creating, and updating notebooks as well as attaching web URLs, YouTube links (`createWeb`), plain text/Markdown (`createText`), and binary file uploads (`uploadFile`). The bundled `gemini-notebook` skill documents exact tool inputs and current v1 API limitations so agents use it cleanly.

### Deploy

```bash
executor apps create --name "Gemini Notebook" --files ./apps/gemini-notebook
```

Connect your Google OAuth2 account in Executor and load the bundled `gemini-notebook` skill.
