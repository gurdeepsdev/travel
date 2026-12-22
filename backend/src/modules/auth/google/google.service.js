import { randomUUID } from "node:crypto";
import Database from "../../../database/database-manager.js";
import AppError from "../../../core/errors/app-error.js";
import Jwt from "../../../core/security/jwt.js";
import { hashRefreshToken } from "../../../core/security/refresh-token-hash.js";
import Sessions from "../repositories/sessions.repository.js";
import { assertAccountAllowed } from "../services/account-access.service.js";
import verifyGoogle from "./google.provider.js";

export function createGoogleSignIn({
  database = Database,
  verify = verifyGoogle,
  jwt = Jwt,
  sessions = Sessions,
  hash = hashRefreshToken,
  assertAllowed = assertAccountAllowed,
} = {}) {
  return async function signIn({
    idToken,
    deviceName = null,
    deviceType = null,
    ipAddress = null,
    userAgent = null,
  }) {
    const { subject, email } = await verify(idToken);
    return database.transaction(async (client) => {
      // Serialize first sign-ins for the same immutable Google identity.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [`google:${subject}`],
      );
      const {
        rows: [existing],
      } = await client.query(
        `SELECT u.* FROM auth.identities i
        JOIN auth.users u ON u.id=i.user_id WHERE i.provider='google' AND i.provider_identifier=$1 FOR SHARE OF u`,
        [subject],
      );
      let user = existing;
      if (!user) {
        const { rows } = await client.query(
          `SELECT 1 FROM auth.identities WHERE provider='email' AND lower(provider_identifier)=$1
          UNION ALL SELECT 1 FROM users.profiles WHERE lower(email)=$1 LIMIT 1`,
          [email],
        );
        if (rows.length) {
          throw new AppError({
            statusCode: 409,
            code: "AUTH.GOOGLE_LINK_REQUIRED",
            message:
              "Sign in using your existing method. Explicit account linking is required.",
          });
        }
        ({
          rows: [user],
        } = await client.query(
          "INSERT INTO auth.users(status) VALUES('ACTIVE') RETURNING *",
        ));
        await client.query(
          `INSERT INTO auth.identities(user_id,provider,provider_identifier,is_verified,is_primary)
          VALUES($1,'google',$2,true,true)`,
          [user.id, subject],
        );
        await client.query(
          "INSERT INTO users.profiles(user_id,username) VALUES($1,$2)",
          [user.id, `user_${randomUUID().replaceAll("-", "")}`],
        );
      }
      if (user.status !== "ACTIVE") {
        throw new AppError({
          statusCode: 403,
          code: "AUTH.ACCOUNT_RESTRICTED",
          message: "Account access is restricted.",
        });
      }
      await assertAllowed(user.id, client);
      const id = randomUUID(),
        claims = { sub: user.id, sid: id, ver: 1 };
      const accessToken = jwt.generateAccessToken(claims),
        refreshToken = jwt.generateRefreshToken(claims);
      const session = await sessions.create({
        id,
        userId: user.id,
        refreshTokenHash: hash(refreshToken),
        deviceName,
        deviceType,
        ipAddress,
        userAgent,
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        client,
      });
      await client.query(
        `INSERT INTO auth.login_history(user_id,identifier,provider,ip_address,user_agent,status)
        VALUES($1,$2,'google',$3,$4,'SUCCESS')`,
        [user.id, subject, ipAddress, userAgent],
      );
      await client.query(
        `INSERT INTO auth.security_events(user_id,event_type,ip_address,user_agent,metadata)
        VALUES($1,'LOGIN_SUCCESS',$2,$3,$4::jsonb)`,
        [user.id, ipAddress, userAgent, JSON.stringify({ provider: "google" })],
      );
      const { refresh_token_hash: _ignored, ...publicSession } = session;
      return { user, session: publicSession, accessToken, refreshToken };
    });
  };
}
export default createGoogleSignIn();
