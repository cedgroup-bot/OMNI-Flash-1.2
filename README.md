# OMNI Flash 1.2

An open, responsive workspace website with a first-party AI assistant.

## Features
- Overview dashboard with task and workspace statistics
- Multiple workspaces and task management
- Task priorities, due dates, status tracking, search, and filters
- Responsive phone, tablet, and desktop layout
- **OMNI Core AI** at `/ai.html`, powered by a self-hosted open-weight model

## OMNI Core AI

The AI chat interface sends requests to the same-origin Cloudflare Worker route `/api/ai/chat`. The Worker forwards requests to an OMNI-controlled inference gateway. The model is hosted by OMNI on a GPU server; there is no Puter SDK, Gemini API, OpenRouter API, or other third-party inference provider in this path. Users do not need a Puter account or an AI provider key.

The initial model is Qwen3-4B-Instruct-2507 under Apache 2.0. See [ai-server/README.md](ai-server/README.md) for GPU host requirements, Docker setup, and Worker connection steps.

**The model host is separate from Cloudflare Pages.** The repository contains the self-hosted deployment stack, but a real AI response will only work after a GPU host is provisioned, the gateway is deployed, and the two Worker secrets `OMNI_INFERENCE_URL` and `OMNI_INFERENCE_TOKEN` are configured. The website shows a setup-required state until then. Do not describe the AI as live before a real prompt returns from the deployed model.

## Local data

Workspace data is saved in the current browser's local storage. It is not synchronized across devices or browsers. Clearing browser site data can erase it. The workspace does not require sign-in.

## Development

```sh
npm install
npm run dev
npm run typecheck
npm run build
npm run test:ai
```

The existing authenticated Worker workspace API remains protected by Firebase token verification. The new AI chat route is intentionally separate from workspace authentication; The Worker applies an approximate limit of 8 requests per minute per client IP in each Cloudflare location. Shared mobile-network IPs can share this allowance; the limit is an abuse-control guard, not a billing or identity system. Keep the origin gateway token private.
