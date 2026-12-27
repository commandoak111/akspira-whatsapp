# Meta Webhook Setup — Akspira WhatsApp

How to connect the Meta app's WhatsApp webhook to the deployed API, and how to
prove it works. Written 2026-12-28 against the staging deployment. No real
tokens or secrets belong in this file — ever.

## The two values you need

| Field in Meta dashboard | Value |
|---|---|
| Callback URL | `https://akspira-whatsapp-api.onrender.com/webhook` |
| Verify token | The value of the `WEBHOOK_VERIFY_TOKEN` environment variable on the Render service (the random string Karuna generated when setting up staging). Copy it from Render → service → Environment. Do not paste it into chat, git, or this doc. |

How it works, in one line: when you click **Verify and save**, Meta sends a
`GET /webhook?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…` request;
our API (`src/modules/webhook.service.ts` → `handleVerify`) returns the
challenge as plain text only if the token matches `WEBHOOK_VERIFY_TOKEN`
exactly, otherwise `403 Webhook verification failed`. After that, Meta sends
events as signed `POST /webhook` calls; the API checks the
`x-hub-signature-256` HMAC against `META_APP_SECRET` and rejects anything
unsigned or tampered with `403`.

## Before you start (2 minutes, saves 20)

1. **Wake the API first.** Render's free tier sleeps after ~15 minutes idle.
   Open `https://akspira-whatsapp-api.onrender.com/health` in a browser and
   wait until it answers `{"ok":true,…}` (first hit can take ~30–60s). Do the
   Meta steps immediately after, while it's awake.
2. Confirm on Render → Environment that `WEBHOOK_VERIFY_TOKEN` (≥16 chars)
   and `META_APP_SECRET` (the App Secret from Meta dashboard → App settings →
   Basic) are both set. Wrong `META_APP_SECRET` = verification passes but
   every real event is rejected with 403.
3. Have the verify token copied from Render, ready to paste.

## Steps in the Meta dashboard

1. Go to [developers.facebook.com](https://developers.facebook.com) → **My
   Apps** → **Akspira Connect**.
2. Left sidebar → **WhatsApp** → **Configuration**.
3. In the **Webhook** section, click **Edit**.
4. **Callback URL:** paste `https://akspira-whatsapp-api.onrender.com/webhook`
   (exactly — no trailing slash, no `/api` prefix).
5. **Verify token:** paste the Render `WEBHOOK_VERIFY_TOKEN` value (watch for
   a trailing space from copy-paste — that alone fails verification).
6. Click **Verify and save**. Success = the dialog closes and the callback URL
   shows as saved. If it errors, see "Common errors" below — most often it's
   Render sleep; wake `/health` and click again.
7. Back in the **Webhook** section, click **Manage** (webhook fields) and
   subscribe **only** the fields the code actually handles:

   | Field | What our code does with it |
   |---|---|
   | `messages` | Inbound customer messages → inbox + booking flow replies; also carries delivery statuses (sent/delivered/read/failed) that update message + campaign recipient status |
   | `message_template_status_update` | Template approved/rejected by Meta → template status syncs in the dashboard automatically |
   | `phone_number_quality_update` | Number quality rating / messaging limit changes → saved on the project |
   | `account_update` | Same quality/limit handling as above |

   Leave every other field unsubscribed. The code ignores unknown fields
   safely (it still returns 200), but subscribing to fields we don't handle
   only adds noise and retry traffic.

8. **Per-client WABA subscription:** the steps above set the app-level
   callback. Each client's WhatsApp Business Account must also subscribe our
   app — the onboarding flow does this automatically
   (`POST /{waba_id}/subscribed_apps` in `src/modules/onboarding.service.ts`)
   when a client completes Embedded Signup. No manual step per client; if a
   connected client's messages don't arrive, re-running onboarding's
   webhook-subscribe step is the fix, not re-editing this callback.

## Test it

1. **Dashboard test event:** WhatsApp → Configuration → Webhook → next to a
   subscribed field, click **Test**. Meta sends a sample payload. Note: the
   sample uses a fake phone-number-id, so our API accepts and logs it but
   deliberately does not put it in any client's inbox ("unknown
   phone_number_id" — by design, so events never land in the wrong tenant).
   A 200 response in Meta's test result = signature + endpoint are correct.
2. **Real end-to-end (only after a number is connected):** message the
   connected WhatsApp number from a personal phone ("hi"). Within a few
   seconds the conversation should appear in the Akspira Inbox and the flow
   should reply. Check Render logs for `POST /webhook` with status 200.
3. **Wrong-token sanity check (safe, no secrets):** opening
   `https://akspira-whatsapp-api.onrender.com/webhook?hub.mode=subscribe&hub.verify_token=WRONG_DUMMY&hub.challenge=12345`
   in a browser must return `403 {"error":"forbidden","message":"Webhook
   verification failed"}`. Verified on staging 2026-12-28 (1.1s, service
   awake; `/health` 200).

## Common errors

| Symptom | Likely cause | Fix |
|---|---|---|
| "The callback URL or verify token couldn't be validated" / timeout on Verify and save | Render free tier asleep; Meta's verify request timed out during wake-up | Open `/health`, wait for `ok:true`, immediately retry Verify and save. Repeat once if needed. |
| Same error, instantly (no timeout) | Verify token mismatch — trailing space, or token regenerated on Render after copying | Re-copy from Render → Environment; check `WEBHOOK_VERIFY_TOKEN` wasn't changed (changing it requires re-verifying in Meta). |
| Verify succeeds but no messages arrive | Field not subscribed, or client's WABA not subscribed to the app | Check `messages` is subscribed (step 7); re-run the onboarding webhook-subscribe for that project. |
| Events arrive but Render logs show 403 on POST | `META_APP_SECRET` on Render doesn't match the app's App Secret | Copy App Secret from App settings → Basic into Render env; redeploy/restart. |
| Messages arrive twice / double replies | Shouldn't happen — dedupe by Meta message id is built in and tested | If seen, capture the message id + Render log timestamps and escalate; don't unsubscribe fields as a workaround. |
| Everything worked, then stopped after idle period | Render sleep delays the first event; Meta retries failed deliveries, and our dedupe makes retries safe | Usually self-heals within a minute. For paying clients this is the trigger to move off Render free (see `staging-ops-notes.md`). |
| Template stays "pending" after Meta approved it | `message_template_status_update` not subscribed, or template name/language mismatch | Subscribe the field; or use Templates → Sync in the dashboard as a manual pull. |

## Notes / limits (honest)

- Verification-token comparison is a plain string equality (not
  constant-time). Low risk for a high-entropy token over HTTPS, noted for a
  future hardening pass — not a blocker.
- Events older than `WEBHOOK_MAX_EVENT_AGE_SECONDS` (default 7 days) are
  ignored as replays; future-dated events beyond 5 min clock skew are also
  ignored. Normal Meta retries are well inside this window.
- When the custom domain arrives, the callback becomes
  `https://api.akspira.in/webhook` (or similar) — repeat steps 3–7 with the
  new URL; the verify token can stay the same.
