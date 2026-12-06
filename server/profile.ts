import express, { type Request, type Router } from "express";
import { getPool, withTransaction } from "./database.ts";
import { googleOAuthConfig } from "./googleAuth.ts";
import { asyncHandler, HttpError, rateLimit } from "./security.ts";
import { processImage } from "./services/imageProcessing.ts";
import { MAX_IMAGE_UPLOAD_BYTES } from "../src/imageUploadLimits.ts";
import type { AuthUser } from "../src/types.ts";
import { MARKETING_CONSENT_VERSION } from "./acquisition.ts";

async function profileOf(userId: string) {
  const result = await getPool().query<{
    id: string;
    name: string;
    email: string;
    avatar_version: string | null;
    created_at: Date;
    has_password: boolean;
    google_email: string | null;
  }>(
    `SELECT u.id, u.name, u.email, u.avatar_version, u.created_at,
       (u.password_hash IS NOT NULL) AS has_password,
       ui.email AS google_email
     FROM users u
     LEFT JOIN user_identities ui ON ui.user_id = u.id AND ui.provider = 'google'
     WHERE u.id = $1`,
    [userId],
  );
  const row = result.rows[0];
  if (!row) throw new HttpError(401, "Faça login para continuar.");
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    avatarUrl: row.avatar_version
      ? `/api/profile/avatar?v=${row.avatar_version}`
      : null,
    createdAt: row.created_at.toISOString(),
    hasPassword: Boolean(row.has_password),
    google: {
      available: Boolean(googleOAuthConfig()),
      connected: Boolean(row.google_email),
      email: row.google_email ?? null,
    },
  };
}

async function marketingOf(userId: string) {
  const row = (
    await getPool().query<{ marketing_consent_at: Date | null; marketing_unsubscribed_at: Date | null }>(
      "SELECT marketing_consent_at, marketing_unsubscribed_at FROM users WHERE id = $1",
      [userId],
    )
  ).rows[0];
  return { subscribed: Boolean(row?.marketing_consent_at) && !row?.marketing_unsubscribed_at };
}

export function registerProfileRoutes(
  router: Router,
  requireUser: (req: Request) => Promise<AuthUser>,
) {
  router.get(
    "/profile",
    asyncHandler(async (req, res) => {
      const user = await requireUser(req);
      res.json(await profileOf(user.id));
    }),
  );
  router.patch(
    "/profile",
    asyncHandler(async (req, res) => {
      const user = await requireUser(req);
      const name =
        typeof req.body?.name === "string"
          ? req.body.name.trim().replace(/\s+/g, " ")
          : "";
      if (name.length < 2 || name.length > 80)
        throw new HttpError(400, "Seu nome deve ter de 2 a 80 caracteres.");
      await getPool().query(
        "UPDATE users SET name = $2, updated_at = now() WHERE id = $1",
        [user.id, name],
      );
      res.json(await profileOf(user.id));
    }),
  );
  // Aviso antes de a garantia de um item vencer (Fase 11.4): ligado por padrão, desliga no perfil.
  router.get(
    "/profile/warranty-reminders",
    asyncHandler(async (req, res) => {
      const user = await requireUser(req);
      const row = (await getPool().query<{ warranty_reminders: boolean }>("SELECT warranty_reminders FROM users WHERE id = $1", [user.id])).rows[0];
      res.json({ enabled: row?.warranty_reminders ?? true });
    }),
  );
  router.put(
    "/profile/warranty-reminders",
    asyncHandler(async (req, res) => {
      const user = await requireUser(req);
      if (typeof req.body?.enabled !== "boolean") throw new HttpError(400, "Preferência inválida.");
      await getPool().query("UPDATE users SET warranty_reminders = $2, updated_at = now() WHERE id = $1", [user.id, req.body.enabled]);
      res.json({ enabled: req.body.enabled });
    }),
  );
  // E-mails de lembretes e dicas: quem já tinha conta antes da caixa do cadastro liga ou desliga por aqui.
  router.get(
    "/profile/marketing",
    asyncHandler(async (req, res) => {
      const user = await requireUser(req);
      res.json(await marketingOf(user.id));
    }),
  );
  router.patch(
    "/profile/marketing",
    asyncHandler(async (req, res) => {
      const user = await requireUser(req);
      if (typeof req.body?.subscribed !== "boolean")
        throw new HttpError(400, "Informe se você quer receber os e-mails.");
      if (req.body.subscribed) {
        await getPool().query(
          `UPDATE users SET marketing_consent_at = now(), marketing_consent_source = 'perfil',
             marketing_consent_version = $2, marketing_unsubscribed_at = NULL, marketing_paused_until = NULL
           WHERE id = $1`,
          [user.id, MARKETING_CONSENT_VERSION],
        );
      } else {
        await getPool().query(
          "UPDATE users SET marketing_unsubscribed_at = COALESCE(marketing_unsubscribed_at, now()) WHERE id = $1",
          [user.id],
        );
      }
      res.json(await marketingOf(user.id));
    }),
  );
  router.post(
    "/profile/avatar",
    rateLimit(20, 600000),
    express.raw({ type: "image/*", limit: MAX_IMAGE_UPLOAD_BYTES }),
    asyncHandler(async (req, res) => {
      const user = await requireUser(req);
      if (!Buffer.isBuffer(req.body))
        throw new HttpError(
          415,
          "Envie uma imagem JPG, PNG, WebP, GIF ou AVIF.",
        );
      const image = await processImage(req.body);
      await getPool().query(
        "UPDATE users SET avatar_data = $2, avatar_version = $3, updated_at = now() WHERE id = $1",
        [user.id, image.data, image.sha256],
      );
      res.json(await profileOf(user.id));
    }),
  );
  router.delete(
    "/profile/avatar",
    asyncHandler(async (req, res) => {
      const user = await requireUser(req);
      await getPool().query(
        "UPDATE users SET avatar_data = NULL, avatar_version = NULL, updated_at = now() WHERE id = $1",
        [user.id],
      );
      res.json(await profileOf(user.id));
    }),
  );
  router.get(
    "/profile/avatar",
    asyncHandler(async (req, res) => {
      const user = await requireUser(req);
      const row = (
        await getPool().query<{ avatar_data: Buffer | null }>(
          "SELECT avatar_data FROM users WHERE id = $1",
          [user.id],
        )
      ).rows[0];
      if (!row?.avatar_data) throw new HttpError(404, "Foto não encontrada.");
      res.set({
        "Content-Type": "image/webp",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.send(row.avatar_data);
    }),
  );
  router.delete(
    "/profile/identities/google",
    asyncHandler(async (req, res) => {
      const user = await requireUser(req);
      await withTransaction(async (client) => {
        const account = await client.query<{ password_hash: string | null }>(
          "SELECT password_hash FROM users WHERE id = $1 FOR UPDATE",
          [user.id],
        );
        if (!account.rows[0]) throw new HttpError(401, "Faça login para continuar.");
        if (!account.rows[0].password_hash) {
          throw new HttpError(
            409,
            "Crie uma senha antes de desconectar o Google, para não perder o acesso à sua conta.",
            "PASSWORD_REQUIRED_TO_UNLINK",
          );
        }
        const removed = await client.query(
          "DELETE FROM user_identities WHERE user_id = $1 AND provider = 'google'",
          [user.id],
        );
        if (!removed.rowCount) {
          throw new HttpError(404, "Nenhuma conta Google conectada.");
        }
      });
      res.json(await profileOf(user.id));
    }),
  );
}
