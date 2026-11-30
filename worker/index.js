
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "https://rajasthan-exam-preparation.pages.dev",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Content-Type": "application/json; charset=utf-8"
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: CORS_HEADERS
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: CORS_HEADERS
      });
    }

    if (request.method !== "GET") {
      return jsonResponse({
        ok: false,
        error: "Method not allowed"
      }, 405);
    }

    // API Health Check
    if (url.pathname === "/api/health") {
      return jsonResponse({
        ok: true,
        service: "Rajasthan Exam Preparation API",
        stage: "database-connection-test"
      });
    }

    // D1 Database Connection Test
    if (url.pathname === "/api/db-test") {
      try {
        if (!env.DB) {
          throw new Error("D1 database binding DB not found");
        }

        const result = await env.DB.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
        ).all();

        return jsonResponse({
          ok: true,
          message: "D1 Database connected successfully!",
          database: "rajasthan-exam-db",
          tables_count: result.results.length,
          tables: result.results.map(row => row.name)
        });

      } catch (error) {
        return jsonResponse({
          ok: false,
          message: "Database connection failed",
          error: error.message
        }, 500);
      }
    }

    return jsonResponse({
      ok: false,
      error: "API route not found"
    }, 404);
  }
};
