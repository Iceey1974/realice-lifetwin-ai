# Staging avatar integration audit — 2026-12-23

This is development-only work. Keep the live branch untouched and the paid video switch disabled.

## Confirmed
- The eight files under avatar-beta/ were restored from the older avatar-video-beta branch into staging.
- Staging index.html still contains avatarStage/avatarViewport placeholder; it has not yet been wired to the restored avatarBetaPanel.
- The older beta index.html contains a gated avatarBetaPanel and imports avatar-beta/panel.mjs.
- The website's Supabase authentication client targets production project ezotdgxyxoqahqtnzfqc, while the avatar Edge Function targets staging project tpvufknvndmmueggwqqb.
- The older beta's authenticatedFetch sends a production Supabase access token to the staging function. This project mismatch must be addressed before testing; do not bypass JWT validation or expose service secrets.
- The staging Edge Function has a hardcoded STAGING_AVATAR_TEST_READY=false guard. Keep it disabled until an explicitly authorized private test.

## Next safe steps
1. Add the avatarBetaPanel controls to the staging-only page, retaining consent disclosures and the ability to stop the session.
2. Implement a staging-authenticated test session or properly authorized backend relay. Never send a service-role secret to the browser.
3. Verify the exact LemonSlice/Daily video transport requirements and test the frontend with mocked session data, without paid API calls.
4. Confirm mobile controls, loading/error states, and logout/session cleanup.
5. Only after successful nonpaid checks, request explicit approval for a private paid video test. Public launch and billing require separate approval.
