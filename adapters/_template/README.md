# New adapter template

`node bin/agent-status.mjs new-adapter <provider-id> --name "<Display name>"` copies
`adapter.mjs` into `adapters/<provider-id>/` and registers an initial offline snapshot.

The only required interface is the JSON snapshot described in
`../../docs/EXTENDING.md` and `../../protocol/agent-status.schema.json`.

The template imports `StatusAdapter` only as a convenience. A tool written in
another language can write the same JSON directly. A minimal Node adapter needs:

1. a unique `id` and display `name`;
2. a liveness mode (`heartbeat` + `ttlMs`, or `session`);
3. one session's `state` and optional details;
4. calls that mirror real tool events, not timers that pretend work;
5. `close()` / an offline snapshot when the tool exits.
