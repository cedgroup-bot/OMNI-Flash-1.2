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

## Gemini Omni video studio

The website includes a standalone video-generation studio at `/studio.html`, also linked from the workspace header. It uses the Gemini Interactions API with `gemini-omni-1.2-flash` for video generation and supported follow-up operations.

1. Open **AI Video Studio** from the workspace header.
2. Open **Settings** and enter your own Gemini API key.
3. Write a prompt, optionally add reference images or start/end frames, and choose the generation settings.
4. Generate and review the returned video. Follow-up edit, extension, and upscale actions require the previous interaction to remain available.

**API key security:** The key is stored in this browser's `localStorage` and sent directly to Google's API. It is not read from GitHub Actions Secrets and must not be embedded in the public website. Anyone with access to this browser profile or page can potentially retrieve it. A shared public deployment needs a server-side proxy with a protected secret instead.

**Google service costs:** Video generation is a Google API operation and may require an eligible paid tier, billing, or credits. The website itself does not add a separate subscription or billing system. Cloud Storage URI delivery requires a writable `gs://` bucket; the URI alone is not a browser-playable download link.

## Free text AI assistant

The Studio includes an optional OpenRouter text assistant for prompt improvement, storyboards, concept ideas, and sound/dialogue planning. It uses the `openrouter/free` router and requires the user to create and enter their own OpenRouter API key in Studio Settings. The key is stored in that browser's localStorage and sent directly to OpenRouter; do not use a shared or privileged account key on a public/shared device.

OpenRouter's free-model availability and rate limits can change. The current free-variant limit is 20 requests per minute and 50 requests per day for accounts that have not purchased credits; failed attempts count toward the daily cap. This assistant is text-only and does not replace Gemini Omni video generation. See the [OpenRouter free models](https://openrouter.ai/collections/free-models) and [rate limits](https://openrouter.ai/docs/api-reference/limits) documentation.

Cloudflare Workers AI is not enabled in this deployment yet. It requires a Workers AI binding on the Pages project and a protected, abuse-limited server endpoint. It must not be exposed as an unrestricted public proxy, because inference can consume account usage.

## Studio validation

Run the production build and Studio smoke tests with:

```sh
npm run typecheck
npm run build
npm run test:studio
```

The smoke test checks the source and built Studio page, JavaScript syntax, required DOM element references, model/API identifiers, API-key header handling, and the homepage Studio link.
