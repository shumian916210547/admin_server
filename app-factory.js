const express = require("express");
const helmet = require("helmet");
const { config } = require("./config/env");
const apiRouter = require("./routes/api");
const { notFound } = require("./lib/http-error");
const { handleHttpError } = require("./middleware/error-handler");
const { requestContext } = require("./middleware/request-context");
const { originGuard } = require("./middleware/origin");

function createPublicApp() {
  const app = express();
  app.disable("x-powered-by");
  if (config.trustProxy) app.set("trust proxy", 1);
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "same-origin" } }));
  app.use(requestContext);
  app.use(originGuard);
  app.use(express.json({ limit: "1mb", strict: true }));
  app.use(express.urlencoded({ extended: false, limit: "1mb" }));
  app.get("/healthz", (req, res) => res.json({ status: "ok", requestId: req.requestId }));
  app.use("/api", apiRouter);
  app.use((req, res, next) => next(notFound()));
  app.use(handleHttpError);
  return app;
}

module.exports = { createPublicApp };
