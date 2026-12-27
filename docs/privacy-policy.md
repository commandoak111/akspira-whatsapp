# Akspira WhatsApp — Privacy Policy (DRAFT)

> DRAFT FOR OWNER REVIEW — support email [OWNER TO CONFIRM before production]. Draft for Meta app review / Tech Provider path. Owner must review with a
> qualified professional and publish at a public HTTPS URL before production.
> Last updated: 2026-12-26 (draft).

Akspira ("we") provides WhatsApp automation software for local businesses
("clients") using the official WhatsApp Business Platform (Meta Cloud API).

## What we process
- Client account data: business name, owner/admin email, project settings.
- WhatsApp data the client authorises: business phone number ID, WABA ID,
  message templates, contacts the client adds/imports (name, WhatsApp number,
  tags, opt-in source), conversations and messages sent/received through the
  client's number, bookings created via flows, campaign recipient status.
- Billing data: wallet ledger entries for Meta per-message charges.
- Access tokens for the client's WhatsApp Business Account, stored encrypted
  (AES-256-GCM) and never shown in the product UI.

## Why
To deliver the service the client subscribed to: instant replies, appointment
booking/reminders/reviews, and opted-in campaigns, plus support and billing
reconciliation.

## Opt-in / opt-out
Clients must only message people who opted in. STOP/unsubscribe is honoured
immediately and permanently until the person replies START.

## Sharing
We share data with Meta Platforms as required to send/receive WhatsApp
messages. We do not sell personal data. Sub-processors (hosting/database)
process data only to run the service.

## Retention & deletion
Data is kept while the client account is active. Clients can request export
(contacts CSV) and deletion of their project data by contacting us; deletion
removes contacts, conversations, messages and tokens for that project.

## Security
Tenant isolation on every query, encrypted tokens at rest, webhook signature
verification, role-based access, audit logs, secrets only in environment
variables.

## Contact
Akspira — WhatsApp: +91 91235 40915. (Add public support email before launch.)
