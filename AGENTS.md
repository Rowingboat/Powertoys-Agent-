# Notes for maintainers and AI assistants

Read [`README.md`](README.md) first, then:

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — data flow, source map, state rules
- [`docs/EXTENDING.md`](docs/EXTENDING.md) — adding a new Agent adapter
- [`docs/PROTOCOL.md`](docs/PROTOCOL.md) and `protocol/agent-status.schema.json` — v1 contract
- [`docs/INSTALL.md`](docs/INSTALL.md) — toolchains, own signing, troubleshooting

Project rules:

1. Keep the PowerToys extension Agent-agnostic. A new tool should only need a
   `providers/<id>.json` writer; do not add tool-specific branches to C#.
2. Never copy prompts, tool arguments/outputs, file contents or credentials into
   snapshots or adapter state. Titles, task names, model ids and numbers only.
3. DSH waterfall listeners must return `await next()` unchanged; Claude hooks must
   print no decision and exit 0. Do not make an observer block an Agent.
4. `adapters/dsh/lib/{protocol,store,adapter-sdk}.mjs` are copies of `core/` for a
   self-contained DSH bundle. After editing core:
   `Copy-Item .\core\protocol.mjs,.\core\store.mjs,.\core\adapter-sdk.mjs .\adapters\dsh\lib\ -Force`
5. Release builds must stay free of builder-local paths: keep `DebugType=none`,
   `DebugSymbols=false`, deterministic build and `PathMap` for Release. Do not
   commit `.tools/`, `*.pfx`, `signing-*.txt`, PDBs or `bin/`/`obj/`.
6. Do not commit personal names, email addresses, home-directory paths, machine names,
   or the user's screen captures. Check before committing.
7. `SingleClickActivates` is a user's Command Palette setting. The default list
   interaction is click to select then Enter; don't change the user's setting from code.
8. If touching the extension, rerun:
   - `node tests/run-tests.mjs`
   - `dotnet run --project extension/tests/AgentStatusDock.Tests.csproj -c Release`
   - `extension/build.ps1 -Configuration Release -Package ...` when producing a release
9. Prefer the existing helpers (`core/adapter-sdk.mjs`, `bin/agent-status.mjs`) and
   keep new documentation links relative. README should stay short; details go in
   `docs/`.
