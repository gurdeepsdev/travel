import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import AppError from "../../../core/errors/app-error.js";
import Response from "../../../core/response/index.js";
import signIn from "./google.service.js";

const label = (max) =>
  z
    .string()
    .max(max)
    .refine((s) =>
      Array.from(s).every(
        (c) => c.charCodeAt(0) > 31 && c.charCodeAt(0) !== 127,
      ),
    )
    .transform((s) => s.trim())
    .pipe(z.string().min(1))
    .optional();
export const googleSignInSchema = z.object({
  body: z.object({ idToken: z.string().min(1).max(16384) }).strict(),
  params: z.object({}).strict(),
  query: z.object({}).strict(),
  headers: z.object({
    "x-device-name": label(50),
    "x-device-type": label(100),
  }),
});
export function createGoogleRouter({ login = signIn, limiter } = {}) {
  const router = Router();
  router.post(
    "/google",
    (req, res, next) => {
      res.set("Cache-Control", "no-store");
      next();
    },
    limiter ??
      rateLimit({
        windowMs: 60000,
        limit: 10,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        handler: (req, res) =>
          Response.error(res, {
            statusCode: 429,
            code: "AUTH.GOOGLE_RATE_LIMITED",
            message: "Too many Google sign-in attempts.",
          }),
      }),
    (req, res, next) => {
      // Include only device labels; never put tokens in validation error details.
      googleSignInSchema
        .parseAsync({
          body: req.body,
          params: req.params,
          query: req.query,
          headers: req.headers,
        })
        .then((value) => {
          req.googleInput = value;
          next();
        })
        .catch(() => {
          next(
            new AppError({
              statusCode: 400,
              code: "COMMON.VALIDATION_FAILED",
              message: "Invalid Google sign-in request.",
            }),
          );
        });
    },
    async (req, res, next) => {
      try {
        const result = await login({
          ...req.googleInput.body,
          deviceName: req.googleInput.headers["x-device-name"] ?? null,
          deviceType: req.googleInput.headers["x-device-type"] ?? null,
          ipAddress: req.ip,
          userAgent: req.get("user-agent")?.slice(0, 512) ?? null,
        });
        return Response.success(res, result, "Login successful.");
      } catch (error) {
        next(error);
      }
    },
  );
  return router;
}
export default createGoogleRouter();
