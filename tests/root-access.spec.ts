import { expect, test, type Page } from "@playwright/test";

const VIEWPORTS = [
  { width: 320, height: 568 },
  { width: 375, height: 667 },
  { width: 425, height: 800 },
  { width: 1366, height: 768 },
] as const;

async function seedConsent(page: Page, signedInHint = false) {
  await page.addInitScript((hint) => {
    localStorage.setItem(
      "casamia:consent",
      JSON.stringify({
        analytics: false,
        marketing: false,
        version: "2026-10",
        decidedAt: new Date().toISOString(),
      }),
    );
    if (hint) {
      localStorage.setItem("casamia.signedIn", "1");
    }
  }, signedInHint);
}

async function mockSession(
  page: Page,
  config: {
    getSignedIn: () => boolean;
    user?: Record<string, unknown>;
    enxovais?: Array<Record<string, unknown>>;
  },
) {
  const enxovais = config.enxovais ?? [
    {
      id: "enx-1",
      name: "Nosso Lar",
      ownerId: "u-1",
      ownerName: "Ana",
      role: "owner",
      discountCents: 0,
      moveDate: null,
      state: "SP",
      city: null,
      spendingTier: "equilibrado",
    },
  ];

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/bootstrap") {
      if (!config.getSignedIn()) {
        await route.fulfill({ status: 401, json: { error: "Faça login." } });
        return;
      }
      await route.fulfill({
        status: 200,
        json: {
          user: {
            id: "u-1",
            name: "Ana",
            email: "ana@example.invalid",
            emailVerified: true,
            onboardingCompleted: true,
            plan: "monthly",
            ...config.user,
          },
          enxovais,
          activeEnxoval: enxovais[0] ?? null,
          members: [{ id: "u-1", name: "Ana", email: "ana@example.invalid", role: "owner" }],
          categories: [{ id: "cat-1", name: "Cozinha", sortOrder: 1 }],
          items: [],
        },
      });
      return;
    }

    if (path === "/api/billing/status") {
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
          trialUsed: true,
          trialNotice: null,
          subscriptionId: null,
          canManage: false,
        },
      });
      return;
    }

    await route.fulfill({ status: 200, json: {} });
  });
}

test.describe("Bloqueio da página inicial (/) quando logado", () => {
  for (const size of VIEWPORTS) {
    test(`usuário logado com enxoval que tenta abrir / vai para /app em ${size.width}x${size.height}`, async ({ page }) => {
      await page.setViewportSize(size);
      await seedConsent(page, true);
      await mockSession(page, { getSignedIn: () => true });

      await page.goto("/");
      await expect(page).toHaveURL(/\/app\/enx-1$/);
      await expect(page.locator(".workspace-app")).toBeVisible();
      await expect(page.getByText("Começar minha lista")).toHaveCount(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
      ).toBe(true);
    });
  }

  test("usuário logado pendente de onboarding que abre / vai para /comecar", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await seedConsent(page, true);
    await mockSession(page, {
      getSignedIn: () => true,
      user: { plan: "free", onboardingCompleted: false, trialUsed: false, isGuest: false },
      enxovais: [],
    });

    await page.goto("/");
    await expect(page).toHaveURL(/\/comecar$/);
    await expect(page.locator(".ob")).toBeVisible();
    await expect(page.locator(".ob-back")).toHaveAttribute("aria-hidden", "true");
    await expect(page.locator('a[href="/"]')).toHaveCount(0);
  });

  test("usuário logado com troca obrigatória de senha que abre / vai para /change-password", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await seedConsent(page, true);
    await mockSession(page, {
      getSignedIn: () => true,
      user: { mustChangePassword: true },
    });

    await page.goto("/");
    await expect(page).toHaveURL(/\/change-password$/);
    await expect(page.getByRole("heading", { name: "Defina sua nova senha" })).toBeVisible();
  });

  for (const size of [{ width: 375, height: 667 }, { width: 1366, height: 768 }] as const) {
    test(`clicar na marca dentro do /app mantém o usuário no app em ${size.width}x${size.height}`, async ({ page }) => {
      await page.setViewportSize(size);
      await seedConsent(page, false);
      await mockSession(page, { getSignedIn: () => true });

      await page.goto("/app/enx-1/plano");
      await expect(page).toHaveURL(/\/app\/enx-1\/plano$/);
      const brandLink =
        size.width < 1024
          ? page.locator(".mobile-app-brand .brand-link")
          : page.locator(".workspace-sidebar .brand-link");
      await expect(brandLink).toHaveAttribute("href", "/app");
      await brandLink.click();
      await expect(page).toHaveURL(/\/app\/enx-1$/);
    });
  }

  test("após sessão expirar, acessar / limpa a pista local e exibe a página inicial pública", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await seedConsent(page, true);
    let signedIn = true;
    await mockSession(page, { getSignedIn: () => signedIn });

    await page.goto("/");
    await expect(page).toHaveURL(/\/app\/enx-1$/);
    expect(await page.evaluate(() => localStorage.getItem("casamia.signedIn"))).toBe("1");

    // Sessão expira
    signedIn = false;
    await page.goto("/");
    await expect(page).toHaveURL(/\/$/);
    const headerCta = page.locator("header").getByRole("link", { name: "Começar minha lista" });
    await expect(headerCta).toBeVisible();
    await expect(headerCta).toHaveAttribute("href", "/login");
    await expect(page.locator("header").getByRole("link", { name: "Entrar" })).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("casamia.signedIn"))).toBeNull();
  });
});
