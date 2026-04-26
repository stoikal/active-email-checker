# Active Email Checker — Implementation Plan

## Stack
- **Node.js + Express** web app, runs locally at `http://localhost:3000`
- **Playwright** for Gmail Account Recovery automation
- **dns** (native Node module) for DNS/MX lookups
- **nodemailer** for SMTP verification (non-Gmail)

## File Structure
```
active-email-checker/
├── server.js               # Express app, routes, API endpoints
├── verifier.js             # Non-Gmail verification (syntax → MX → SMTP)
├── gmailChecker.js         # Gmail verification via Account Recovery (Playwright)
├── package.json            # express, nodemailer, playwright
├── public/
│   ├── style.css           # Clean, minimal, mobile-friendly CSS
│   └── script.js           # AJAX for async verification + progress polling
├── views/
│   ├── layout.ejs          # Shared layout (header, nav, footer)
│   └── index.ejs           # Single page: input area, results, bulk upload
└── README.md               # Setup + usage instructions
```

## Verification Logic

### Non-Gmail (`verifier.js`)
1. Syntax regex check
2. DNS MX record lookup (native `dns` module)
3. SMTP handshake using `nodemailer`: `HELO` → `MAIL FROM` → `RCPT TO` → `QUIT` (no email sent)
4. Result: ✅ Verified / ❌ Invalid / ⚠️ Uncertain

### Gmail (`gmailChecker.js`)
1. Parse email — if `@gmail.com` or `@googlemail.com`, route here
2. Normalize: strip dots, remove `+tags`
3. Launch Playwright headless browser
4. Navigate to `accounts.google.com/signin/recovery`
5. Enter the email address, submit
6. Check response: "No account found" → ❌ / password prompt → ✅ / CAPTCHA → ⚠️
7. **5-second rate limit** between each check
8. Single browser session reused across checks (don't relaunch per email)

## API Endpoints (Express)

| Endpoint | Method | Description |
|---|---|---|
| `/` | GET | Main page |
| `/api/check` | POST | Single email check `{"email": "..."}` |
| `/api/bulk` | POST | Bulk check from pasted list or CSV upload |
| `/api/status/<task_id>` | GET | Poll bulk check progress |
| `/api/results/<task_id>` | GET | Get bulk check results |
| `/api/export/<task_id>` | GET | Download results as CSV |

## UI Design

- **Single page** with two modes: "Check One Email" and "Check Multiple Emails"
- Large, clear input fields and buttons (user-friendly, no jargon)
- Real-time result badges with plain-language explanations
- Bulk mode: progress bar with "Waiting 5s before next Gmail check..." indicator
- Export button to download CSV
- First-use disclaimer about Gmail recovery technique
- Mobile-friendly responsive layout

## Gmail-Specific Features

- Auto-detects `@gmail.com` and `@googlemail.com` addresses
- Dot normalization: `jane.doe@gmail.com` = `janedoe@gmail.com` (flags duplicates)
- Plus-address stripping: `user+tag@gmail.com` = `user@gmail.com`
- Retry logic with exponential backoff if CAPTCHA appears
- Browser session reuse for efficiency

## Result Badges

| Badge | Meaning |
|---|---|
| ✅ Verified | Server confirmed mailbox exists (or Gmail account exists) |
| ❌ Invalid | Bad syntax, domain not found, or mailbox confirmed nonexistent |
| ⚠️ Uncertain | Server doesn't reveal mailbox status, or CAPTCHA/block encountered |

## Setup & Launch

```bash
npm install
npx playwright install chromium
npm start
```

Then open `http://localhost:3000` in a browser.

## Rate Limiting

- **Gmail checks**: 5-second delay between each check (conservative, to avoid CAPTCHAs/blocks)
- **Non-Gmail SMTP checks**: 1-second delay between checks (respect server rate limits)
- Bulk mode progress bar shows estimated time remaining

## Disclaimer

The Gmail Account Recovery technique involves automating interactions with Google's account recovery page. This may violate Google's Terms of Service. The app will display a disclaimer on first use that the user must acknowledge before proceeding with Gmail checks.