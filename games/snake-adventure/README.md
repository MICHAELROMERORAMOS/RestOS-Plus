# Snake Adventure V1.2 — online beta

Separate Cloudflare Worker. Do not replace or deploy the restaurant Worker. No restaurant data or Supabase access.

## Deploy
Cloudflare dashboard > Workers & Pages > Create application > Connect GitHub. Select RestOS-Plus, production branch snake-adventure-online, root directory games/snake-adventure, build command empty (or node --test rules.test.mjs), deploy command npx wrangler deploy. Review plan/quotas before deployment. Start with the generated workers.dev URL. Add a custom domain games.restosplus.com under this new Worker's Domains & Routes only after testing. In the existing restosplus.com zone, create a Single Redirect exact path /RESTOS/templo-de-la-serpiente to https://games.restosplus.com/ preserving query string. Do not modify the restaurant Worker or DNS root.

Local: cd games/snake-adventure; node --test rules.test.mjs; npx wrangler dev.
Online testing: create a room in one browser; copy invitation to a different browser or private session; join; host starts; alternate turns; test snake, ladder, winning and refreshing same tab. Server uses durable room state, random bearer tokens and server-side dice/turn validation. State polling every 1.4 seconds when visible. Rooms expire after 24 hours without a mutating action. Browser sessionStorage supports reconnection in the same tab. No accounts, matchmaking, host transfer, or production anti-abuse limits yet. Enable rate limiting before public promotion. Keep the game origin isolated from restaurant sessions. No APK or PWA in this release.

## Root-directory troubleshooting
If a build reports `Failed: root directory not found`, verify that the Worker production branch is `snake-adventure-online` (not `main`) and that its root directory is `games/snake-adventure`. Use a fresh push on that branch to trigger a new production build rather than retrying the original commit.

## V1.2.1: invitations and room lifecycle
Copy the raw 12-character room code or separately copy/share the invitation URL; join accepts either. Android clipboard fallback and selectable room code. Leaving the lobby or game opens a three-option dialog: keep playing, save and return later, or forfeit permanently. Recovery credentials are stored in the same browser (not shared in invitation links), subject to 24-hour room expiration after the last mutating action. Explicit abandonment removes a lobby member (the next member becomes host), or marks an active player forfeited and revokes their room token; turns skip forfeited players and the final remaining player wins. Temporary absence does not advance that player's turn. Test on two separate phones or browser profiles; browsers can block persistent storage.
