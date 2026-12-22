import { OAuth2Client } from "google-auth-library";
import AppError from "../../../core/errors/app-error.js";

const unavailable = () =>
  new AppError({
    statusCode: 503,
    code: "AUTH.GOOGLE_UNAVAILABLE",
    message: "Google sign-in is not configured or temporarily unavailable.",
  });
const invalid = () =>
  new AppError({
    statusCode: 401,
    code: "AUTH.INVALID_GOOGLE_TOKEN",
    message: "Google sign-in could not be verified.",
  });

export function createGoogleVerifier({
  client = new OAuth2Client(),
  env = process.env,
} = {}) {
  return async function verify(idToken) {
    const audience = (env.GOOGLE_SIGN_IN_CLIENT_IDS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!audience.length) {
      throw unavailable();
    }
    let payload;
    try {
      const ticket = await client.verifyIdToken({ idToken, audience });
      payload = ticket.getPayload();
    } catch (error) {
      if (
        error.code === "ETIMEDOUT" ||
        error.code === "ECONNRESET" ||
        error.response?.status >= 500
      ) {
        throw unavailable();
      }
      throw invalid();
    }
    if (
      !payload ||
      !["accounts.google.com", "https://accounts.google.com"].includes(
        payload.iss,
      ) ||
      !audience.includes(payload.aud) ||
      typeof payload.sub !== "string" ||
      !payload.sub.length ||
      payload.sub.length > 255 ||
      !Number.isFinite(payload.exp) ||
      payload.exp <= Date.now() / 1000 ||
      payload.email_verified !== true ||
      typeof payload.email !== "string" ||
      payload.email.length > 254 ||
      !/^\S+@\S+\.\S+$/.test(payload.email)
    ) {
      throw invalid();
    }
    return { subject: payload.sub, email: payload.email.toLowerCase() };
  };
}
export default createGoogleVerifier();
