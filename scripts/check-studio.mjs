import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const read = (path) => readFileSync(new URL(path, import.meta.url).pathname, "utf8");
const source = read("../studio.html");
const built = read("../dist/studio.html");
const app = read("../src/App.tsx");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function validateHtml(html, label) {
  assert(html.includes("<title>Gemini Omni 1.2 Flash"), label + ": Studio title missing");
  assert(html.includes("gemini-omni-1.2-flash"), label + ": model identifier missing");
  assert(html.includes("aiplatform.googleapis.com/v1beta1/projects/") && html.includes("/locations/global/interactions"), label + ": Vertex AI Interactions API endpoint missing");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert(scripts.length === 1, label + ": expected exactly one inline application script");
  new Script(scripts[0][1], { filename: label + "/studio-inline.js" });
  const ids = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map((match) => match[1]));
  const selectors = [...scripts[0][1].matchAll(/\$\(["']([^"']+)["']\)/g)].map((match) => match[1]);
  const missing = [...new Set(selectors)].filter((id) => !ids.has(id));
  assert(missing.length === 0, label + ": missing DOM IDs: " + missing.join(", "));
  assert(html.includes("x-goog-api-key"), label + ": Gemini API key header handling missing");
  assert(html.includes("openrouter/free") && html.includes("openrouter.ai/api/v1/chat/completions"), label + ": OpenRouter free text assistant missing");
  assert(html.includes("omni_openrouter_api_key"), label + ": OpenRouter browser key storage missing");
  const requiredAssistantIds = [
    "assistantTask", "assistantNotes", "assistantRun", "assistantStatus",
    "assistantResult", "assistantUse", "openrouterKey", "saveOpenrouterKey",
    "clearOpenrouterKey"
  ];
  for (const id of requiredAssistantIds) {
    assert(ids.has(id), label + ": missing OpenRouter assistant control: " + id);
  }
  assert(html.includes('model:"openrouter/free"'), label + ": free-model router selection missing");
  assert(html.includes('"Authorization":"Bearer "+openrouterKey'), label + ": OpenRouter bearer authentication missing");
  assert(html.includes('localStorage.removeItem("omni_openrouter_api_key")'), label + ": OpenRouter key clear action missing");
  assert(html.includes('return [f]'), label + ": Gemini response_format must be an array");
  assert(html.includes('previous_interaction_id'), label + ": multi-turn interaction support missing");
  assert(html.includes('HTTP 429') || html.includes('code===429'), label + ": Gemini rate-limit guidance missing");
  assert(html.includes('status===429') || html.includes('res.status===429'), label + ": OpenRouter rate-limit guidance missing");
  assert(!/AIza[0-9A-Za-z_-]{30,}/.test(html), label + ": possible hard-coded Google API key detected");
  assert(!/sk-or-v1-[0-9a-f]{20,}/i.test(html), label + ": possible hard-coded OpenRouter key detected");
  assert(!/generativelanguage\.googleapis\.com[^"' ]*\?key=/i.test(html), label + ": API key must not be placed in URL");
  return { ids: ids.size, selectors: new Set(selectors).size };
}

const sourceCheck = validateHtml(source, "source");
const buildCheck = validateHtml(built, "dist");
assert(app.includes('href="/studio.html"'), "Homepage must link to /studio.html");
console.log("Studio source and production build checks passed.");
console.log("DOM IDs: " + sourceCheck.ids + "; literal selectors: " + sourceCheck.selectors);
console.log("Built Studio page validated; homepage link present.");
