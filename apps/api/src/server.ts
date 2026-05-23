import express from "express";
import { logger } from "@repo/logger";
import cors from "cors";
import * as trpcExpress from "@trpc/server/adapters/express";
import { generateOpenApiDocument, createOpenApiExpressMiddleware } from "trpc-to-openapi";
import { apiReference } from "@scalar/express-api-reference";
import { serverRouter, createContext } from "@repo/trpc/server";
import { env } from "./env";
import {
  submitRateLimit,
  authRateLimit,
  publicApiRateLimit,
} from "./middlewares/rate-limit.middleware";

export const app = express();

// ---------------------------------------------------------------------------
// CORS
// ---------------------------------------------------------------------------
app.use(
  cors({
    origin:
      env.NODE_ENV === "prod"
        ? [env.APP_URL]
        : "*",
    credentials: true,
  })
);

app.use(express.json({ limit: "2mb" }));

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------
app.get("/", (_req, res) => res.json({ message: "FormCraft API is running 🚀" }));
app.get("/health", (_req, res) => res.json({ healthy: true, timestamp: new Date().toISOString() }));

// ---------------------------------------------------------------------------
// OpenAPI / Scalar docs
// ---------------------------------------------------------------------------
const openApiDocument = generateOpenApiDocument(serverRouter, {
  title: "FormCraft API",
  version: "1.0.0",
  description: "Production-grade Form Builder SaaS API",
  baseUrl: env.BASE_URL.concat("/api"),
  tags: ["Auth", "Forms", "Responses", "Analytics", "Public", "Templates", "Themes"],
});

app.get("/openapi.json", (_req, res) => res.json(openApiDocument));

app.use(
  "/docs",
  apiReference({
    url: "/openapi.json",
    theme: "purple",
  })
);

logger.info(`Scalar docs: ${env.BASE_URL}/docs`);

// ---------------------------------------------------------------------------
// Rate limiting — applied before tRPC handlers
// ---------------------------------------------------------------------------
app.use("/api/responses.submit", submitRateLimit);
app.use("/trpc/responses.submit", submitRateLimit);

app.use("/api/auth.signIn", authRateLimit);
app.use("/api/auth.signUp", authRateLimit);
app.use("/trpc/auth.signIn", authRateLimit);
app.use("/trpc/auth.signUp", authRateLimit);

app.use("/api/public", publicApiRateLimit);

// ---------------------------------------------------------------------------
// tRPC — OpenAPI REST adapter
// ---------------------------------------------------------------------------
app.use(
  "/api",
  createOpenApiExpressMiddleware({
    router: serverRouter,
    createContext,
    onError({ error, path }) {
      logger.error(`[tRPC-OpenAPI] ${path}`, { error: error.message });
    },
  })
);

// ---------------------------------------------------------------------------
// tRPC — native RPC adapter (for tRPC clients)
// ---------------------------------------------------------------------------
app.use(
  "/trpc",
  trpcExpress.createExpressMiddleware({
    router: serverRouter,
    createContext,
    onError({ error, path }) {
      logger.error(`[tRPC] ${path}`, { error: error.message });
    },
  })
);

export default app;
