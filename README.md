# IXL Data API proof of concept

A static Netlify page and a Chrome/Chromium Manifest V3 companion that discover JSON requests made by IXL Analytics, conservatively replay selected read-only requests, and display Indy’s activity, skill progress, question-level responses, and local review signals on the original page.

This project does **not** scrape student metrics from IXL’s HTML. It uses the existing parent login session and does not bypass IXL authentication or access controls.

> **Status:** version 0.2.0 adds navigation-free request templates, skill-catalog expansion, question/solution retrieval, and local review signals. The single-skill Questions Log flow is validated live; all-skill and question-detail compatibility needs another live validation because those response schemas vary. IXL’s undocumented API can change.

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

## Navigation-free retrieval and all-skill expansion

Version 0.2.0 has two modes:

1. **Guided learning:** the first run observes a useful request and any skill-catalog metadata returned by Analytics. It replays the request, stores only its reusable request template, and derives `GET /analytics/solution/:id` requests from problem metadata.
2. **Direct retrieval:** subsequent runs load saved templates from `chrome.storage.local`, open IXL only to establish the authenticated page context, and replay them without requiring you to navigate through Analytics. Expired templates automatically trigger one guided refresh.

If observed API metadata contains multiple skills with stable `permacode` values, the extension constructs additional Questions Log requests by replacing the learned `skill` parameter while preserving compatible course, subject, and grade filters. It does not invent skill IDs or scrape skill-catalog HTML. If no catalog is available, direct mode retrieves the skills learned so far.

Limits are 40 persisted skill/request templates and 40 derived solution requests per run. Question content and answers are **not** included in stored templates.

## Question-level review signals

`extension/questions.js` joins Questions Log problem entries with solution responses. It prefers the actual `guesses` payload over answer-configuration objects, extracts readable prompts/answers where possible, and leaves correctness unknown when it cannot be determined safely.

The local analysis layer reports:

- accuracy only where correctness is known;
- repeated identical incorrect answers;
- misconception/error tags explicitly supplied by IXL;
- factual summaries without AI or semantic diagnoses.

A repeated incorrect answer is presented as a review signal—not proof of a misconception.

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

The extension polls the IXL tab while you authenticate. It automatically returns focus to the app tab when collection succeeds or fails. The first v0.2.0 run is guided so it can learn fresh request templates; later runs should display **Navigation-free direct API** in the result metadata.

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
- service-worker orchestration from app request through replay, cleanup, and original-tab delivery;
- navigation-free direct mode, template persistence, and derived solution requests;
- skill-catalog expansion and compatible course/subject filtering;
- question/solution joining, answer extraction, conservative correctness, and factual review signals.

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
- Question prompts and answers are processed only for the requested question review. They are cleared with captures and are never written to Chrome storage or sent to Netlify.
- URLs with sensitive query keys are excluded from capture.
- Sensitive JSON values such as tokens, passwords, authorization values, cookies, and email addresses are redacted before captures leave IXL’s main world.
- Replays are limited to HTTPS IXL hosts. Mutation-looking paths are blocked. POST replay additionally requires an analytics/query-style path and a plain JSON body without sensitive keys, except for the exact observed body-less Questions Log report path.
- Only normalized Indy data and sanitized diagnostics are sent to the app.
- Captures are cleared from the IXL observer after each run. Dashboard data, including question content, is held in page memory only.
- Only API request templates are persisted, using `chrome.storage.local`: method, URL/query parameters, optional safe body, data kinds, and timestamp. These templates can contain student/skill identifiers but no cookies, headers, credentials, responses, prompts, or answers.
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
extension/request-templates.js Template persistence shape and all-skill request construction
extension/questions.js       Solution linking and local question-level analysis
tests/                      Synthetic fixtures and Node tests
DISCOVERY.md                Live validation and troubleshooting guide
netlify.toml                Build and security headers
```

## Known boundaries

- All-skill expansion requires multi-skill metadata in observed API responses. Without it, the app reports learned skills rather than fabricating a catalog.
- Complex interactive prompts and answers may not reduce cleanly to plain text; correctness remains unknown unless IXL supplies it or simple answers match exactly.
- Some IXL endpoints may require a request-specific adapter or a CSRF header. The app reports this rather than copying authentication headers or bypassing browser protections.
- Time values named `timeSpent`, `duration`, or `totalTime` are treated as seconds; explicit minute/second field names take precedence.
- A website without the companion cannot inspect another origin’s tab. This is a browser security boundary, not something Netlify configuration can override.
