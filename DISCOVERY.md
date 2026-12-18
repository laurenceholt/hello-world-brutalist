# Live IXL validation guide

Use this guide after installing `extension/` as an unpacked Chrome extension. You do not need to share your IXL username, password, cookies, HAR, or unredacted student responses.

## Validation checklist

1. Run `npm test` and `npm start`.
2. Load/reload `extension/` at `chrome://extensions`.
3. Open `http://localhost:8080`, then reload the page.
4. Verify **Companion connected · v0.2.0** appears in the header.
5. Choose **Get my IXL data**.
6. On IXL, log in if necessary and select **Indy**.
7. For the first run, open Indy’s **Analytics → Scores / Questions Log** view and, if available, an overview containing the skill catalog. Let its API calls finish so the extension can learn request templates and skill identifiers.
8. Leave the IXL tab open while the extension discovers and replays requests. The app tab should regain focus with either results or a specific error.
9. Choose **Get my IXL data** again. The second run should use saved templates without requiring manual Analytics navigation and label the result **Navigation-free direct API**.

A successful run shows:

- Indy’s normalized name and, when present in the JSON, student ID;
- recent activity and/or skill-progress rows;
- question-level prompts, guesses/correct answers where extractable, and conservative correctness;
- local accuracy, repeated-wrong-answer, and explicit error-tag signals without AI;
- a completion state and sanitized diagnostics;
- no credentials or raw API response in the app.

If only one data kind is available, the extension proceeds after the captures stabilize and clearly warns about the missing kind. All-skill expansion requires multi-skill metadata; otherwise direct mode retrieves learned skills and does not fabricate a catalog. Only request templates persist between runs—question content and answers remain in memory.

## Understanding failures

| Error/state | What to do |
| --- | --- |
| Companion needed | Reload the extension and then reload the app. Confirm the app is on localhost or the exact Netlify origin in `manifest.json`. |
| Waiting for login / Analytics | Complete IXL login, select Indy, and navigate to `https://www.ixl.com/analytics` in the opened tab. |
| No usable API calls recognized | Confirm Analytics actually loaded JSON data. Open Indy’s Questions Log or skill-progress view, then retry. Version 0.2.0 stops unsuccessful guided discovery after 60 seconds and reports capture/candidate counts while running. |
| IXL rejected the replay | The request may require an endpoint-specific adapter or anti-CSRF handling. Do not paste cookies or authorization headers into the app. Share only the sanitized report. |
| Response needs a field adapter | The request replayed successfully, but its JSON keys differ from the generic mapping. The report’s response key shapes are the intended input for adding an adapter. |
| “Check student” warning | Indy’s name was not explicitly present in the replayed response. Verify Indy was selected before treating the data as confirmed. |
| No recent activity or no skills warning | The other data kind may still be valid. This can mean the endpoint was not loaded, was not selected, or uses different fields. |

## Sanitized diagnostics

Choose **Sanitized diagnostics → Copy diagnostic report**. The generated report includes only:

- HTTP method and sanitized IXL path;
- query **keys**, not values;
- status and content type;
- candidate classification and replay eligibility/status;
- JSON request/response **key shapes**, not values.

It excludes cookie values, authorization headers, tokens, passwords, response values, and query values. Numeric path IDs, UUID-like IDs, email path segments, and the student’s name in path segments are replaced.

**Still review the report before sharing it.** Key names and paths can occasionally contain implementation-specific information. Do not attach a raw HAR or live API response unless it has been independently redacted and reviewed.

## Adding a real endpoint adapter

If the generic adapter misses a live response:

1. Save the sanitized report somewhere outside the repository, or review it directly in your clipboard.
2. Identify the relevant activity/skill capture by `candidateKinds`, path, and response shape.
3. Add only the required field aliases or a narrowly scoped response adapter in `extension/discovery.js`.
4. Add a synthetic fixture with invented names and IDs that matches only the JSON structure.
5. Add tests proving Indy filtering, replay safety, and normalized output.
6. Run `npm test` before retrying the live account.

Do not loosen the replay policy to make a request succeed. In particular, do not replay answer submission, session control, account update, login, logout, or other mutation calls.

## What a successful proof demonstrates

- The IXL frontend’s network client provides enough information to identify data endpoints.
- The extension can replay selected read-only endpoints with the parent’s existing authorized session.
- Indy’s data can be isolated from other family members’ subtrees.
- The original static page can render real API-derived activity, skill progress, and question-level review signals without DOM scraping or a server-side session proxy.
- Saved request templates can repeat the retrieval without manual Analytics navigation; only those templates—not question content—persist locally.
