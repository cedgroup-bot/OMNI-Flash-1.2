# Deployment and production checklist

## 1. Firebase Authentication
1. Create or select the Firebase project.
2. Register a Web App and copy its web configuration into the Vite environment variables.
3. Enable Email/Password under Authentication → Sign-in method.
4. Add the production hostname under Authentication → Settings → Authorized domains.
5. Do not create or expose a service-account private key for this browser/Worker flow.

The Worker verifies Firebase ID tokens against Google's Secure Token public keys. It does not trust client-supplied user IDs.

## 2. Cloudflare
1. Create a D1 database named `omni-flash-db`.
2. Replace the placeholder `database_id` in `wrangler.jsonc` with the database ID.
3. Apply migrations: `npx wrangler d1 migrations apply omni-flash-db --remote`.
4. Build and deploy: `npm ci && npm run build && npx wrangler deploy`.

## 3. Verification before inviting users
- Confirm `/api/health` returns healthy.
- Sign up two distinct Firebase accounts.
- Create a workspace with account A; confirm account B cannot see or access it.
- Confirm unauthenticated API calls receive 401.
- Confirm malformed IDs and invalid payloads receive 400/404.
- Confirm a member can access only workspaces where membership exists.
- Test mobile layout, refresh/deep links, sign-out, and expired-token behavior.

## Security model
Every private API route verifies the bearer token, derives the UID from the verified token, and scopes SQL queries by that UID or a workspace membership join. Never accept an owner UID from the browser as authority.

## Cost note
This project avoids a paid application dependency, but Cloudflare and Firebase free-tier limits and billing policies can change. No claim of zero-cost unlimited hosting is made. Do not enable paid services without explicit approval.