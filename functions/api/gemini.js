const UPSTREAM = "https://aiplatform.googleapis.com/v1beta1/projects/384007976545/locations/global/interactions";
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

function jsonError(message, status = 500) {
  return new Response(JSON.stringify({ error: { message } }), { status, headers: JSON_HEADERS });
}

export async function onRequest({ request, env }) {
  if (request.method !== "GET" && request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
  }
  const key = env.GEMINI_API_KEY;
  if (!key) return jsonError("Gemini server secret is not configured for this deployment environment.", 503);

  const incoming = new URL(request.url);
  const interactionId = incoming.searchParams.get("id");
  let target = UPSTREAM;
  let body;
  if (request.method === "GET") {
    if (!interactionId || interactionId.length > 256 || !/^[A-Za-z0-9_-]+$/.test(interactionId)) {
      return jsonError("A valid interaction id is required.", 400);
    }
    target += "/" + encodeURIComponent(interactionId);
  } else {
    const length = Number(request.headers.get("content-length") || 0);
    if (length > 20 * 1024 * 1024) return jsonError("Request body exceeds the 20 MB limit.", 413);
    const type = request.headers.get("content-type") || "";
    if (!type.includes("application/json")) return jsonError("Content-Type must be application/json.", 415);
    body = await request.text();
    if (body.length > 20 * 1024 * 1024) return jsonError("Request body exceeds the 20 MB limit.", 413);
    try { JSON.parse(body); } catch { return jsonError("Request body must be valid JSON.", 400); }
  }

  try {
    const upstream = await fetch(target, {
      method: request.method,
      headers: { "x-goog-api-key": key, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body } : {})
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
    return jsonError("Could not reach the Gemini API. Try again later.", 502);
  }
}
