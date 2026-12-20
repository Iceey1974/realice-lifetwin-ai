# RealIce LifeTwin AI — private video proof of concept

Status: **development only; not deployed or ready for public users.** Main remains unchanged. The development index now includes a private manually controlled video panel, enabled in the development browser by appending `?avatarBeta=1`; it stays hidden during normal use.

## Architecture
- Existing RealIce text/personality/memory service and ElevenLabs test voice stay in place.
- The separate Supabase edge function creates a private, expiring Daily room and short-lived publish-only/avatar and receive-only/viewer credentials. Then it starts LemonSlice's direct WebSocket integration using the original JPEG/PNG bytes and explicitly sets `edit_image: false` (no automatic reframing). A generated video may still differ visually from its source; test fidelity.
- The browser client receives only viewer/session credentials. It converts the existing synthesized audio into mono 16 kHz PCM16, sends 100 ms chunks and an end marker, receives avatar video and audio through Daily, and waits for the vendor's playback completion event.
- No caller camera/microphone is sent to Daily. Stop explicitly sends termination; room/token expiry and vendor idle timeout are fallbacks. Vendor termination and billing behavior must be verified in a real test.
- One reserved attempt per UTC day across the entire private beta, including failed setup. It requires a verified allowlisted account and affirmative consent. Room expiry is 150 seconds after reservation; vendor idle timeout is 45 seconds. Do not interpret these as a verified hard monetary cap.

## Before deployment
1. Set up a Daily developer account and confirm plan limits. Confirm LemonSlice paid Starter API access. Do not enable auto-recharge or purchase another service without explicit approval.
2. Confirm vendor privacy terms and data handling. For development, use only a synthetic adult face or the authorized tester's own image with clear consent. No real customer/loved-one pictures or sensitive conversations. LemonSlice advised that self-service plans do not offer account-wide training opt-out; Enterprise terms may differ.
3. Create the necessary secrets directly in Supabase's Edge Function secrets dashboard (never in this repository or chat): `DAILY_API_KEY`, `LEMONSLICE_API_KEY`, `LIFETWIN_AVATAR_TEST_UID`. The switch `LIFETWIN_AVATAR_ENABLED` must remain absent/false until deliberate setup. The function uses the Supabase environment's project API keys, supporting the new and legacy variables.
4. Review and apply the separate reservation table SQL to a development environment, verify RLS/access privileges, deploy the new edge function only, and verify JWT handling. Existing live functions are not replaced.
5. The gated interface in this branch supplies the existing authenticated session, consent controls and original photo bytes to the new endpoint, passes the returned credentials to `AvatarVideoSession`, and sends standard Tatiana audio from the existing voice endpoint. Daily JS is pinned to version 0.96.0 and loaded on explicit start. The Stop button, sign-out, scope changes, disclosure expiration and tab/page exit end the session. The microphone and ordinary local voice controls are blocked during video. The development index requires the URL opt-in and backend allowlist; the query flag alone is not an authorization control. Revisit dependency integrity and browser compatibility before deployment. Do not enable or publish until browser autoplay, remote tracks and cancellation have been verified.
6. Verify remote video, lip sync, user-selected original face, voice alignment, playback completion, disconnection on stop, provider usage and termination, token scope, cost, and mobile behavior. No promised exact match or production-ready video until tested. Ultimately re-evaluate consent, provider data retention, age restrictions, deletion, billing and security before opening the beta to customers.

## Local automated checks
Run `node --test avatar-beta/*.test.mjs` (14 tests passed locally, including mocked UI lifecycle). These are mock-provider and protocol tests, not live Daily/LemonSlice tests. The included `node avatar-beta/browser-smoke.cjs` uses a mocked backend and requires Playwright plus an installed Chromium binary (set CHROMIUM_PATH if needed). Browser smoke execution is pending because Chromium was unavailable in the development environment. Browser audio conversion and remote-video rendering need real device testing.

## References
- https://lemonslice.com/docs/websocket
- https://docs.daily.co/reference/rest-api/rooms/create-room
- https://docs.daily.co/reference/rest-api/meeting-tokens/create-meeting-token
- https://docs.daily.co/reference/daily-js/daily-call-client
- https://www.daily.co/pricing/video-sdk/
- https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys
