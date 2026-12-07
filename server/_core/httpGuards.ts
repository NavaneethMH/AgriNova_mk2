import type { NextFunction, Request, Response } from "express";

/**
 * CSRF guard for tRPC.
 *
 * The session cookie uses SameSite=None (needed for the Manus preview iframe),
 * so the browser sends it on cross-site requests too. tRPC also accepts
 * `multipart/form-data` and `application/octet-stream`, which a plain HTML
 * <form> on another website can submit without any CORS check. Requiring
 * `application/json` on every non-GET request forces a CORS preflight, which
 * other origins cannot pass.
 */
export function requireJsonForTrpcWrites(req: Request, res: Response, next: NextFunction) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  const contentType = req.headers["content-type"] ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    return res.status(415).json({ error: "Content-Type must be application/json" });
  }
  // Second layer: modern browsers stamp every request with Sec-Fetch-Site and
  // page scripts cannot change it. Our own app always calls its own origin
  // ("same-origin"), even inside the Manus preview iframe. "same-site" is
  // rejected on purpose: a different *.manus.space app counts as the same
  // site, so SameSite cookies would not stop it, but this check does.
  const fetchSite = req.headers["sec-fetch-site"];
  if (typeof fetchSite === "string" && fetchSite !== "same-origin" && fetchSite !== "none") {
    return res.status(403).json({ error: "Cross-site requests are not allowed" });
  }
  return next();
}

export function securityHeaders(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
}
