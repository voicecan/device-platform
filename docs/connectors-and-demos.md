# Connectors and demos

The connector runtime consumes signed `file.synced` Webhooks and fans one event out to one or more targets. It does not depend on Voicecan business services, ASR, LLMs, or a specific messaging vendor.

## Delivery guarantees

- Verify `Voicecan-Timestamp`, `Voicecan-Delivery-Id`, and `Voicecan-Signature` against the unmodified body before parsing.
- Reject bodies above 256 KiB and reject unknown API versions.
- Persist one ledger record per event ID with a canonical event hash and per-target status.
- Coalesce concurrent duplicates in one process. Repeated events skip successful targets and retry only failed targets.
- Reject reuse of an event ID with different content as `EVENT_ID_COLLISION`.
- Give every Demo its own least-privilege Application Token and Application Webhook secret. Persist only delivery state, a bounded/redacted error, and an optional target reference; never persist credentials or authorization headers.

`FileDeliveryLedger` remains the minimal file implementation. `SqliteConnectorStore` is the recommended single-process durable implementation and provides WAL/FULL-synchronous delivery state, Event Inbox, Recording tombstones, outbox retry state, and metrics. A Production multi-instance profile must replace it with a PostgreSQL-backed implementation using unique event/target claims and cross-process leases before multiple replicas are enabled.

`reconcileRecordings` performs a complete authorized Recording listing and invokes application callbacks for newly visible and authorization-lost recordings. Cleanup begins only after the listing completes successfully, so a partial Platform response cannot erase application data.

These capabilities are published as `@voicecan/connector-runtime`; applications install the package from the Voicecan npm registry instead of importing this repository or another Demo's source tree.

## Included demos

| Demo | Port | Result |
| --- | ---: | --- |
| Meeting assistant | 8791 | Streams the recording to `audio/` and creates a durable JSON job in `queue/` for a downstream meeting processor |
| Voice worklog | 8792 | Streams an attachment and creates a local Markdown worklog entry |
| Voice router | 8793 | Routes streamed recordings by `attribute` into configured directories and writes a receipt |

Each demo requires a distinct least-privilege Group API Token and Webhook secret. Copy its `.env.example` to an ignored secret file, build the monorepo, then run the compiled `dist/index.js`. Configure its `/events` URL as a Webhook endpoint in Device Server.

The demos intentionally stop at local durable outputs. Publishing to Slack, Teams, Feishu, WeCom, or another provider remains a separate adapter with provider sandbox credentials, rate-limit behavior, content-size policy, and contract tests. Do not claim a provider integration from the local file targets.

## Optional recording analysis and WhatsApp delivery

To preview and send one recording from the Agent Access footer (`REST API example`), build the repository and start the independent web runner with `node examples/meeting-assistant/dist/automation-web.js ./data`. Pass the same data directory used by Device Platform. The runner listens on an owner-only Unix socket. Open AI Connections and choose **Preview one recording**. Enter the OpenAI Key and models in the form. After a summary appears, expand **Send to WhatsApp**, enter the delivery settings and confirm the recipient. The page holds credentials for its current session and preview results expire after 30 minutes.

The removed Online API page used to export that workflow draft: a device group, an optional device, the analysis format, the language and the WhatsApp recipient. The runner below still accepts the draft it produced. Run it with the standalone meeting-assistant workflow. Keep API keys and tokens in an owner-only environment file on the runner. The draft contains a recipient phone number and should be kept private.

Build the repository. In **Advanced**, create a dedicated application for the selected group with REST access and permissions for device and recording metadata and temporary recording downloads. The runner uses an application token. If you want automatic processing, enable the application's Webhook channel and create a signed endpoint for **file.synced** that reaches the runner's **/events** path. Configure a reachable HTTPS proxy for remote use. Supply the endpoint signing secret to the runner.

Copy the relevant variables from **examples/meeting-assistant/.env.example** into your private environment file. Configure the platform address, application token, OpenAI key, and a summary model that supports structured output. For WhatsApp, configure a Business Platform access token, Graph API version, sender phone-number ID, and an approved template with one positional body text parameter. Use the configured template's language code.

Run these commands from the repository root. Set **draft.json** to the exported draft's path and substitute the selected recording ID.

~~~sh
node --env-file=/path/to/private.env examples/meeting-assistant/dist/automation.js preview draft.json recording-id
node --env-file=/path/to/private.env examples/meeting-assistant/dist/automation.js send draft.json recording-id
node --env-file=/path/to/private.env examples/meeting-assistant/dist/automation.js serve draft.json
~~~

**preview** uploads the selected recording to the configured OpenAI transcription service and prints the resulting summary. LC3 recordings are decoded into one-minute WAV parts with offsets. Compatible WAV files are sent as a single bounded request. **send** submits the saved summary to the recipient. **serve** accepts new signed synchronization events while it is running and processes them serially. Preview mode waits for **send**. Automatic mode submits eligible new results as soon as processing succeeds. Stop the runner to pause new work.

Use **list** to inspect execution states and **show** with a recording ID to read the authorized result. The runner persists accepted jobs across restarts, holds interrupted external calls for inspection, and skips duplicate requests. A WhatsApp message ID confirms that the provider accepted the request. A send with an unknown result is held for manual reconciliation. Use **--retry-rejected** with **send** to retry a known rejection, or **--retry-analysis** with **preview** to retry a recorded analysis failure. No recorded speech is sent to the chat service. Short summaries and provider message IDs stay in the runner's private data directory.

[OpenAI file transcription](https://developers.openai.com/api/docs/guides/speech-to-text) · [OpenAI Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create) · [WhatsApp template messages](https://www.postman.com/meta/whatsapp-business-platform/request/o65u5m5/send-message-template-text)

## Verification

Run `npm test`. The suite verifies partial failure, retry-only-failed behavior, concurrent duplicate coalescing, event-ID collision rejection, and each demo's output. Use fixture events before enabling a real Webhook, then inspect the connector ledger and the Device Server delivery record together.
