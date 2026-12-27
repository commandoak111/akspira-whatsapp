# Meta app review / KYC checklist — Akspira WhatsApp

Context (Karuna, 2026-12-28): **agency selling first, own platform later.**
AiSensy KYC was submitted 2026-12-26 (separate track — check its
approval/display name there before customer calls on AiSensy). This
checklist is for Akspira's **own** Meta app / Tech Provider path.
**Meta verification cannot be bypassed** — no workaround, no borrowed
accounts, no sending from unverified setups to client customers. Timelines
below are Meta's to decide; never promise a client a date Meta controls.

Status known from repo docs: Meta Business verification for Akspira
submitted 2026-12-27, in review (~2 working days quoted then) — re-check
current status in Business Settings before acting on this list.

## 1. Business verification (Akspira itself)
- [ ] Meta Business Portfolio created in Karuna/Akspira's legal name, business email (not personal where avoidable)
- [ ] Business details match documents exactly: legal name, address, phone, website
- [ ] Documents ready to upload: GST / MSME (Udyam) / PAN / business bank or utility proof as Meta asks — Karuna uploads herself, never via chat
- [ ] Verification submitted → status checked in Business Settings → Security Centre; respond to Meta queries within their window
- [ ] Two-factor authentication on for every admin; least-privilege people access

## 2. App + WhatsApp product setup
- [ ] Meta app created (Business type), WhatsApp product added
- [ ] App settings: privacy policy URL + terms URL live on public HTTPS (`$API/privacy`, `$API/terms` on staging; owned domain before production) — drafts in `docs/privacy-policy.md` / `docs/terms.md` need owner review + support email filled in first
- [ ] App icon, category, support email, business email filled (blank fields = review friction)
- [ ] Webhook: callback `https://<api>/webhook`, verify token = Render `WEBHOOK_VERIFY_TOKEN`, `messages` field subscribed (smoke D in `smoke-test-and-rollback.md`)
- [ ] `META_APP_ID`, `META_APP_SECRET`, `META_EMBEDDED_SIGNUP_CONFIG_ID` entered by Karuna into Render env only

## 3. Embedded signup (client onboarding)
- [ ] Embedded Signup configuration created in app dashboard; config id copied to env
- [ ] Facebook Login for Business permissions requested: `whatsapp_business_management`, `whatsapp_business_messaging` (+ `business_management` if flow asks)
- [ ] Redirect/allowed domains include the Pages (later `app.<domain>`) origin
- [ ] Test end-to-end with a test WABA/number before any client: signup → token stored encrypted → template sync → test send to own number
- [ ] Client-facing explanation ready: client logs into **their own** Facebook, owns their WABA/number, Akspira gets scoped access — no password sharing, no PIN storage (two-step PIN stays with client)

## 4. Phone number + display name (per client number)
- [ ] Number is client's, can receive OTP (SMS/voice), not already registered on WhatsApp Business app (or client agrees to migrate — migration deletes app chat history, warn them)
- [ ] Display name = real business name, matches branding/website; no generic ("Best Shop"), no ALL CAPS spam style, no misleading claims
- [ ] Display name submitted and approved before promising go-live; unverified = number shown instead of name, lower trust
- [ ] Quality rating + messaging limits understood: start tier is limited (e.g. 250 unique users/24h for new numbers), grows with quality/volume — set client expectation, don't promise bulk blast on day one

## 5. Template approval
- [ ] Templates created in client's WABA with correct category: utility (booking/reminder) vs marketing (offers) vs authentication — wrong category = rejection or reclassification + higher cost
- [ ] No promotional content inside utility templates; variables have examples; no URL shorteners / suspicious links
- [ ] Opt-in basis for every marketing recipient documented (client's responsibility, in writing)
- [ ] Rejection → read reason, fix, resubmit; don't resubmit identical template repeatedly

## 6. App review (advanced access)
- [ ] Request advanced access only for permissions actually used, each with a screencast showing the real flow (embedded signup → send → reply) on staging
- [ ] Test user / reviewer instructions: working login, steps, test number — reviewer must succeed without asking questions
- [ ] Privacy/terms URLs public, no login wall, contact email monitored
- [ ] Data-use answers consistent with privacy policy (what's stored, retention, deletion)
- [ ] Tech Provider path considered once agency volume justifies it — until then, per-client WABA via embedded signup

## 7. Common rejection reasons (avoid)
- Privacy/terms URL dead, login-walled, placeholder text, or missing support email
- Display name doesn't match business / generic / trademark misuse
- Template: marketing content in utility category, missing variable examples, broken/shortened links
- Screencast doesn't show the permission being used, or reviewer credentials don't work
- Business documents don't match portfolio name/address; website doesn't show the business
- Asking for permissions the app doesn't use
- Number already on WhatsApp app / OTP can't be received / two-step PIN unknown to client

## 8. AiSensy track vs own platform (don't mix)
| | AiSensy (now) | Akspira own platform (later) |
|---|---|---|
| KYC | AiSensy KYC submitted 2026-12-26; check approval + display name in AiSensy | Meta Business verification submitted 2026-12-27; this checklist |
| Client promise | Sell agency service on AiSensy once KYC/display name approved and Karuna has experienced it working | Pilot only after verification + embedded signup live-tested + smoke A–G green |
| Cost | AiSensy plan + Meta actuals | Hosting + Meta actuals |
| Rule | Never sell a flow Karuna hasn't seen work | Same rule, plus no production promise on free-tier sleep stack |

## External gates summary
Meta Business verification → display-name approval → template approvals →
app review advanced access → (later) Tech Provider. Each is Meta-timed.
Karuna-side gates: support email + privacy/terms finalised, owned domain
before production trust, verified Meta India rates before billing.
