import type { Express, Request, Response } from "express";
import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import * as db from "../db";
import { getSessionCookieOptions } from "./cookies";
import { sdk } from "./sdk";

/**
 * LOCAL DEVELOPMENT LOGIN — never available in production.
 *
 * Real sign-in goes through the Manus OAuth server, which you can't reach when
 * running the app on your own computer. This adds a tiny "type a name, click
 * sign in" page so you can use the app locally.
 *
 * It only switches on when ALL of these are true:
 *   1. NODE_ENV is "development" (pnpm dev), and
 *   2. LOCAL_DEV_LOGIN=true is set in .env (opt-in), and
 *   3. the request comes from this same computer (127.0.0.1 / ::1).
 * The Vite dev server listens on every network interface, so check 3 stops
 * other devices on your Wi-Fi from logging in as anyone.
 */
export function isDevLoginEnabled() {
  return process.env.NODE_ENV === "development" && process.env.LOCAL_DEV_LOGIN === "true";
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function isFromThisComputer(req: Request) {
  // Use the real socket address, not X-Forwarded-For (which anyone can fake).
  return LOOPBACK.has(req.socket.remoteAddress ?? "");
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);

const page = (message = "") => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AgriNova local sign-in</title>
<style>body{font-family:system-ui,sans-serif;background:#f9f9f8;display:grid;place-items:center;min-height:100vh;margin:0}
form{background:#fff;border:1px solid #dce6dc;border-radius:16px;padding:32px;width:min(360px,90vw)}
h1{font-size:20px;color:#012d1d;margin:0 0 6px}p{color:#607068;font-size:14px;margin:0 0 18px}
label{font-size:14px;color:#012d1d}input{width:100%;box-sizing:border-box;padding:10px;margin:6px 0 16px;border:1px solid #cfd8cf;border-radius:8px;font-size:15px}
button{width:100%;padding:11px;border:0;border-radius:8px;background:#2D6A4F;color:#fff;font-size:15px;cursor:pointer}
.err{color:#b42318}</style></head>
<body><form method="post" action="/api/dev/login">
<h1>Local development sign-in</h1>
<p>Only available on this computer while running <code>pnpm dev</code>. Each name is a separate farmer account.</p>
${message ? `<p class="err">${escapeHtml(message)}</p>` : ""}
<label for="name">Your name</label>
<input id="name" name="name" required minlength="2" maxlength="40" value="Local Farmer" autofocus>
<button type="submit">Sign in</button>
</form></body></html>`;

export function registerDevLoginRoutes(app: Express) {
  if (!isDevLoginEnabled()) return;
  console.warn("[DevLogin] LOCAL_DEV_LOGIN is on: /api/dev/login works from this computer only. Never enable it on a server.");

  app.get("/api/dev/login", (req: Request, res: Response) => {
    if (!isFromThisComputer(req)) return res.status(403).send("Local sign-in only works from this computer.");
    res.type("html").send(page());
  });

  app.post("/api/dev/login", async (req: Request, res: Response) => {
    if (!isFromThisComputer(req)) return res.status(403).send("Local sign-in only works from this computer.");
    const fetchSite = req.headers["sec-fetch-site"];
    if (typeof fetchSite === "string" && fetchSite !== "same-origin" && fetchSite !== "none") {
      return res.status(403).send("Cross-site sign-in is not allowed.");
    }
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    if (name.length < 2 || name.length > 40) return res.status(400).type("html").send(page("Enter a name between 2 and 40 characters."));

    // Same name -> same account, so your fields are still there next time.
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "farmer";
    const openId = `local-dev-${slug}`;
    try {
      await db.upsertUser({ openId, name, email: null, loginMethod: "local-dev", lastSignedIn: new Date() });
      const token = await sdk.createSessionToken(openId, { name, expiresInMs: ONE_YEAR_MS });
      res.cookie(COOKIE_NAME, token, { ...getSessionCookieOptions(req), maxAge: ONE_YEAR_MS });
      return res.redirect(302, "/");
    } catch (error) {
      console.error("[DevLogin] failed", error);
      return res.status(500).type("html").send(page("Sign-in failed. Is the database running and JWT_SECRET set (16+ characters)?"));
    }
  });
}
