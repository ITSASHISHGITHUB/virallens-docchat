import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 30000,
    hookTimeout: 30000,
    fileParallelism: false,
    env: {
      NODE_ENV: "test",
      AI_PROVIDER: "mock",
      EMBEDDING_DIM: "256",
      JWT_SECRET: "test-secret-test-secret",
      UPLOAD_DIR: "./data/test-uploads",
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/docchat_test",
      MIN_SIMILARITY: "0.2",
    },
  },
});
