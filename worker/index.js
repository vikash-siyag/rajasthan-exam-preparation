export default {
  async fetch(request) {
    const url = new URL(request.url);
    const headers = {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "Content-Type, Authorization"
    };
    if (request.method === "OPTIONS") return new Response(null, { headers });
    if (url.pathname === "/api/health" && request.method === "GET") {
      return Response.json({ ok: true, service: "Rajasthan Exam Preparation API", stage: "foundation" }, { headers });
    }
    return Response.json({ ok: false, error: "Route not found" }, { status: 404, headers });
  }
};
