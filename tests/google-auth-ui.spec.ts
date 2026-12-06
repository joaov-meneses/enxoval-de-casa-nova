import { expect, test, type Page } from "@playwright/test";

const VIEWPORTS = [
  { width: 320, height: 568 },
  { width: 375, height: 667 },
  { width: 425, height: 800 },
  { width: 1366, height: 768 },
] as const;

const INVITE_TOKEN = "a".repeat(43);

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem(
      "casamia:consent",
      JSON.stringify({
        analytics: false,
        marketing: false,
        version: "2026-10",
        decidedAt: new Date().toISOString(),
      }),
    );
  });
}

async function setupWorkspaceMocks(
  page: Page,
  options: {
    profile: {
      id: string;
      name: string;
      email: string;
      avatarUrl: string | null;
      createdAt: string;
      hasPassword: boolean;
      google: { available: boolean; connected: boolean; email: string | null };
    };
    onStartGoogle?: (body: unknown) => void;
    onDisconnectGoogle?: () => void;
  },
) {
  let currentProfile = { ...options.profile };

  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();

    if (path === "/api/bootstrap" && method === "GET") {
      await route.fulfill({
        status: 200,
        json: {
          user: {
            id: currentProfile.id,
            name: currentProfile.name,
            email: currentProfile.email,
            emailVerified: true,
            onboardingCompleted: true,
            plan: "monthly",
          },
          enxovais: [
            {
              id: "enx-1",
              name: "Nosso Enxoval",
              ownerId: currentProfile.id,
              ownerName: currentProfile.name,
              role: "owner",
              discountCents: 0,
              moveDate: null,
              state: "SP",
              city: null,
              spendingTier: "equilibrado",
            },
          ],
          activeEnxoval: {
            id: "enx-1",
            name: "Nosso Enxoval",
            ownerId: currentProfile.id,
            ownerName: currentProfile.name,
            role: "owner",
            discountCents: 0,
            moveDate: null,
            state: "SP",
            city: null,
            spendingTier: "equilibrado",
          },
          members: [
            {
              id: currentProfile.id,
              name: currentProfile.name,
              email: currentProfile.email,
              role: "owner",
            },
          ],
          categories: [{ id: "cat-1", name: "Cozinha", sortOrder: 1 }],
          items: [],
        },
      });
      return;
    }

    if (path === "/api/auth/providers" && method === "GET") {
      await route.fulfill({ status: 200, json: { google: true } });
      return;
    }

    if (path === "/api/billing/status" && method === "GET") {
      await route.fulfill({
        status: 200,
        json: {
          available: false,
          accessAllowed: true,
          isOwner: true,
          plan: "monthly",
          status: "active",
          renewsAt: null,
          cancelAtPeriodEnd: false,
          passExpiresAt: null,
          trialEndsAt: null,
          trialUsed: false,
          trialNotice: null,
          subscriptionId: null,
          canManage: false,
        },
      });
      return;
    }

    if (path === "/api/profile" && method === "GET") {
      await route.fulfill({ status: 200, json: currentProfile });
      return;
    }

    if (path === "/api/profile/marketing" && method === "GET") {
      await route.fulfill({ status: 200, json: { subscribed: false } });
      return;
    }

    if (path === "/api/profile/warranty-reminders" && method === "GET") {
      await route.fulfill({ status: 200, json: { enabled: true } });
      return;
    }

    if (path === "/api/billing/fiscal" && method === "GET") {
      await route.fulfill({
        status: 200,
        json: {
          enabled: false,
          requireAddress: false,
          profile: { name: currentProfile.name, document: "" },
          invoices: [],
        },
      });
      return;
    }

    if (path === "/api/profile/identities/google" && method === "DELETE") {
      options.onDisconnectGoogle?.();
      currentProfile = {
        ...currentProfile,
        google: { available: true, connected: false, email: null },
      };
      await route.fulfill({ status: 200, json: currentProfile });
      return;
    }

    if (path === "/api/auth/google/start" && method === "POST") {
      options.onStartGoogle?.(req.postDataJSON());
      await route.fulfill({ status: 200, json: { url: "/app/enx-1#google-link-started" } });
      return;
    }

    await route.fulfill({ status: 200, json: {} });
  });
}

async function openProfileDialog(page: Page, width: number) {
  if (width < 1024) {
    await page.getByRole("button", { name: "Abrir meu perfil" }).click();
  } else {
    await page.getByRole("button", { name: "Menu da conta" }).click();
    await page.getByRole("menuitem", { name: /Meu perfil/i }).click();
  }
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("Convite com Google (/convite)", () => {
  for (const size of VIEWPORTS) {
    test(`exibe botão Google acima do formulário para novo convidado em ${size.width}x${size.height}`, async ({ page }) => {
      await page.setViewportSize(size);
      await seedConsent(page);
      const startBodies: unknown[] = [];

      await page.route("**/api/bootstrap**", (route) =>
        route.fulfill({ status: 401, json: { error: "Faça login." } }),
      );
      await page.route("**/api/auth/providers", (route) =>
        route.fulfill({ status: 200, json: { google: true } }),
      );
      await page.route("**/api/invitations/check", (route) =>
        route.fulfill({
          status: 200,
          json: {
            valid: true,
            email: "convidada@example.invalid",
            enxovalName: "Casa Nova",
            inviterName: "Ana",
            accountExists: false,
          },
        }),
      );
      await page.route("**/api/auth/google/start", async (route) => {
        startBodies.push(route.request().postDataJSON());
        await route.fulfill({ status: 200, json: { url: "/convite#invite-oauth-started" } });
      });

      await page.goto(`/convite#token=${INVITE_TOKEN}`);
      await page.evaluate(() => document.fonts.ready);

      const googleBtn = page.getByRole("button", { name: "Continuar com Google" });
      await expect(googleBtn).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true);

      const geometry = await page.evaluate(() => {
        const btn = document.querySelector(".auth-google-button")!;
        const fm = document.querySelector("form")!;
        return {
          height: btn.getBoundingClientRect().height,
          btnBottom: btn.getBoundingClientRect().bottom,
          formTop: fm.getBoundingClientRect().top,
        };
      });
      expect(geometry.height).toBeGreaterThanOrEqual(44);
      expect(geometry.btnBottom).toBeLessThanOrEqual(geometry.formTop);

      await googleBtn.click();
      await expect(page).toHaveURL(/\/convite#invite-oauth-started$/);
      expect(startBodies).toHaveLength(1);
      expect(startBodies[0]).toMatchObject({
        mode: "invite",
        invitationToken: INVITE_TOKEN,
      });
      const storedToken = await page.evaluate(() =>
        sessionStorage.getItem("casamia:pending_invite_token"),
      );
      expect(storedToken).toBe(INVITE_TOKEN);
    });
  }

  test("conta existente sem sessão exibe 'Entrar com Google e aceitar'", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await seedConsent(page);
    await page.route("**/api/bootstrap**", (route) =>
      route.fulfill({ status: 401, json: { error: "Faça login." } }),
    );
    await page.route("**/api/auth/providers", (route) =>
      route.fulfill({ status: 200, json: { google: true } }),
    );
    await page.route("**/api/invitations/check", (route) =>
      route.fulfill({
        status: 200,
        json: {
          valid: true,
          email: "ana@example.invalid",
          enxovalName: "Casa Nova",
          inviterName: "Clara",
          accountExists: true,
        },
      }),
    );

    await page.goto(`/convite#token=${INVITE_TOKEN}`);
    const googleBtn = page.getByRole("button", { name: "Entrar com Google e aceitar" });
    await expect(googleBtn).toBeVisible();
    const order = await page.evaluate(() => {
      const btn = document.querySelector(".auth-google-button")!;
      const fm = document.querySelector("form")!;
      return btn.getBoundingClientRect().bottom <= fm.getBoundingClientRect().top;
    });
    expect(order).toBe(true);
  });

  test("recupera convite pelo sessionStorage após ?auth_error=invite_email_mismatch e limpa a URL", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await seedConsent(page);
    await page.addInitScript((token) => {
      sessionStorage.setItem("casamia:pending_invite_token", token);
    }, INVITE_TOKEN);

    let checkedToken = "";
    await page.route("**/api/bootstrap**", (route) =>
      route.fulfill({ status: 401, json: { error: "Faça login." } }),
    );
    await page.route("**/api/auth/providers", (route) =>
      route.fulfill({ status: 200, json: { google: true } }),
    );
    await page.route("**/api/invitations/check", async (route) => {
      checkedToken = (route.request().postDataJSON() as { token?: string }).token ?? "";
      await route.fulfill({
        status: 200,
        json: {
          valid: true,
          email: "convidada@example.invalid",
          enxovalName: "Casa Nova",
          inviterName: "Ana",
          accountExists: false,
        },
      });
    });

    await page.goto("/convite?auth_error=invite_email_mismatch");
    await expect(page.getByRole("alert")).toContainText(
      "Use a conta Google do e-mail convidado para aceitar este convite.",
    );
    await expect(page).toHaveURL(/\/convite$/);
    expect(checkedToken).toBe(INVITE_TOKEN);
    await expect(page.getByRole("button", { name: "Continuar com Google" })).toBeVisible();
  });
});

test.describe("Perfil e retorno do vínculo Google no /app", () => {
  test("exibe toast para ?auth_notice=google_linked e limpa o parâmetro da URL", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await seedConsent(page);
    await setupWorkspaceMocks(page, {
      profile: {
        id: "user-1",
        name: "Ana Casa",
        email: "ana@example.invalid",
        avatarUrl: null,
        createdAt: "2026-12-01T12:00:00.000Z",
        hasPassword: true,
        google: { available: true, connected: true, email: "ana@gmail.com" },
      },
    });

    await page.goto("/app?auth_notice=google_linked");
    await expect(page.locator('.undo-toast-region[role="status"]')).toContainText(
      "Conta Google conectada com sucesso.",
    );
    await expect(page).toHaveURL(/\/app\/enx-1$/);
  });

  for (const size of VIEWPORTS) {
    test(`ProfileDialog sem senha mostra criação por e-mail e bloqueia desconexão em ${size.width}x${size.height}`, async ({ page }) => {
      await page.setViewportSize(size);
      await seedConsent(page);
      await setupWorkspaceMocks(page, {
        profile: {
          id: "user-1",
          name: "Ana Google",
          email: "ana@gmail.com",
          avatarUrl: null,
          createdAt: "2026-12-01T12:00:00.000Z",
          hasPassword: false,
          google: { available: true, connected: true, email: "ana@gmail.com" },
        },
      });

      await page.goto("/app");
      const dialog = await openProfileDialog(page, size.width);

      await expect(dialog.getByRole("button", { name: "Criar senha por e-mail" })).toBeVisible();
      await expect(dialog.getByText("Conectada como", { exact: false })).toContainText("ana@gmail.com");
      const disconnectBtn = dialog.getByRole("button", { name: "Desconectar Google" });
      await expect(disconnectBtn).toBeDisabled();
      await expect(
        dialog.getByText("Crie uma senha por e-mail acima antes de desconectar o Google", { exact: false }),
      ).toBeVisible();

      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true);
    });
  }

  test("ProfileDialog com senha permite desconectar e conectar outra conta Google", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await seedConsent(page);
    let disconnected = false;
    const startBodies: unknown[] = [];

    await setupWorkspaceMocks(page, {
      profile: {
        id: "user-1",
        name: "Ana Senha",
        email: "ana@example.invalid",
        avatarUrl: null,
        createdAt: "2026-12-01T12:00:00.000Z",
        hasPassword: true,
        google: { available: true, connected: true, email: "ana@gmail.com" },
      },
      onDisconnectGoogle: () => {
        disconnected = true;
      },
      onStartGoogle: (body) => {
        startBodies.push(body);
      },
    });

    await page.goto("/app");
    const dialog = await openProfileDialog(page, 375);

    const disconnectBtn = dialog.getByRole("button", { name: "Desconectar Google" });
    await expect(disconnectBtn).toBeEnabled();
    await disconnectBtn.click();
    expect(disconnected).toBe(true);

    await expect(dialog.getByRole("status")).toContainText("Conta Google desconectada.");
    const connectBtn = dialog.getByRole("button", { name: "Conectar conta Google" });
    await expect(connectBtn).toBeVisible();

    await connectBtn.click();
    await expect(page).toHaveURL(/\/app\/enx-1#google-link-started$/);
    expect(startBodies).toHaveLength(1);
    expect(startBodies[0]).toMatchObject({ mode: "link", returnTo: "/app/enx-1" });
  });
});
