# Clockingham Palace

Clockingham Palace is an open-source, self-hostable table for storyteller-run social deduction games. The host runs on your computer, and everyone else joins from a browser. The storyteller is always the engine: the software records table actions and never decides rules, deaths, effects or wins.

## Install

Download the desktop app for macOS (Apple Silicon and Intel), Windows or Linux from [the download page](https://amadnesscorporation.github.io/ClockinghamPalace/).

## Adding characters

The app comes with one script, Issues Arising. To add more scripts and characters, open the Scripts section of the desktop app and choose **Add script or characters…**; what you add stays on that computer, through restarts and updates. Many people start from the community project [Released-as-Homebrew](https://github.com/GrayPockets/Released-as-Homebrew), which recreates released characters in a format the app can read. On its GitHub page choose **Code**, then **Download ZIP**, and unzip the file. In the desktop app, choose **Add script or characters…** and pick `Homebrew/CommunityResource/Released_Homebrew_CommunityResource.json` together with any script files from the project you want, such as the three base script files in the Original folder, in one pick; files picked together are added as one batch so the scripts find the characters they list. Then choose a script in setup. For characters, add only that Released file, not the per-script files beside it, which repeat the same characters under different ids.

Clockingham Palace is not affiliated with Released-as-Homebrew or with the game's publisher. Their files come under their own licence and terms, and this project includes none of them.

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

`npm start` runs the host with the tunnel on (`node packages/host/dist/cli.js --tunnel`), so remote players can join, with TURN off. To run the host with the tunnel and TURN on:

```sh
npm run start:turn
```

`npm run start:turn` runs `node packages/host/dist/cli.js --tunnel --turn`. To run only on your local machine without a tunnel:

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
- `--turn`: turn TURN on. Any of `--turn-url`, `--turn-user` or `--turn-pass` also turns it on.
- `--env-file <path>`: settings file to load instead of the repo root `.env` (a directory loads `<path>/.env`).
- `--tunnel`: start the cloudflared tunnel (and the ssh backup tunnel).

The host loads `.env` from the repo root at startup, or the file given by `--env-file <path>`, before reading `PORT`, `DATA_DIR`, STUN and TURN settings. Variables already set in your shell win over values in the file, and `.env` is never committed. At startup the host prints one `Settings file: <path>` line when a file is loaded, and one TURN line (`TURN: off`, `TURN: Cloudflare key` or `TURN: own server`), never any TURN values.

TURN is off by default: clients get STUN only and failed pairs use the WebSocket relay. With `--turn`, the host uses settings from the environment or flags:

- `TURN_URLS`: comma-separated static TURN URLs, with `TURN_USERNAME` and `TURN_CREDENTIAL` for credentials (or the `--turn-url`, `--turn-user` and `--turn-pass` flags).
- `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`: a Cloudflare TURN key pair, used instead of static `TURN_URLS`. Set one set or the other, not both.

If TURN is on with neither set, the host exits with a message naming the variables to add. Sample `.env` (never committed):

```sh
# Cloudflare TURN key pair (use this or the static settings, not both)
TURN_KEY_ID=
TURN_KEY_API_TOKEN=
# Own-server static TURN
TURN_URLS=turn:turn.example.com:3478
TURN_USERNAME=
TURN_CREDENTIAL=
```

## Links and players on phones

When the host starts, the terminal prints the local address, then `Tunnel:` and `Backup tunnel:` when the backup tunnel is available, followed by `Join link:` and `Host link:`. The Host link includes the `hostToken` and is for the storyteller only; keep it private. The Join link is for everyone else.

Players join from their phones by opening the Join link in the phone browser. They enter a name, then join or claim a seat. There are also options to join without a microphone or join as a spectator. No app and no account are needed.

## Desktop executable

Build a single host executable that needs no Node install:

```sh
npm run build
npm run desktop:build
```

This writes `clockingham-palace`, the tunnel program and its licence to `dist/desktop/` (or the directory given with `--out <dir>`). The executable serves the bundled client and pack, stores table data in the OS app data folder, and runs the bundled tunnel program.

## Desktop launch window

Run the desktop app from the repo root:

```sh
npm run desktop:app
```

The launch window lets you Start table and Stop table, shows the table name, the Join link and Storyteller link with Copy buttons, the primary and backup tunnel status, and a collapsible host log. Its Scripts section adds scripts and characters with Add script or characters…, exports scripts to the Downloads folder, and deletes scripts you added. Closing the window while a table is running asks first. It needs no accounts, keys or sign-up.

TURN is optional and off by default. Turn it on in the launch window under TURN settings and enter a Cloudflare TURN key ID and API token; they are kept in the OS keychain and passed to the host only while TURN is on, never written to disk in plain text or shown in logs.

The launch window checks GitHub Releases for updates at launch and from Check for updates, shows the new version and notes, and installs and restarts in one click. Updates are refused while a table is running. On macOS, a copy launched from a quarantined location is detected and asks you to move Clockingham Palace to Applications before updating.

## Tests

Run the tests with `npm test`. Picture comparisons are skipped outside the Playwright Linux image and CI, which checks behaviour only. On a machine with Docker, run `npm run test:screens` to compare pictures inside that image; add `-- --update-snapshots` to regenerate them. The `Baselines` workflow does the same when a PR gets the `update-pictures` label and commits the pictures to the PR branch.
