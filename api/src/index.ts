import { config } from "./config.js";
import { migrate } from "./db.js";
import { createApp } from "./app.js";
import { resumePending } from "./ingest/pipeline.js";

async function main() {
  // Postgres may still be starting when docker compose brings us up.
  for (let attempt = 1; ; attempt++) {
    try {
      await migrate();
      break;
    } catch (err: any) {
      if (attempt >= 30 || !/ECONNREFUSED|starting up|ENOTFOUND/.test(String(err?.message ?? err))) throw err;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  await resumePending();
  createApp().listen(config.PORT, () => {
    console.log(`[api] listening on :${config.PORT} (AI provider: ${config.AI_PROVIDER}, chat model: ${config.CHAT_MODEL})`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
