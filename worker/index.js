import { handle } from "./extra.js";
import { handleOmr } from "./omr.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "https://rajasthan-exam-preparation.pages.dev",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Admin-Setup-Key",
  "Content-Type": "application/json; charset=utf-8",
  "Vary": "Origin"
};

const ITERATIONS = 100000;
const SESSION_DAYS = 7;

function response(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: CORS_HEADERS
  });
}

function randomHex(length = 32) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

function toBase64(bytes) {
  return btoa(String.fromCharCode(...bytes));
}

function fromBase64(value) {
  return Uint8Array.from(atob(value), c => c.charCodeAt(0));
}

async function sha256(value) {
  const data = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return toBase64(new Uint8Array(hash));
}

async function hashPassword(password, salt = randomHex(16)) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: new TextEncoder().encode(salt),
      iterations: ITERATIONS,
      hash: "SHA-256"
    },
    key,
    256
  );

  return `pbkdf2$${ITERATIONS}$${salt}$${toBase64(new Uint8Array(bits))}`;
}

async function verifyPassword(password, stored) {
  try {
    const [algorithm, iterations, salt, expected] = stored.split("$");

    if (algorithm !== "pbkdf2" || Number(iterations) !== ITERATIONS) {
      return false;
    }

    const actual = await hashPassword(password, salt);
    const a = fromBase64(actual.split("$")[3]);
    const b = fromBase64(expected);

    if (a.length !== b.length) return false;

    let difference = 0;
    for (let i = 0; i < a.length; i++) {
      difference |= a[i] ^ b[i];
    }

    return difference === 0;
  } catch {
    return false;
  }
}

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

async function getAdmin(request, env) {
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";

  if (!token || token.length > 200) return null;

  const tokenHash = await sha256(token);

  const session = await env.DB.prepare(`
    SELECT users.id, users.name, users.email, users.role
    FROM admin_sessions
    JOIN users ON users.id = admin_sessions.user_id
    WHERE admin_sessions.token_hash = ?
      AND admin_sessions.expires_at > ?
      AND users.role = 'admin'
      AND users.is_active = 1
  `).bind(tokenHash, new Date().toISOString()).first();

  return session || null;
}

function validPost(body) {
  const title = String(body.title || "").trim();
  const slug = String(body.slug || "").trim().toLowerCase();
  const status = ["draft", "published", "archived"].includes(body.status)
    ? body.status
    : "draft";

  if (!title || title.length > 250) {
    return { error: "Title is required (maximum 250 characters)" };
  }

  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 200) {
    return { error: "Enter a valid URL slug using lowercase letters, numbers and hyphens" };
  }

  if (String(body.body || "").length > 1000000) {
    return { error: "Post content is too large" };
  }

  return {
    title,
    slug,
    status,
    excerpt: String(body.excerpt || "").slice(0, 1000),
    content: String(body.body || ""),
    categoryId: body.category_id ? Number(body.category_id) : null,
    seoTitle: String(body.seo_title || "").slice(0, 250),
    seoDescription: String(body.seo_description || "").slice(0, 320)
  };
}

const core = {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (
      request.headers.get("Origin") &&
      request.headers.get("Origin") !== "https://rajasthan-exam-preparation.pages.dev"
    ) {
      return response({ ok: false, error: "Origin not allowed" }, 403);
    }

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: CORS_HEADERS
      });
    }

    try {
      // Health Check
      if (path === "/api/health" && request.method === "GET") {
        return response({
          ok: true,
          service: "Rajasthan Exam Preparation API",
          stage: "admin-posts-management"
        });
      }

      // Database Test
      if (path === "/api/db-test" && request.method === "GET") {
        const result = await env.DB.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
        ).all();

        return response({
          ok: true,
          message: "D1 Database connected successfully",
          tables_count: result.results.length,
          tables: result.results.map(row => row.name)
        });
      }

      // First Admin Setup
      if (path === "/api/admin/setup" && request.method === "POST") {
        if (!env.ADMIN_SETUP_KEY) {
          return response({
            ok: false,
            error: "Admin setup secret is missing"
          }, 500);
        }

        const suppliedKey =
          request.headers.get("X-Admin-Setup-Key") || "";

        if (suppliedKey !== env.ADMIN_SETUP_KEY) {
          return response({
            ok: false,
            error: "Invalid setup key"
          }, 403);
        }

        const body = await readBody(request);
        if (!body) {
          return response({ ok: false, error: "Invalid JSON" }, 400);
        }

        const name = String(body.name || "").trim();
        const email = String(body.email || "").trim().toLowerCase();
        const password = String(body.password || "");

        if (name.length < 2 || name.length > 80) {
          return response({ ok: false, error: "Name must be 2-80 characters" }, 400);
        }

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return response({ ok: false, error: "Valid email is required" }, 400);
        }

        if (password.length < 12 || password.length > 128) {
          return response({ ok: false, error: "Password must be 12-128 characters" }, 400);
        }

        const existing = await env.DB.prepare(
          "SELECT id FROM users WHERE role = 'admin' LIMIT 1"
        ).first();

        if (existing) {
          return response({
            ok: false,
            error: "Admin account already exists"
          }, 409);
        }

        const id = randomHex(16);
        const passwordHash = await hashPassword(password);

        await env.DB.prepare(`
          INSERT INTO users
          (id, name, email, password_hash, role, is_active)
          VALUES (?, ?, ?, ?, 'admin', 1)
        `).bind(id, name, email, passwordHash).run();

        return response({
          ok: true,
          message: "First Admin account created successfully"
        }, 201);
      }

      // Admin Login
      if (path === "/api/admin/login" && request.method === "POST") {
        const body = await readBody(request);

        if (!body) {
          return response({ ok: false, error: "Invalid JSON" }, 400);
        }

        const email = String(body.email || "").trim().toLowerCase();
        const password = String(body.password || "");

        const user = await env.DB.prepare(`
          SELECT id, name, email, password_hash
          FROM users
          WHERE email = ? AND role = 'admin' AND is_active = 1
          LIMIT 1
        `).bind(email).first();

        if (!user || !(await verifyPassword(password, user.password_hash))) {
          return response({
            ok: false,
            error: "Invalid email or password"
          }, 401);
        }

        const token = randomHex(32);
        const tokenHash = await sha256(token);
        const expiresAt = new Date(
          Date.now() + SESSION_DAYS * 86400000
        ).toISOString();

        await env.DB.prepare(`
          INSERT INTO admin_sessions
          (id, user_id, token_hash, expires_at)
          VALUES (?, ?, ?, ?)
        `).bind(randomHex(16), user.id, tokenHash, expiresAt).run();

        return response({
          ok: true,
          message: "Login successful",
          token,
          expires_at: expiresAt,
          admin: {
            id: user.id,
            name: user.name,
            email: user.email
          }
        });
      }

      // Current Admin
      if (path === "/api/admin/me" && request.method === "GET") {
        const admin = await getAdmin(request, env);

        if (!admin) {
          return response({ ok: false, error: "Unauthorized" }, 401);
        }

        return response({ ok: true, admin });
      }

      // Admin Logout
      if (path === "/api/admin/logout" && request.method === "POST") {
        const header = request.headers.get("Authorization") || "";
        const token = header.startsWith("Bearer ") ? header.slice(7) : "";

        if (token) {
          await env.DB.prepare(
            "DELETE FROM admin_sessions WHERE token_hash = ?"
          ).bind(await sha256(token)).run();
        }

        return response({
          ok: true,
          message: "Logged out successfully"
        });
      }

      // Admin Posts and Categories Authentication
      
      // Public published posts (no login required)
      if (path === "/api/public/posts" && request.method === "GET") {
        const limit = Math.min(
          Math.max(Number(url.searchParams.get("limit") || 12), 1),
          50
        );

        const result = await env.DB.prepare(`
          SELECT posts.id, posts.title, posts.slug, posts.excerpt,
                 posts.seo_title, posts.seo_description, posts.published_at,
                 categories.name AS category_name
          FROM posts
          LEFT JOIN categories ON categories.id = posts.category_id
          WHERE posts.status = 'published'
          ORDER BY COALESCE(posts.published_at, posts.created_at) DESC
          LIMIT ?
        `).bind(limit).all();

        return response({ ok: true, posts: result.results });
      }

      // Get one published post by slug
      const publicPostMatch = path.match(/^\/api\/public\/posts\/([a-z0-9-]+)$/);

      if (publicPostMatch && request.method === "GET") {
        const post = await env.DB.prepare(`
          SELECT posts.id, posts.title, posts.slug, posts.excerpt,
                 posts.body, posts.seo_title, posts.seo_description,
                 posts.published_at, categories.name AS category_name
          FROM posts
          LEFT JOIN categories ON categories.id = posts.category_id
          WHERE posts.slug = ? AND posts.status = 'published'
          LIMIT 1
        `).bind(publicPostMatch[1]).first();

        if (!post) {
          return response({ ok: false, error: "Post not found" }, 404);
        }

        return response({ ok: true, post });
      }

      if (
        path === "/api/admin/posts" ||
        path.startsWith("/api/admin/posts/") ||
        path === "/api/admin/categories"
      ) {
        const admin = await getAdmin(request, env);

        if (!admin) {
          return response({ ok: false, error: "Unauthorized" }, 401);
        }

        // Get Categories
        if (path === "/api/admin/categories" && request.method === "GET") {
          const result = await env.DB.prepare(`
            SELECT id, name, slug
            FROM categories
            ORDER BY sort_order, name
          `).all();

          return response({
            ok: true,
            categories: result.results
          });
        }

        // Get All Posts
        if (path === "/api/admin/posts" && request.method === "GET") {
          const result = await env.DB.prepare(`
            SELECT posts.*, categories.name AS category_name
            FROM posts
            LEFT JOIN categories ON categories.id = posts.category_id
            ORDER BY posts.updated_at DESC
            LIMIT 200
          `).all();

          return response({
            ok: true,
            posts: result.results
          });
        }

        // Create New Post
        if (path === "/api/admin/posts" && request.method === "POST") {
          const body = await readBody(request);

          if (!body) {
            return response({ ok: false, error: "Invalid JSON" }, 400);
          }

          const post = validPost(body);

          if (post.error) {
            return response({ ok: false, error: post.error }, 400);
          }

          try {
            const result = await env.DB.prepare(`
              INSERT INTO posts (
                title, slug, excerpt, body, category_id,
                status, seo_title, seo_description, published_at
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).bind(
              post.title,
              post.slug,
              post.excerpt,
              post.content,
              post.categoryId,
              post.status,
              post.seoTitle,
              post.seoDescription,
              post.status === "published" ? new Date().toISOString() : null
            ).run();

            return response({
              ok: true,
              message: "Post created successfully",
              id: result.meta.last_row_id
            }, 201);
          } catch (error) {
            return response({
              ok: false,
              error: "Could not create post. Check duplicate slug or category."
            }, 400);
          }
        }

        // Single Post ID
        const match = path.match(/^\/api\/admin\/posts\/(\d+)$/);

        if (match) {
          const id = Number(match[1]);

          // Get Single Post
          if (request.method === "GET") {
            const post = await env.DB.prepare(
              "SELECT * FROM posts WHERE id = ?"
            ).bind(id).first();

            if (!post) {
              return response({ ok: false, error: "Post not found" }, 404);
            }

            return response({ ok: true, post });
          }

          // Update Post
          if (request.method === "PUT") {
            const body = await readBody(request);

            if (!body) {
              return response({ ok: false, error: "Invalid JSON" }, 400);
            }

            const post = validPost(body);

            if (post.error) {
              return response({ ok: false, error: post.error }, 400);
            }

            try {
              const result = await env.DB.prepare(`
                UPDATE posts SET
                  title = ?,
                  slug = ?,
                  excerpt = ?,
                  body = ?,
                  category_id = ?,
                  status = ?,
                  seo_title = ?,
                  seo_description = ?,
                  published_at = CASE
                    WHEN ? = 'published'
                    THEN COALESCE(published_at, ?)
                    ELSE NULL
                  END,
                  updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
              `).bind(
                post.title,
                post.slug,
                post.excerpt,
                post.content,
                post.categoryId,
                post.status,
                post.seoTitle,
                post.seoDescription,
                post.status,
                new Date().toISOString(),
                id
              ).run();

              return response({
                ok: true,
                message: "Post updated successfully",
                changes: result.meta.changes
              });
            } catch (error) {
              return response({
                ok: false,
                error: "Could not update post. Check duplicate slug or category."
              }, 400);
            }
          }

          // Delete Post
          if (request.method === "DELETE") {
            const result = await env.DB.prepare(
              "DELETE FROM posts WHERE id = ?"
            ).bind(id).run();

            return response({
              ok: true,
              message: "Post deleted successfully",
              changes: result.meta.changes
            });
          }
        }
      }

      return response({
        ok: false,
        error: "API route not found"
      }, 404);

    } catch (error) {
      console.error("API error:", error);

      return response({
        ok: false,
        error: "Internal server error"
      }, 500);
    }
  }
};

export default {
  async fetch(request, env) {
    const helpers = { response, readBody, getAdmin, hashPassword, verifyPassword, sha256, randomHex };
    // OMR & Result Management (/api/omr/*, /api/admin/omr/*). Returns null for every other route -> existing handlers run unchanged.
    const omr = await handleOmr(request, env, helpers);
    return omr || handle(request, env, core, helpers);
  }
};
