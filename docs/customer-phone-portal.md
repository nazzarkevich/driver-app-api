# Solovey members portal rollout

The marketing site serves the Ukrainian `/members` flow in local development with the mock code `123456`. Sign out and enter the same test number to exercise returning-member sign-in in the same browser tab. Set `MEMBERS_MOCK_ENABLED=true` for a deployed mock preview.

The default sign-in uses a UK or Ukrainian mobile number and a password through Supabase. Prelude sends messages only when a member requests a code. Members can choose to sign in with a code or register. New members must set a password to finish registration. They can provide an optional contact email. Existing phone-only members can set a password after a fresh phone-code sign-in. The submitted contact email is normalized and saved on both the User and CustomerProfile in the registration transaction, including when an unlinked shipping profile is reused. AuthProfile keeps only the verified provider email; entering a contact email does not verify it or change phone sign-in. Linked-account retries preserve existing contacts. Duplicate user emails are rejected without merging accounts.

## Stage the provider integration

- Apply the Prisma migration in staging. Leave the marketing site in mock mode until provider delivery and account linking pass staging.
- Enable Supabase phone sign-in and set the SMS OTP length to six digits, expiry to 300 seconds, and minimum send interval to 60 seconds. Configure the HTTP Send SMS hook at `POST /auth/customer/phone/send-sms-hook`. Set `CUSTOMER_PHONE_SMS_HOOK_SECRET` to the generated signing secret and set `CUSTOMER_PHONE_PRELUDE_TOKEN` to the staging Prelude Verify token. [Supabase Send SMS hook](https://supabase.com/docs/guides/auth/auth-hooks/send-sms-hook)
- Confirm that Prelude has enabled custom codes for the staging token. Set market routing in Prelude to WhatsApp, Telegram and SMS for the UK, and WhatsApp, Viber, Telegram and SMS for Ukraine. Use automatic routing and disable all other channels for these markets. The API sends the code as `custom_code` and leaves the choice of messaging channel to Prelude. [Prelude custom codes](https://docs.prelude.so/verify/v2/documentation/content#custom-verification-codes) · [Prelude routing controls](https://prelude.so/blog/preferred-channel)
- To show the channel used on the code screen, generate a webhook signing key in Prelude under **Verify API → Configure → Webhooks**. Set `CUSTOMER_PHONE_PRELUDE_WEBHOOK_PUBLIC_KEY` to the PEM public key and `CUSTOMER_PHONE_PRELUDE_CALLBACK_URL` to the public API URL ending in `/auth/customer/phone/prelude-delivery-hook`. Apply the delivery-channel Prisma migration. Prelude fixes the callback URL for an existing verification window, so start a fresh verification window when testing this setup. The portal lists the possible inboxes until it receives an attempt event. [Prelude Verify webhooks](https://docs.prelude.so/verify/v2/documentation/webhook)
- On the API, set `CUSTOMER_PHONE_PORTAL_ORIGIN` to the exact HTTPS marketing origin without a trailing slash. Set `TRUST_PROXY` for the actual ingress topology so shared IP limits use the client address. In the marketing build environment, set `MEMBERS_API_ORIGIN` to the public HTTPS API origin. Serve the marketing site and API on the same site for the secure session cookies, or expose the API routes through a same-origin reverse proxy.
- The API allows five sends and ten checks per phone, plus 25 sends and 60 checks per IP, in a rolling 15-minute window. Configure daily deletion of `CustomerPhoneRateEvent` rows older than one day and `CustomerPhoneChallenge` rows with `expiresAt` older than one day, and `CustomerPhoneDeliveryAttempt` rows with `attemptedAt` older than one day. Keep support decisions in `AuditLog`.

## Verify before enabling

| Market  | Verify receipt on these channels with real numbers |
| ------- | -------------------------------------------------- |
| UK      | WhatsApp, Telegram, SMS                            |
| Ukraine | WhatsApp, Viber, Telegram, SMS                     |

Use controlled staging numbers and isolate eligible routes in Prelude to exercise each delivery channel, then restore the full country lists. With the final lists active, exercise automatic first sends and resends and review Prelude attempt logs for the channel used. Verify that UK numbers never use Viber. Check UK as the initial selection, switching to Ukraine, wrong and expired codes, new and returning accounts, concurrent sign-up, refresh after access-token expiry, and sign-out. Smoke-test staff email registration, approval and login on staging.

For a customer with parcel history, support verifies ownership through its existing process. A super admin calls `POST /auth/customer/phone/link-approval/:profileId` with `country` (`GB` or `UA`), `phone` and a written `reason`. The approval is audited, expires after 24 hours and applies once. The customer requests a new code after approval.

At launch, watch Prelude delivery status by market and channel. Use the API's send accepted, send failed and code verified log events to monitor send volume and verification completion. Those events carry no phone numbers, codes or session tokens.

If both `send-sms-hook` and `start` return 503, check the structured Prelude warning in the API logs. `custom_code_not_allowed` requires Prelude to enable custom codes for the application. `invalid_api_key` or `invalid_bearer_token` points to the Railway API token. `unexpected_channels` means Prelude returned a route outside the configured country list. The warning includes the provider HTTP status and request ID when available. [Prelude error codes](https://docs.prelude.so/introduction/errors)
