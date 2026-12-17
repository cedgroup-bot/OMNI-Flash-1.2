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
  assert(html.includes("<title>OMNI Flash 1.2 — AI Video Studio</title>"), label + ": studio title missing");
  assert(html.includes('https://js.puter.com/v2/'), label + ": Puter.js SDK missing");
  assert(html.includes("puter.ai.txt2vid"), label + ": Puter text-to-video call missing");
  assert(html.includes('value="wan-ai/wan2.7-t2v"'), label + ": default Wan model missing");
  assert(html.includes('value="vidu/vidu-q3-turbo"'), label + ": Vidu Q3 Turbo missing");
  assert(html.includes('value="vidu/vidu-q3"'), label + ": Vidu Q3 missing");
  assert(html.includes('value="vidu/vidu-q1"'), label + ": Vidu Q1 missing");
  assert(html.includes('id="testMode"'), label + ": test mode control missing");
  assert(html.includes("aspect_ratio:ratioEl.value"), label + ": aspect ratio option missing");
  assert(html.includes("seconds:Number(durationEl.value)"), label + ": duration option missing");
  const scripts = [...html.matchAll(/<script>([\\s\\S]*?)<\\/script>/g)];
  assert(scripts.length === 1, label + ": expected exactly one inline application script");
  new Script(scripts[0][1], { filename: label + "/studio-inline.js" });
  const ids = new Set([...html.matchAll(/\\bid=["']([^"']+)["']/g)].map((match) => match[1]));
  const selectors = [...scripts[0][1].matchAll(/\\$\\(["']([^"']+)["']\\)/g)].map((match) => match[1]);
  const missing = [...new Set(selectors)].filter((id) => !ids.has(id));
  assert(missing.length === 0, label + ": missing DOM IDs: " + missing.join(", "));
  assert(!/gemini|openrouter|generativelanguage\\.googleapis\\.com/i.test(html), label + ": retired provider reference remains");
  assert(!/AIza[0-9A-Za-z_-]{30,}/.test(html), label + ": possible hard-coded Google API key detected");
  assert(!/sk-or-v1-[0-9a-f]{20,}/i.test(html), label + ": possible hard-coded OpenRouter key detected");
  assert(!/api[_-]?key|secret[_-]?key/i.test(html), label + ": unexpected API-key configuration text remains");
  assert(html.includes("Test mode") && html.includes("No developer API key"), label + ": no-key/test-mode messaging missing");
  return { ids: ids.size, selectors: new Set(selectors).size };
}

const sourceCheck = validateHtml(source, "source");
const buildCheck = validateHtml(built, "dist");
assert(app.includes('href="/studio.html"'), "Homepage must link to /studio.html");
console.log("Puter.js Studio source and production build checks passed.");
console.log("DOM IDs: " + sourceCheck.ids + "; literal selectors: " + sourceCheck.selectors);
console.log("Built Studio page validated; homepage link present.");
