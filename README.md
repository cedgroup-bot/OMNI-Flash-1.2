# OMNI Flash 1.2

An open, responsive workspace website for organizing projects and tasks. **No login or account is required for the workspace.**

## Features
- Overview dashboard with task and workspace statistics
- Multiple workspaces and task management
- Task priorities, due dates, status tracking, search, and filters
- Responsive phone, tablet, and desktop layout
- Live AI Video Studio at `/studio.html`

## Local data
Workspace data is saved in the current browser's local storage. It is not synchronized across devices or browsers. Clearing browser site data can erase it. This version does not require Firebase sign-in.

## AI Video Studio (Puter.js)
The Studio sends real text-to-video generation requests through the Puter.js browser SDK. **There is no sample-video or demo mode.** Available model choices include Wan 2.7 and Vidu Q3/Q3 Turbo/Q1, with portrait/landscape output settings.

1. Open **AI Video Studio** from the workspace.
2. Enter a detailed video prompt and choose a model and settings.
3. Start **Generate real video**.
4. If Puter requests it, sign in to your own Puter account and approve the request.

The Studio does not use Gemini or OpenRouter API keys. Each visitor uses their own Puter account. Real generation may consume that account's AI credits and is subject to Puter's current model availability, pricing, balance, rate limits, and terms. Video rendering may take several minutes. Some model-specific settings, such as duration, are limited by the selected model.

## Development
```sh
npm install
npm run dev
npm run typecheck
npm run build
npm run test:studio
```

The existing authenticated Worker API is retained for possible future backend use; this frontend does not call it. Its authorization checks should remain in place.
