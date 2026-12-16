# OMNI Flash 1.2

OMNI Flash is an open, no-login workspace website for organizing projects and tasks.

## Current website features

- Opens directly to the workspace dashboard; no sign-in or registration screen.
- Create and manage multiple workspaces.
- Add tasks with priority and due dates.
- Move tasks between To do, In progress, and Done.
- Search and filter tasks.
- View progress, completed tasks, and overdue tasks.
- Responsive layout for phones, tablets, and desktop browsers.

## Data and privacy

This version stores workspace and task data in the browser's local storage on the device being used. No account is required and the website does not send this local workspace data to a server. Data is not automatically synchronized between browsers or devices. Clearing browser site data can erase locally stored work, so export/backup functionality should be added before relying on this for important records.

## Run locally

```sh
npm install
npm run dev
```

## Verify a production build

```sh
npm run typecheck
npm run build
```

## Backend note

The existing Cloudflare Worker and D1 migration files are retained for future backend development. The current no-login website does not call the authenticated API. Do not treat the retained API as public or remove its authorization checks without a separate security review.


## Cloudflare Pages

The production Pages project is `omni-flash-1-2`.

- Production branch: `feat/open-no-login-website`
- Build command: `npm run build`
- Build output directory: `dist`
- Public URL: https://omni-flash-1-2.pages.dev

The frontend remains open without login. Workspace and task data remains browser-local; it is not a shared multi-user database.
