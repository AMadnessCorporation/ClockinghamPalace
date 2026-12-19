# Clockingham Palace

Clockingham Palace is an open-source, self-hostable table for storyteller-run social deduction games. The host runs on your computer, and everyone else joins from a browser. The storyteller is always the engine: the software records table actions and never decides rules, deaths, effects or wins.

## Requirements

- **Node 22.5 or newer.** The host stores data with Node's built-in SQLite support, which is available from Node 22.5.
- **cloudflared** installed and on your `PATH` for the main tunnel. It needs no account or sign-up.
- **ssh** installed and on your `PATH` for the backup tunnel through localhost.run, when it is available.

## Start a game

Run these commands from the repo root:

```sh
npm ci
npm run build
npm start
```

`npm start` runs the host with the tunnel on (`node packages/host/dist/cli.js --tunnel`), so remote players can join. To run only on your local machine without a tunnel:

```sh
node packages/host/dist/cli.js
```

## Host options

Flags for the host:

- `--port <number>`: port to listen on (default `3000`, or `PORT`).
- `--data-dir <path>`: directory for saved table data (or `DATA_DIR`).
- `--name <table name>`: name for the table.
- `--seats <number>`: starting number of seats.
- `--stun <urls>`: comma-separated STUN URLs.
- `--turn-url <url>`: a TURN server URL.
- `--turn-user <username>`: TURN username.
- `--turn-pass <password>`: TURN password.
- `--tunnel`: start the cloudflared tunnel (and the ssh backup tunnel).

TURN is off by default; STUN servers are used unless you configure TURN. TURN environment options:

- `TURN_URLS`: comma-separated static TURN URLs.
- `TURN_USERNAME` and `TURN_CREDENTIAL`: credentials for static TURN.
- `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`: a Cloudflare TURN key pair, used instead of static `TURN_URLS`. Set one set or the other, not both.

## Links and players on phones

When the host starts, the terminal prints the local address, then `Tunnel:` and `Backup tunnel:` when the backup tunnel is available, followed by `Join link:` and `Host link:`. The Host link includes the `hostToken` and is for the storyteller only; keep it private. The Join link is for everyone else.

Players join from their phones by opening the Join link in the phone browser. They enter a name, then join or claim a seat. There are also options to join without a microphone or join as a spectator. No app and no account are needed.

## Tests

Most tests run with `npm test`. The seed-pack and generator tests download official role data at test time, so they need `OFFICIAL_ROLES_URL` set in the environment or in a repo-root `.env` file. When `OFFICIAL_ROLES_URL` is not set, those tests are skipped with a message saying so.
