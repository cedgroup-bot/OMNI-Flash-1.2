const UPSTREAM = "https://openrouter.ai/api/v1/chat/completions";
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

function jsonError(message, status = 500) {
  return new Response(JSON.stringify({ error: { message } }), { status, headers: JSON_HEADERS });
}

export async function onRequest({ request, env }) {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  }
  const key = env.OPENROUTER_API_KEY;
  if (!key) return jsonError("OpenRouter server secret is not configured for this deployment environment.", 503);
  const length = Number(request.headers.get("content-length") || 0);
  if (length > 256 * 1024) return jsonError("Request body exceeds the 256 KB limit.", 413);
  if (!(request.headers.get("content-type") || "").includes("application/json")) {
    return jsonError("Content-Type must be application/json.", 415);
  }

  let payload;
  try {
    const raw = await request.text();
    if (raw.length > 256 * 1024) return jsonError("Request body exceeds the 256 KB limit.", 413);
    payload = JSON.parse(raw);
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }
  if (!payload || !Array.isArray(payload.messages) || payload.messages.length > 20) {
    return jsonError("A valid messages array is required (maximum 20 messages).", 400);
  }
  payload.model = "openrouter/free";
  payload.max_tokens = Math.min(Number(payload.max_tokens) || 1400, 1800);

  try {
    const upstream = await fetch(UPSTREAM, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
        "HTTP-Referer": new URL(request.url).origin,
        "X-Title": "OMNI Flash 1.2 Studio"
      },
      body: JSON.stringify(payload)
    });
    const responseBody = await upstream.text();
    return new Response(responseBody, {
      status: upstream.status,
      headers: {
        ...JSON_HEADERS,
        ...(upstream.headers.get("retry-after") ? { "retry-after": upstream.headers.get("retry-after") } : {})
      }
    });
  } catch {
    return jsonError("Could not reach OpenRouter. Try again later.", 502);
  }
}
