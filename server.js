import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { Database } from "bun:sqlite";

const DATABASE_URL = process.env.DATABASE_URL || "urls.db";
const PORT = Number(process.env.PORT) || 3000;

// --- Database setup -------------------------------------------------------
const db = new Database(DATABASE_URL);
db.exec(`
  CREATE TABLE IF NOT EXISTS urls (
    code       TEXT PRIMARY KEY,
    target     TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    hits       INTEGER NOT NULL DEFAULT 0
  );
`);

const insertUrl = db.query(
  "INSERT INTO urls (code, target, created_at, hits) VALUES (?, ?, ?, 0)"
);
const findByCode = db.query("SELECT * FROM urls WHERE code = ?");
const findByTarget = db.query("SELECT * FROM urls WHERE target = ?");
const bumpHits = db.query("UPDATE urls SET hits = hits + 1 WHERE code = ?");

// --- Helpers --------------------------------------------------------------
const ALPHABET =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function makeCode(len = 6) {
  let code = "";
  for (let i = 0; i < len; i++) {
    code += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  }
  return code;
}

function uniqueCode() {
  // Extremely unlikely to collide, but guard anyway.
  for (let attempts = 0; attempts < 10; attempts++) {
    const code = makeCode();
    if (!findByCode.get(code)) return code;
  }
  return makeCode(8);
}

function normalizeUrl(raw) {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  // Prepend https:// if the user omitted a scheme.
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (url.hostname.includes(".")) return url.toString();
    return null;
  } catch {
    return null;
  }
}

// --- App ------------------------------------------------------------------
const app = new Hono();

// Create a short link
app.post("/api/shorten", async (c) => {
  let body;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid request body." }, 400);
  }

  const target = normalizeUrl(body?.url);
  if (!target) {
    return c.json({ error: "Please enter a valid URL." }, 400);
  }

  // Reuse an existing code for the same target so we don't pile up duplicates.
  const existing = findByTarget.get(target);
  const code = existing ? existing.code : uniqueCode();
  if (!existing) insertUrl.run(code, target, Date.now());

  const origin = new URL(c.req.url).origin;
  return c.json({
    code,
    target,
    shortUrl: `${origin}/s/${code}`,
    reused: Boolean(existing),
  });
});

// Redirect a short link
app.get("/s/:code", (c) => {
  const code = c.req.param("code");
  const row = findByCode.get(code);
  if (!row) {
    return c.html(
      `<!doctype html><meta charset="utf-8"><title>Not found</title>
       <body style="font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0;background:#0f172a;color:#e2e8f0">
       <div style="text-align:center"><h1 style="font-size:3rem;margin:0">404</h1>
       <p>That short link doesn't exist.</p>
       <a href="/" style="color:#818cf8">← Go home</a></div></body>`,
      404
    );
  }
  bumpHits.run(code);
  return c.redirect(row.target, 302);
});

// Static assets (index.html and anything under public/)
app.use("/*", serveStatic({ root: "./public" }));

export default {
  port: PORT,
  fetch: app.fetch,
};
