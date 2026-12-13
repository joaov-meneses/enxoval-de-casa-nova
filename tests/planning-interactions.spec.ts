import { test, expect, type Page } from "@playwright/test";

async function planning(page: Page, priceSource?: 'customers' | 'serpapi') {
  await page.addInitScript(() => localStorage.setItem('casamia:consent', JSON.stringify({ analytics: false, marketing: false, version: '2026-10', decidedAt: new Date().toISOString() })));
  const home = {
    id: "home",
    name: "Nossa casa nova",
    ownerId: "owner",
    role: "owner",
    discountCents: 0,
    moveDate: null,
    state: "BA",
    city: null,
    spendingTier: "equilibrado",
  };
  const user = {
    id: "owner",
    name: "Ana",
    email: "ana@example.invalid",
    plan: "monthly",
    isGuest: false,
    onboardingCompleted: true,
  };
  const categories = [
    { id: "bedroom", name: "Quarto", sortOrder: 0 },
    { id: "bath", name: "Banheiro", sortOrder: 1 },
  ];
  let items = [
    {
      id: "bed",
      name: "Cama",
      categoryId: "bedroom",
      category: "Quarto",
      buyWeek: -1,
    },
    {
      id: "towel",
      name: "Toalhas de banho",
      categoryId: "bath",
      category: "Banheiro",
      buyWeek: -1,
    },
  ].map((item) => ({
    ...item,
    checked: false,
    status: "researching",
    link: "",
    description: "",
    priceCents: null,
    quantity: 1,
    discountCents: 0,
    sortOrder: 0,
    priceCategory: null,
    priority: null,
    timing: null,
    catalog: priceSource ? {
      priceCategory: 2 as const, priority: null, timing: null, leadTimeWeeks: 0,
      priceRange: { p10: 10000, p50: 12500, p90: 15000, meanCents: 12500, samples: 2, region: '', source: priceSource }
    } : undefined,
    updatedAt: "2026-10-19T12:00:00Z",
  }));
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/bootstrap")
      return route.fulfill({
        json: {
          user,
          enxovais: [home],
          activeEnxoval: home,
          categories,
          items,
          members: [],
        },
      });
    if (path === "/api/billing/status")
      return route.fulfill({
        json: {
          available: true,
          plan: "monthly",
          status: "active",
          accessAllowed: true,
          isOwner: true,
          trialUsed: true,
          trialNotice: null,
        },
      });
    if (path.startsWith("/api/items/")) {
      const id = path.split("/").at(-1);
      items = items.map((item) =>
        item.id === id ? { ...item, ...route.request().postDataJSON() } : item,
      );
      return route.fulfill({ json: items.find((item) => item.id === id) });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto("/app");
  await page
    .locator(
      page.viewportSize()!.width < 1024
        ? ".mobile-bottom-nav"
        : ".workspace-sidebar",
    )
    .getByRole("button", { name: /Planejamento/ })
    .click();
  await expect(page.locator(".pp")).toBeVisible();
  await page.getByRole("button", { name: /^Dinheiro/ }).click();
  await page.getByRole("button", { name: /^Etapas até a casa pronta/ }).click();
  await expect(page.locator(".pp-period").first()).toBeVisible();
}

for (const source of ['customers', 'serpapi'] as const) {
  test(`national price estimate identifies ${source} and a small sample`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await planning(page, source);
    await page.locator('.pp-period').first().click();
    const room = page.locator('.pp-room-group').first();
    const estimate = room.locator('.pp-price-estimate').first();
    await expect(estimate).toBeVisible();
    await expect(estimate).toContainText('Estimativa nacional');
    await expect(estimate).toHaveAttribute('title', new RegExp(source === 'serpapi' ? '2 lojas pesquisadas' : '2 clientes'));
    await expect(estimate).toHaveAttribute('title', /amostra inicial/);
    await expect(estimate.locator('.pp-price-range > span').first()).toHaveText(/^R\$\s*100$/);
    await expect(estimate.locator('.pp-price-range > span').last()).toHaveText(/^R\$\s*150$/);
    await estimate.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await estimate.screenshot({ path: `tmp/validation/national-price-${source}.png` });
  });
}

for (const width of [320, 375, 768, 1440]) {
  for (const reduced of [false, true]) {
    test(`planning periods and grouped weeks at ${width}px; reduced motion=${reduced}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({
        reducedMotion: reduced ? "reduce" : "no-preference",
      });
      await planning(page);
      await page
        .locator(".pp-period")
        .filter({ has: page.locator(".pp-period-name", { hasText: "Antes da mudança" }) })
        .click();
      await expect(page).toHaveURL(/\/plano\/dinheiro\/etapas\/antes$/);
      // Os ambientes se reordenam pela semana: depois da troca, o mesmo cômodo é achado pelo nome.
      const roomName = await page.locator(".pp-room-group").last().locator(".pp-room-name").innerText();
      const room = page.locator(".pp-room-group").filter({ has: page.locator(".pp-room-name", { hasText: roomName }) });
      await expect(room.getByRole("combobox")).toBeVisible();
      const week = room.getByRole("combobox");
      await week.click();
      const list = page.getByRole("listbox");
      await expect(list).toHaveClass(/casamia-select-grouped/);
      const labels = list.locator("[data-slot=select-label]");
      await expect(labels).toHaveCount(6);
      // O título do período tem fundo próprio, diferente do menu (a cor exata vem da paleta).
      const [labelBackground, listBackground] = await labels
        .first()
        .evaluate((label) => [
          getComputedStyle(label).backgroundColor,
          getComputedStyle(label.closest("[role=listbox]")!).backgroundColor,
        ]);
      expect(labelBackground).not.toBe("rgba(0, 0, 0, 0)");
      expect(labelBackground).not.toBe(listBackground);
      await expect(labels.first()).toHaveCSS("border-left-width", "3px");
      await expect(labels.first()).toHaveCSS("font-weight", "700");
      await expect(
        list.getByRole("option", { name: "1 semana antes", exact: true }),
      ).toBeFocused();
      await page.keyboard.press("ArrowUp");
      await expect(
        list.getByRole("option", { name: "2 semanas antes", exact: true }),
      ).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(list).toBeHidden();
      await expect(week).toContainText("2 semanas antes");
      await expect(week).toBeFocused();
      if (width === 375 && !reduced) {
        await week.click();
        await expect(list).toHaveCSS("opacity", "1");
        await page.screenshot({
          path: "tmp/validation/planning-week-groups-375.png",
        });
        await page.keyboard.press("Escape");
      }
      await page.getByRole("button", { name: "Voltar para Etapas de compra" }).click();
      const how = page.getByRole("button", { name: "Como a semana é sugerida?" });
      await how.click();
      const sheet = page.getByRole("dialog", { name: "Como a semana é sugerida?" });
      await expect(sheet).toBeVisible();
      await sheet.getByRole("button", { name: "Fechar janela" }).click();
      await expect(sheet).toBeHidden();
      await expect(how).toBeFocused();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    });
  }
}
