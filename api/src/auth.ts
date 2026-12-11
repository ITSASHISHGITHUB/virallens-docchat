import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { config } from "./config.js";
import { pool } from "./db.js";

export const COOKIE = "docchat_session";
const MAX_AGE_S = 60 * 60 * 24 * 7;

declare global {
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

export function setSession(res: Response, userId: string) {
  const token = jwt.sign({ sub: userId }, config.JWT_SECRET, { expiresIn: MAX_AGE_S, algorithm: "HS256" });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.NODE_ENV === "production" && process.env.COOKIE_SECURE !== "false",
    maxAge: MAX_AGE_S * 1000,
    path: "/",
  });
}

export function clearSession(res: Response) {
  res.clearCookie(COOKIE, { path: "/" });
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = req.cookies?.[COOKIE];
  if (!token) return res.status(401).json({ error: "Not signed in" });
  let userId: string;
  try {
    userId = (jwt.verify(token, config.JWT_SECRET, { algorithms: ["HS256"] }) as { sub: string }).sub;
  } catch {
    clearSession(res);
    return res.status(401).json({ error: "Session expired. Please sign in again." });
  }
  // Stateless tokens outlive deleted accounts; make sure the user still exists.
  const { rowCount } = await pool.query("SELECT 1 FROM users WHERE id = $1", [userId]);
  if (!rowCount) {
    clearSession(res);
    return res.status(401).json({ error: "Account not found." });
  }
  req.userId = userId;
  next();
}

/** Typed accessor for handlers mounted behind requireAuth. */
export const uid = (req: Request) => req.userId as string;
