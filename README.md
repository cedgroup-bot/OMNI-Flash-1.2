# OMNI Flash 1.2

An open, responsive workspace website for organizing projects and tasks. **No login or account is required.**

## Features
- Overview dashboard with task and workspace statistics
- Multiple workspaces and task management
- Task priorities, due dates, status tracking, search, and filters
- Responsive phone, tablet, and desktop layout
- Standalone AI Video Studio at `/studio.html`

## Local data
Workspace data is saved in the current browser's local storage. It is not synchronized across devices or browsers. Clearing browser site data can erase it. This version does not require Firebase sign-in.

## AI Video Studio (Puter.js)
The Studio uses the Puter.js browser SDK for text-to-video generation. It offers Wan and Vidu model choices, 5/8/10-second durations, portrait and landscape aspect ratios, test mode, playback, and download.

1. Open **AI Video Studio** from the workspace.
2. Enter a video prompt and choose a model and settings.
3. Use **Test mode** to check the flow, or start a real generation.
4. If Puter requests it, sign in to your own Puter account.

The Studio does not use Gemini or OpenRouter API keys. Visitors use their own Puter account, and real generation is subject to Puter's current model availability, account allowance, and terms. Test mode does not prove that a real generation will succeed.

## Development
```sh
npm install
npm run dev
npm run typecheck
npm run build
npm run test:studio
```

The existing authenticated Worker API is retained for possible future backend use; this frontend does not call it. Its authorization checks should remain in place.
