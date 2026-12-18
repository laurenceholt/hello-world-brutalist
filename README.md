# IXL Data API proof of concept

A static Netlify page and a Chrome/Chromium Manifest V3 companion that discover JSON requests made by IXL Analytics, conservatively replay selected read-only requests, and display Indy’s activity and skill progress on the original page.

This project does **not** scrape student metrics from IXL’s HTML. It uses the existing parent login session and does not bypass IXL authentication or access controls.

> **Status:** the UI, extension pipeline, synthetic integration fixtures, and unit tests are implemented. Live IXL endpoint/field compatibility still needs to be validated locally with the parent account. IXL’s undocumented API can change; a small field adapter may be needed after inspecting the sanitized report.

## How it works

```text
Netlify/static page
  │ Get my IXL data
  ▼
app-bridge.js → background.js
  │ opens https://www.ixl.com/analytics in a new tab
  ▼
IXL login (if needed) → select Indy → Analytics loads
  │
  ▼
ixl-observer.js (MAIN world)
  ├─ observes fetch + XMLHttpRequest JSON traffic
  ├─ excludes authentication URLs and sensitive query values
  └─ redacts secrets from captured JSON
  ▼
background.js + discovery.js
  ├─ classifies activity/skill responses by path and JSON keys
  ├─ chooses at most one replay per data kind
  ├─ replays GETs and conservative analytics/query POSTs
  ├─ filters Indy’s subtrees and normalizes known field variants
  └─ creates a value-free diagnostic report
  ▼
Original page renders activity + skill progress
```

The app tab and IXL tab communicate through extension content scripts with request IDs and origin checks. No cookies or authorization headers are copied into messages.

## Observed live endpoint

Version 0.1.1 includes a narrow adapter for the read-only `POST /analytics/questions-log/run` report observed in the first sanitized live report. Its filters are in the URL and its observed request has no body. The adapter maps:

- `table[]` practice sessions to recent activity, using `problems.length`, `secondsSpent`, `score`, and `sessionStartInstantStr`;
- `summary` plus top-level `skillName`/`permacode` to one skill-progress row;
- `summary.firstName` and the table’s single `userId` to student verification/filtering.

A response naming a different student or containing multiple student IDs is ignored. Other endpoints still use the conservative generic classifier and normalizer.

## Run locally

Requirements: current Chrome/Chromium, Python 3 for the static server, and Node 22 for tests.

```sh
npm test
npm start
```

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select this repository’s `extension/` directory.
4. Open [http://localhost:8080](http://localhost:8080) and reload it after installing the extension.
5. Confirm the header says **Companion connected**.
6. Choose **Get my IXL data**.
7. In the new IXL tab, log in directly on IXL if asked. Select Indy and make sure her Analytics page has loaded.

The extension polls the IXL tab while you authenticate. It automatically returns focus to the app tab when collection succeeds or fails.

### Synthetic UI preview

Open [http://localhost:8080/?mock=1](http://localhost:8080/?mock=1). This exercises the progress and rendering pipeline without contacting IXL and labels every result as synthetic. Mock mode is available only on localhost.

## Tests

```sh
npm test
npm run test:syntax
```

The Node test suite covers:

- activity and skill endpoint classification;
- replay policy, including blocked mutations and sensitive POST bodies;
- normalization and date/question/time field variants;
- exclusion of a differently named student’s subtree;
- empty/unrecognized response behavior;
- diagnostic redaction of query values and response values;
- MAIN-world fetch observation, secret redaction, mutation blocking, and header-free replay;
- service-worker orchestration from app request through replay, cleanup, and original-tab delivery.

All test responses are synthetic. No live response or HAR file should be committed.

## Deploy to Netlify

The static app has no runtime dependencies, environment variables, functions, or database. `netlify.toml` runs the unit tests and publishes the repository root with a restrictive CSP and security headers.

1. Push the repository to GitHub.
2. In Netlify, choose **Add new site → Import an existing project** and select the repository.
3. Netlify reads `netlify.toml`: build command `npm test`, publish directory `.`.
4. Deploy, then set the site name to `ixl-data-poc` if available. The companion currently allows `https://ixl-data-poc.netlify.app`.
5. If the deployed origin differs, update the Netlify match in `extension/manifest.json`, reload the unpacked extension, and redeploy. Do not broaden this to every Netlify site.

Localhost and `127.0.0.1` are already allowed for development.

## Security and privacy

- Your IXL password is entered only into IXL’s own page.
- The extension never reads cookies and never copies request headers.
- Authentication, SSO, password, logout, sign-in metadata, and token URL paths are excluded.
- Question-solution detail endpoints are excluded; Questions Log problem content is reduced to a count.
- URLs with sensitive query keys are excluded from capture.
- Sensitive JSON values such as tokens, passwords, authorization values, cookies, and email addresses are redacted before captures leave IXL’s main world.
- Replays are limited to HTTPS IXL hosts. Mutation-looking paths are blocked. POST replay additionally requires an analytics/query-style path and a plain JSON body without sensitive keys, except for the exact observed body-less Questions Log report path.
- Only normalized Indy data and sanitized diagnostics are sent to the app.
- Captures are cleared from the IXL observer after each run. Dashboard data is held in page memory only.
- `.gitignore` excludes HARs, raw capture directories, and private response files.

This is a proof of concept, not a general-purpose IXL API client. Review IXL’s applicable terms before using undocumented endpoints beyond your own authorized account.

## Project map

```text
index.html                  Accessible static dashboard
assets/app.js               Extension handshake, states, safe DOM rendering
assets/mock-data.js          Synthetic preview data
assets/styles.css           Responsive UI
extension/manifest.json      Minimal MV3 content-script/host configuration
extension/background.js      Tab coordination, discovery polling, replay, cleanup
extension/app-bridge.js      App ↔ service-worker bridge
extension/ixl-bridge.js      Isolated ↔ MAIN-world bridge
extension/ixl-observer.js    fetch/XHR observation and authenticated replay
extension/discovery.js       Pure classification, replay policy, normalization, diagnostics
tests/                      Synthetic fixtures and Node tests
DISCOVERY.md                Live validation and troubleshooting guide
netlify.toml                Build and security headers
```

## Known boundaries

- The generic normalizer recognizes common IXL-style field names, but the live response schema has not yet been verified.
- Some IXL endpoints may require a request-specific adapter or a CSRF header. The app reports this rather than copying authentication headers or bypassing browser protections.
- Time values named `timeSpent`, `duration`, or `totalTime` are treated as seconds; explicit minute/second field names take precedence.
- A website without the companion cannot inspect another origin’s tab. This is a browser security boundary, not something Netlify configuration can override.
