import express, { type NextFunction, type Request, type Response } from "express";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import multer from "multer";
import { config } from "./config.js";
import { authRouter } from "./routes/auth.js";
import { documentsRouter } from "./routes/documents.js";
import { chatRouter } from "./routes/chat.js";

export function createApp() {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  app.get("/health", (_req, res) => res.json({ ok: true }));
  app.use("/auth", authRouter);
  app.use("/documents", documentsRouter);
  app.use("/", chatRouter);

  app.use((_req, res) => res.status(404).json({ error: "Not found" }));

  // Never echo internals (or document content) back in errors.
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof multer.MulterError) {
      const msg =
        err.code === "LIMIT_FILE_SIZE" ? `File is too large (max ${config.MAX_UPLOAD_MB} MB).` : "Upload failed.";
      return res.status(413).json({ error: msg });
    }
    if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON" });
    console.error("[api] unhandled:", err?.message ?? err);
    res.status(500).json({ error: "Something went wrong. Please try again." });
  });
  return app;
}
