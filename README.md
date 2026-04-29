# Active Email Checker

Verify whether email addresses are real and active. Supports SMTP-based verification for non-Gmail addresses and Google Account Recovery automation for Gmail addresses.

## Features

- **Non-Gmail verification** — syntax check, DNS MX lookup, SMTP handshake (no email sent)
- **Gmail verification** — automated Google Account Recovery page via headless Chrome with stealth plugin
- **Gmail normalization** — strips dots and `+tags` (`jane.doe+promo@gmail.com` = `janedoe@gmail.com`)
- **Dual verification methods** — Recovery method with Signin fallback for Gmail addresses
- **Web UI** — single-page app with single/bulk check modes, progress bar, and CSV export
- **CLI mode** — process CSV files from the command line with resume support
- **OpenAPI spec** — available at `/openapi.yaml`

## Result Statuses

| Status | Meaning |
|---|---|
| ✅ Verified | Server confirmed mailbox exists or Gmail account was found |
| ❌ Invalid | Bad syntax, domain not found, or mailbox confirmed nonexistent |
| ⚠️ Uncertain | Server doesn't reveal mailbox status, CAPTCHA/block encountered, or error |

## Prerequisites

- **Node.js** 18+
- **Google Chrome** (or Chromium) installed at `/usr/bin/google-chrome-stable` (override with `CHROME_PATH` env var)

## Setup

```bash
npm install
npm run setup    # Opens Chrome to warm up a browser profile (browse some sites, then close it)
```

The `npm run setup` step creates a persistent browser profile at `.browser-profile/`. This profile carries cookies and browsing history, which helps avoid Google's automation detection. **Skipping this step will likely cause Gmail checks to be blocked.**

## Running

### Web UI

```bash
npm start        # Starts Express server at http://localhost:3000
```

Then open `http://localhost:3000` in your browser.

### CLI

```bash
npm run check                  # Process all CSV files in the input/ folder
node cli.js path/to/file.csv  # Process a specific CSV file
```

CSV files must have an `email` column. Results are written to `output/` with `status` and `detail` columns appended. Progress is saved automatically — Ctrl+C to pause, re-run to resume.

### Dev mode

```bash
npm run dev      # Starts server with --watch for auto-restart on file changes
```

## API Endpoints

| Endpoint | Method | Description |
|---|---|---|
| `/` | GET | Web UI |
| `/api/check` | POST | Verify an email (`{"email": "...", "gmailDisclaimer": true}`) |
| `/api/disclaimer-accept` | POST | Accept Gmail disclaimer (per-IP) |
| `/api/export` | GET | Export results as CSV (`?results=[...]`) |
| `/openapi.yaml` | GET | OpenAPI 3.0 specification |

Gmail checks require disclaimer acceptance — either call `/api/disclaimer-accept` first or pass `gmailDisclaimer: true` in the `/api/check` body.

## How It Works

### Non-Gmail (`verifier.js`)

1. **Syntax validation** — regex check against RFC 5322
2. **MX record lookup** — native `dns` module resolves mail exchange servers
3. **SMTP handshake** — connects to the primary MX server, performs `HELO` → `MAIL FROM` → `RCPT TO` → `QUIT` (no email is sent). Interprets the server response to determine if the mailbox exists.

### Gmail (`gmailChecker.js`)

1. **Normalize** — strip dots and plus-addresses from the local part
2. **Recovery method** — navigate to `accounts.google.com/signin/recovery`, enter the email, submit. If Google shows "couldn't find your account" → invalid. If it proceeds to a password prompt → verified.
3. **Signin fallback** — if Recovery returns uncertain, tries `accounts.google.com/signin` as a second method
4. **Rate limiting** — 2-second enforced delay between each check
5. **Browser session reuse** — single headless Chrome instance is kept alive across checks

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | Web server port |
| `CHROME_PATH` | `/usr/bin/google-chrome-stable` | Path to Chrome/Chromium binary |
| `HEADED` | `0` | Set to `1` to run Chrome in headed mode (visible window) |
| `DEBUG` | `0` | Set to `1` to save screenshots and HTML to `debug/` on each check |
| `LOG_LEVEL` | `info` | Logging verbosity: `error`, `warn`, `info`, `debug` |

## File Structure

```
active-email-checker/
├── server.js            # Express app, routes, API endpoints
├── verifier.js           # Non-Gmail verification (syntax → MX → SMTP)
├── gmailChecker.js       # Gmail verification via Account Recovery (Puppeteer + stealth)
├── cli.js                # CLI: process CSV files with progress bar and resume
├── openapi.yaml          # OpenAPI 3.0 spec for the API
├── package.json
├── public/
│   ├── style.css         # Responsive UI styles
│   └── script.js         # Frontend: AJAX checks, progress, CSV export
├── views/
│   ├── layout.ejs        # Shared EJS layout
│   └── index.ejs         # Main page (standalone, doesn't use layout)
├── input/                # Place CSV files here for CLI mode
├── output/               # CLI results written here (gitignored)
├── debug/                # Debug screenshots/HTML (gitignored)
└── .browser-profile/     # Persistent Chrome profile (gitignored)
```

## Disclaimer

The Gmail Account Recovery technique involves automating interactions with Google's account recovery page. This **may violate Google's Terms of Service**. The app displays a disclaimer that must be acknowledged before Gmail checks can proceed. Use at your own risk.
