# OMNI Flash 1.2

An open, responsive workspace website for organizing projects and tasks. **No login or account is required.**

## Features
- Overview dashboard with task and workspace statistics
- Multiple workspaces
- Task creation, priority, due dates, and status tracking
- Search and status filters
- Progress tracking and overdue indicators
- Responsive phone, tablet, and desktop layout

## Local data
Workspace data is saved in the current browser's local storage. It is not synchronized across devices or browsers. Clearing browser site data can erase it. This version is a local-first frontend and does not require Firebase sign-in.

## Run
```sh
npm install
npm run dev
```

## Build checks
```sh
npm run typecheck
npm run build
```

The existing authenticated Worker API is retained for possible future backend use; this frontend does not call it. Its authorization checks should remain in place.
