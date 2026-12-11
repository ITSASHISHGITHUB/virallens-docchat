import { Router } from "express";
import bcrypt from "bcryptjs";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { pool } from "../db.js";
import { clearSession, requireAuth, setSession, uid } from "../auth.js";
import { removeUserFiles } from "../storage.js";

export const authRouter = Router();

const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });

const credentials = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address").max(254),
  password: z.string().min(8, "Password must be at least 8 characters").max(200),
});

authRouter.post("/signup", limiter, async (req, res) => {
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const { email, password } = parsed.data;
  const hash = await bcrypt.hash(password, 12);
  try {
    const { rows } = await pool.query(`INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email`, [
      email,
      hash,
    ]);
    setSession(res, rows[0].id);
    res.status(201).json({ user: rows[0] });
  } catch (err: any) {
    if (err.code === "23505") return res.status(409).json({ error: "An account with this email already exists." });
    throw err;
  }
});

authRouter.post("/login", limiter, async (req, res) => {
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid email or password." });
  const { rows } = await pool.query(`SELECT id, email, password_hash FROM users WHERE email = $1`, [parsed.data.email]);
  const user = rows[0];
  // Compare against a dummy hash when the user doesn't exist, to keep timing similar.
  const ok = await bcrypt.compare(parsed.data.password, user?.password_hash ?? "$2a$12$" + "x".repeat(53));
  if (!user || !ok) return res.status(401).json({ error: "Invalid email or password." });
  setSession(res, user.id);
  res.json({ user: { id: user.id, email: user.email } });
});

authRouter.post("/logout", (_req, res) => {
  clearSession(res);
  res.json({ ok: true });
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const { rows } = await pool.query(`SELECT id, email FROM users WHERE id = $1`, [uid(req)]);
  res.json({ user: rows[0] });
});

/** Deletes the account and, via ON DELETE CASCADE, every document, chunk, chat and file. */
authRouter.delete("/account", requireAuth, async (req, res) => {
  const userId = uid(req);
  await pool.query(`DELETE FROM users WHERE id = $1`, [userId]);
  await removeUserFiles(userId);
  clearSession(res);
  res.json({ ok: true });
});
