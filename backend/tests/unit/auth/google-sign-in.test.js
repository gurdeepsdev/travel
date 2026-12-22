import { jest } from "@jest/globals";
import express from "express";
import request from "supertest";
import { createGoogleVerifier } from "../../../src/modules/auth/google/google.provider.js";
import { createGoogleSignIn } from "../../../src/modules/auth/google/google.service.js";
import { createGoogleRouter } from "../../../src/modules/auth/google/google.routes.js";
import errors from "../../../src/middleware/error.middleware.js";

const claims = () => ({
  iss: "https://accounts.google.com",
  aud: "web-client",
  sub: "subject",
  email: "User@Gmail.com",
  email_verified: true,
  exp: Date.now() / 1000 + 600,
});
test("missing configuration fails closed without calling Google", async () => {
  const client = { verifyIdToken: jest.fn() };
  await expect(
    createGoogleVerifier({ client, env: {} })("secret"),
  ).rejects.toMatchObject({ statusCode: 503 });
  expect(client.verifyIdToken).not.toHaveBeenCalled();
});
test("uses configured audiences and returns only verified identity", async () => {
  const client = {
    verifyIdToken: jest.fn().mockResolvedValue({ getPayload: claims }),
  };
  expect(
    await createGoogleVerifier({
      client,
      env: { GOOGLE_SIGN_IN_CLIENT_IDS: " web-client,ios-client " },
    })("secret"),
  ).toEqual({ subject: "subject", email: "user@gmail.com" });
  expect(client.verifyIdToken).toHaveBeenCalledWith({
    idToken: "secret",
    audience: ["web-client", "ios-client"],
  });
});
test.each([
  { iss: "evil" },
  { aud: "evil" },
  { sub: "" },
  { sub: 1 },
  { exp: 0 },
  { exp: undefined },
  { email_verified: false },
  { email_verified: "true" },
  { email: "invalid" },
])("rejects invalid verified claims %j", async (change) => {
  const client = {
    verifyIdToken: async () => ({
      getPayload: () => ({ ...claims(), ...change }),
    }),
  };
  await expect(
    createGoogleVerifier({
      client,
      env: { GOOGLE_SIGN_IN_CLIENT_IDS: "web-client" },
    })("secret"),
  ).rejects.toMatchObject({ statusCode: 401 });
});
test("Google verification failures are sanitized", async () => {
  const client = {
    verifyIdToken: async () => {
      throw Error("secret-token");
    },
  };
  await expect(
    createGoogleVerifier({
      client,
      env: { GOOGLE_SIGN_IN_CLIENT_IDS: "web-client" },
    })("secret"),
  ).rejects.toMatchObject({
    statusCode: 401,
    message: "Google sign-in could not be verified.",
  });
});
test("provider outage returns sanitized 503", async () => {
  const client = {
    verifyIdToken: async () => {
      throw { code: "ETIMEDOUT" };
    },
  };
  await expect(
    createGoogleVerifier({
      client,
      env: { GOOGLE_SIGN_IN_CLIENT_IDS: "web-client" },
    })("secret"),
  ).rejects.toMatchObject({ statusCode: 503 });
});

function fixture({
  existing = { id: "user", status: "ACTIVE" },
  conflict = false,
} = {}) {
  const query = jest.fn(async (sql) => {
    if (sql.includes("FOR SHARE OF u"))
      return { rows: existing ? [existing] : [] };
    if (sql.includes("UNION ALL"))
      return { rows: conflict ? [{ exists: 1 }] : [] };
    if (sql.includes("INSERT INTO auth.users"))
      return { rows: [{ id: "new", status: "ACTIVE" }] };
    return { rows: [] };
  });
  const database = { transaction: jest.fn((fn) => fn({ query })) },
    verify = jest
      .fn()
      .mockResolvedValue({ subject: "subject", email: "u@gmail.com" });
  const sessions = {
    create: jest
      .fn()
      .mockResolvedValue({ id: "session", refresh_token_hash: "private-hash" }),
  };
  const assertAllowed = jest.fn(),
    jwt = {
      generateAccessToken: jest.fn().mockReturnValue("access"),
      generateRefreshToken: jest.fn().mockReturnValue("refresh"),
    };
  return {
    query,
    database,
    verify,
    sessions,
    assertAllowed,
    jwt,
    login: createGoogleSignIn({
      database,
      verify,
      sessions,
      assertAllowed,
      jwt,
      hash: () => "hash",
    }),
  };
}
test("existing identity issues normal tokens and audit; no profile or identity overwrite", async () => {
  const f = fixture(),
    result = await f.login({ idToken: "google-token", deviceName: "Pixel" });
  expect(result).toMatchObject({
    accessToken: "access",
    refreshToken: "refresh",
    session: { id: "session" },
  });
  expect(JSON.stringify(result)).not.toMatch(/private-hash|google-token/);
  expect(f.assertAllowed).toHaveBeenCalledWith("user", expect.any(Object));
  expect(f.sessions.create).toHaveBeenCalledWith(
    expect.objectContaining({
      userId: "user",
      deviceName: "Pixel",
      refreshTokenHash: "hash",
    }),
  );
  expect(
    f.query.mock.calls.some(([sql]) =>
      sql.includes("INSERT INTO auth.security_events"),
    ),
  ).toBe(true);
  expect(
    f.query.mock.calls.some(([sql]) =>
      sql.includes("INSERT INTO users.profiles"),
    ),
  ).toBe(false);
});
test("new subject creates user, google identity and profile", async () => {
  const f = fixture({ existing: null });
  await f.login({ idToken: "google-token" });
  expect(f.query).toHaveBeenCalledWith(
    expect.stringContaining("VALUES($1,'google',$2,true,true)"),
    ["new", "subject"],
  );
  expect(f.query).toHaveBeenCalledWith(
    expect.stringContaining("INSERT INTO users.profiles"),
    ["new", expect.stringMatching(/^user_[a-f0-9]{32}$/)],
  );
});
test("email collision never silently links or issues session", async () => {
  const f = fixture({ existing: null, conflict: true });
  await expect(f.login({ idToken: "token" })).rejects.toMatchObject({
    statusCode: 409,
  });
  expect(f.sessions.create).not.toHaveBeenCalled();
});
test("invalid token performs no database work", async () => {
  const f = fixture();
  f.verify.mockRejectedValue(Error("invalid"));
  await expect(f.login({ idToken: "token" })).rejects.toThrow();
  expect(f.database.transaction).not.toHaveBeenCalled();
});
test("inactive and moderated accounts never issue tokens", async () => {
  const f = fixture({ existing: { id: "user", status: "SUSPENDED" } });
  await expect(f.login({ idToken: "token" })).rejects.toMatchObject({
    statusCode: 403,
  });
  expect(f.sessions.create).not.toHaveBeenCalled();
  const g = fixture();
  g.assertAllowed.mockRejectedValue(Error("restricted"));
  await expect(g.login({ idToken: "token" })).rejects.toThrow("restricted");
  expect(g.jwt.generateAccessToken).not.toHaveBeenCalled();
});
function appFor(login) {
  const app = express();
  app.use(express.json());
  app.use(
    "/api/v1/auth",
    createGoogleRouter({ login, limiter: (req, res, next) => next() }),
  );
  app.use(errors);
  return app;
}
test("HTTP endpoint forwards token and sanitized device metadata with no-store response", async () => {
  const login = jest.fn().mockResolvedValue({ accessToken: "app-token" });
  const res = await request(appFor(login))
    .post("/api/v1/auth/google")
    .set("x-device-name", " Pixel ")
    .set("x-device-type", "android")
    .send({ idToken: "id-token" });
  expect(res.status).toBe(200);
  expect(res.headers["cache-control"]).toBe("no-store");
  expect(login).toHaveBeenCalledWith(
    expect.objectContaining({
      idToken: "id-token",
      deviceName: "Pixel",
      deviceType: "android",
    }),
  );
});
test.each([
  {},
  { idToken: "" },
  { idToken: 1 },
  { idToken: "a".repeat(16385) },
  { idToken: "secret", email: "evil@x.com" },
])("HTTP invalid input is rejected without token disclosure", async (body) => {
  const login = jest.fn(),
    res = await request(appFor(login)).post("/api/v1/auth/google").send(body);
  expect(res.status).toBe(400);
  expect(login).not.toHaveBeenCalled();
  expect(JSON.stringify(res.body)).not.toContain("secret");
});
test("rejects oversized device labels and query input", async () => {
  const login = jest.fn();
  expect(
    (
      await request(appFor(login))
        .post("/api/v1/auth/google")
        .set("x-device-name", "x".repeat(51))
        .send({ idToken: "token" })
    ).status,
  ).toBe(400);
  expect(
    (
      await request(appFor(login))
        .post("/api/v1/auth/google?userId=other")
        .send({ idToken: "token" })
    ).status,
  ).toBe(400);
  expect(login).not.toHaveBeenCalled();
});
test("HTTP rate limit prevents additional login attempts", async () => {
  const login = jest.fn().mockResolvedValue({ accessToken: "access" }),
    app = express();
  app.use(express.json());
  app.use("/api/v1/auth", createGoogleRouter({ login }));
  app.use(errors);
  for (let i = 0; i < 10; i++)
    expect(
      (
        await request(app)
          .post("/api/v1/auth/google")
          .send({ idToken: "token" })
      ).status,
    ).toBe(200);
  const response = await request(app)
    .post("/api/v1/auth/google")
    .send({ idToken: "token" });
  expect(response.status).toBe(429);
  expect(login).toHaveBeenCalledTimes(10);
  expect(response.body.code).toBe("AUTH.GOOGLE_RATE_LIMITED");
});
test("default unconfigured endpoint fails closed with no tokens", async () => {
  const previous = process.env.GOOGLE_SIGN_IN_CLIENT_IDS;
  delete process.env.GOOGLE_SIGN_IN_CLIENT_IDS;
  try {
    const response = await request(appFor(undefined))
      .post("/api/v1/auth/google")
      .send({ idToken: "private-google-token" });
    expect(response.status).toBe(503);
    expect(response.body.code).toBe("AUTH.GOOGLE_UNAVAILABLE");
    expect(JSON.stringify(response.body)).not.toContain("private-google-token");
    expect(response.headers["cache-control"]).toBe("no-store");
  } finally {
    if (previous === undefined) delete process.env.GOOGLE_SIGN_IN_CLIENT_IDS;
    else process.env.GOOGLE_SIGN_IN_CLIENT_IDS = previous;
  }
});
