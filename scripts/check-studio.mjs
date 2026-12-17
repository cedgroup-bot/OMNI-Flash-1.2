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
  assert(html.includes("puter.ai.txt2vid(fullPrompt,options)"), label + ": real Puter generation call missing");
  assert(html.includes("options.puter_output_path=outputPath"), label + ": generated videos must be persisted to the Puter filesystem");
  assert(html.includes("puter.ui.showSaveFilePicker(currentVideoSrc,filename,\"url\")"), label + ": persistent Puter save picker missing");
  assert(html.includes("picker.undefinedOnCancel"), label + ": save cancellation must not leave the download action pending");
  for (const model of ["wan-ai/wan2.7-t2v", "vidu/vidu-q3-turbo", "vidu/vidu-q3", "vidu/vidu-q1"]) {
    assert(html.includes('value="' + model + '"'), label + ": missing model " + model);
  }
  assert(html.includes('size:"720P"') && html.includes("width:portrait?720:1280,height:portrait?1280:720"), label + ": Wan 2.7 documented resolution/aspect options missing");
  assert(html.includes('size:portrait?"1080x1920":"1920x1080"'), label + ": Vidu Q1 supported output sizes missing");
  assert(html.includes('durationEl.disabled=true') && html.includes("Provider default"), label + ": model-specific duration restrictions missing");
  assert(html.includes('return {model};'), label + ": Vidu Q3 must use documented provider defaults");
  assert(!/test\s*mode|sample\s*video|test_mode|txt2vid\([^;]*,\s*true\)/i.test(html), label + ": demo/test generation path remains");
  assert(!html.includes("aspect_ratio:"), label + ": unsupported aspect_ratio option remains");
  assert(!/gemini|openrouter|generativelanguage\.googleapis\.com/i.test(html), label + ": retired provider reference remains");
  assert(!/AIza[0-9A-Za-z_-]{30,}/.test(html), label + ": possible hard-coded Google API key detected");
  assert(!/sk-or-v1-[0-9a-f]{20,}/i.test(html), label + ": possible hard-coded OpenRouter key detected");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert(scripts.length === 1, label + ": expected exactly one inline application script");
  new Script(scripts[0][1], { filename: label + "/studio-inline.js" });
  const ids = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map((match) => match[1]));
  const selectors = [...scripts[0][1].matchAll(/\$\(["']([^"']+)["']\)/g)].map((match) => match[1]);
  const missing = [...new Set(selectors)].filter((id) => !ids.has(id));
  assert(missing.length === 0, label + ": missing DOM IDs: " + missing.join(", "));
  return { ids: ids.size, selectors: new Set(selectors).size };
}

const sourceCheck = validateHtml(source, "source");
validateHtml(built, "dist");
assert(app.includes('href="/studio.html"'), "Homepage must link to /studio.html");
console.log("Real-only Puter.js Studio source and production build checks passed.");
console.log("Model-specific documented options validated; DOM IDs: " + sourceCheck.ids + "; literal selectors: " + sourceCheck.selectors);
console.log("Demo path absent; homepage link present.");
