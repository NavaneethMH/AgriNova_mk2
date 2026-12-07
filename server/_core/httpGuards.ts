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
  return next();
}

export function securityHeaders(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
}
