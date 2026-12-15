import { test, expect, type Page } from "@playwright/test";

/*
 * NinoDock (fase 3): o Nino em todas as telas do app, com a mesma conversa. API simulada; nada sai para a internet.
 * Rodar: npx playwright test tests/nino-dock.spec.ts (com PLAYWRIGHT_BASE_URL para um servidor já no ar).
 */

const PHONES = [320, 375, 425];
const home = {
  id: "home", name: "Nossa casa nova", ownerId: "owner", role: "owner", discountCents: 0, moveDate: null,
  state: "BA", city: null, spendingTier: "equilibrado",
};
const items = ["Cama de casal", "Sofá"].map((name, index) => ({
  id: `item-${index}`, name, categoryId: index === 0 ? "bedroom" : "living", category: index === 0 ? "Quarto" : "Sala",
  checked: false, status: "researching", link: "", description: "", priceCents: null, quantity: 1, discountCents: 0,
  sortOrder: index, buyWeek: null, priceCategory: null, priority: null, timing: null, updatedAt: "2026-12-13T12:00:00Z",
}));

interface Mock {
  sent: Record<string, unknown>[];
  statusRequests: number;
}

async function mockApi(page: Page, options: { available?: boolean; signedIn?: boolean; fail?: boolean } = {}): Promise<Mock> {
  const { available = true, signedIn = true, fail = false } = options;
  const mock: Mock = { sent: [], statusRequests: 0 };
  await page.addInitScript(() => localStorage.setItem("casamia:consent",
    JSON.stringify({ analytics: false, marketing: false, version: "2026-10", decidedAt: new Date().toISOString() })));
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/bootstrap") {
      if (!signedIn) return route.fulfill({ status: 401, json: { error: "Faça login." } });
      return route.fulfill({ json: {
        user: { id: "owner", name: "Ana", email: "ana@example.invalid", plan: "free", isGuest: false, onboardingCompleted: true },
        enxovais: [home], activeEnxoval: home, members: [],
        categories: [{ id: "bedroom", name: "Quarto", sortOrder: 0 }, { id: "living", name: "Sala", sortOrder: 1 }], items,
      } });
    }
    if (path === "/api/nino/status") {
      mock.statusRequests += 1;
      return route.fulfill({ json: { available, dailyLimit: 10, remainingToday: 10 } });
    }
    if (path === "/api/nino/message") {
      mock.sent.push(route.request().postDataJSON());
      return fail
        ? route.fulfill({ status: 503, json: { error: "O Nino está descansando agora." } })
        : route.fulfill({ json: { id: "44444444-4444-4444-8444-444444444444", text: "Falta a cama.", remainingToday: 9, proposals: [] } });
    }
    return route.fulfill({ json: {} });
  });
  return mock;
}

async function openApp(page: Page, path = "/app/itens/bedroom") {
  await page.goto(path);
  await page.locator(".workspace-app").waitFor();
  await page.locator('[data-item-id="item-0"]').first().waitFor();
}

const dialogOf = (page: Page) => page.getByRole("dialog", { name: "Pedir ao Nino" });
const navButton = (page: Page) => page.locator(".mobile-bottom-nav").getByRole("button", { name: "Abrir o Nino", exact: true });
const corner = (page: Page) => page.locator(".nino-dock-corner");

/** No topo o canto cede o lugar quando cobriria um controle (useFabYield): rolar um pouco o traz de volta. */
async function revealCorner(page: Page) {
  await expect(async () => {
    await page.evaluate(() => window.scrollTo(0, 200));
    await expect(corner(page)).not.toHaveAttribute("data-yield", /.*/, { timeout: 500 });
  }).toPass();
}

async function ask(page: Page, mock: Mock, text: string) {
  const before = mock.sent.length;
  await dialogOf(page).getByLabel("Seu pedido ao Nino").fill(text);
  await dialogOf(page).getByRole("button", { name: "Enviar pedido ao Nino", exact: true }).click();
  await expect.poll(() => mock.sent.length).toBe(before + 1);
  await expect(dialogOf(page).getByLabel("Seu pedido ao Nino")).toBeEnabled();
  return mock.sent.at(-1)!;
}

async function expectFocusTrapped(page: Page) {
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let step = 0; step < 16; step += 1) {
      await page.keyboard.press(key);
      expect(await page.evaluate(() => Boolean(document.activeElement?.closest("[role=dialog]")))).toBe(true);
    }
  }
}

for (const width of PHONES) {
  test.describe(`celular ${width}px`, () => {
    test.use({ viewport: { width, height: 640 }, reducedMotion: "reduce" });

    test("barra com cinco itens, sem rótulo cortado nem botão flutuante do Nino", async ({ page }) => {
      await mockApi(page);
      await openApp(page);
      await expect(navButton(page)).toBeVisible();
      const report = await page.evaluate(() => {
        const buttons = [...document.querySelectorAll<HTMLElement>(".mobile-bottom-nav button")];
        return {
          sizes: buttons.map((button) => {
            const box = button.getBoundingClientRect();
            return { left: box.left, right: box.right, width: box.width, height: box.height };
          }),
          clipped: buttons.map((button) => button.querySelector("span")!)
            .filter((span) => span.scrollWidth > span.clientWidth).map((span) => span.textContent),
          scroll: document.documentElement.scrollWidth <= innerWidth,
        };
      });
      expect(report.sizes).toHaveLength(5);
      for (const box of report.sizes) {
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(width + 0.5);
      }
      expect(report.clipped).toEqual([]);
      expect(report.scroll).toBe(true);
      await expect(corner(page)).toBeHidden();
    });

    test("abre pela barra com o contexto, prende e devolve o foco e mantém a conversa entre telas", async ({ page }) => {
      const mock = await mockApi(page);
      await openApp(page);
      await navButton(page).click();
      const dialog = dialogOf(page);
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("tab", { name: "Conversa", exact: true })).toHaveAttribute("aria-selected", "true");
      await expect(dialog.getByLabel("Seu pedido ao Nino")).toBeFocused();
      await expect(dialog.getByText("Você está em Meu enxoval · Quarto", { exact: true })).toBeVisible();
      await expect(dialog).toBeInViewport({ ratio: 1 });
      await expectFocusTrapped(page);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(navButton(page)).toBeFocused();

      await navButton(page).click();
      const first = await ask(page, mock, "o que falta aqui?");
      expect(first.screen).toBe("lista");
      expect(first.categoryId).toBe("bedroom");
      expect(JSON.stringify(first)).not.toContain("Quarto");
      await dialog.getByRole("button", { name: "Fechar janela", exact: true }).click();

      await page.locator(".mobile-bottom-nav").getByRole("button", { name: "Planejamento", exact: true }).click();
      await expect(page).toHaveURL(/\/app.*\/plano/);
      await navButton(page).click();
      await expect(dialog.getByText("o que falta aqui?", { exact: true })).toBeVisible();
      await expect(dialog.getByRole("tab", { name: "Conversa", exact: true })).toHaveAttribute("aria-selected", "true");
      await expect(dialog.getByText("Você está em Planejamento", { exact: true })).toBeVisible();
      const second = await ask(page, mock, "e agora?");
      expect(second.screen).toBe("planejamento");
      expect(second.categoryId).toBeUndefined();
      expect(second.fresh).toBe(false);
      await expect(page.locator("[role=dialog]")).toHaveCount(1);
    });

    test("a gaveta sobe com o teclado virtual e o campo continua à vista", async ({ page }) => {
      await page.addInitScript(() => {
        const stub = Object.assign(new EventTarget(), {
          offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, scale: 1, keyboard: 0,
        }) as EventTarget & Record<string, number>;
        Object.defineProperty(stub, "width", { get: () => window.innerWidth });
        Object.defineProperty(stub, "height", { get: () => window.innerHeight - stub.keyboard });
        Object.defineProperty(window, "visualViewport", { configurable: true, get: () => stub });
      });
      const mock = await mockApi(page);
      await openApp(page);
      await navButton(page).click();
      const dialog = dialogOf(page);
      await ask(page, mock, "quanto falta?");
      await page.evaluate(() => {
        const viewport = window.visualViewport as unknown as EventTarget & { keyboard: number };
        viewport.keyboard = 280;
        viewport.dispatchEvent(new Event("resize"));
      });
      await dialog.getByLabel("Seu pedido ao Nino").focus();
      await dialog.getByLabel("Seu pedido ao Nino").fill("mais um");
      await expect.poll(async () => (await dialog.boundingBox())!.y + (await dialog.boundingBox())!.height).toBeLessThanOrEqual(360.5);
      expect((await dialog.boundingBox())!.y).toBeGreaterThanOrEqual(0);
      for (const target of [dialog.getByLabel("Seu pedido ao Nino"), dialog.getByRole("button", { name: "Enviar pedido ao Nino", exact: true })]) {
        const box = (await target.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(360.5);
      }
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--nino-keyboard-inset"))).toBe("");
    });

    test("o pedido rápido do Adicionar abre a mesma janela, do zero", async ({ page }) => {
      await mockApi(page);
      await openApp(page);
      await expect(async () => {
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await expect(page.locator(".mobile-fab-add")).not.toHaveAttribute("data-yield", /.*/, { timeout: 500 });
      }).toPass();
      await page.getByRole("button", { name: "Adicionar item ou ambiente", exact: true }).click();
      await page.getByRole("button", { name: /Pedir ao Nino/ }).click();
      await expect(dialogOf(page)).toBeVisible();
      await expect(dialogOf(page).getByRole("tab", { name: "Pedido rápido", exact: true })).toHaveAttribute("aria-selected", "true");
      await expect(page.locator("[role=dialog]")).toHaveCount(1);
    });
  });
}

test.describe("computador 1366px", () => {
  test.use({ viewport: { width: 1366, height: 900 } });

  test("botão de canto abre o painel à direita, prende e devolve o foco", async ({ page }) => {
    const mock = await mockApi(page);
    await openApp(page);
    await revealCorner(page);
    await expect(corner(page)).toBeVisible();
    await expect(corner(page)).toHaveAccessibleName("Abrir o Nino");
    const button = (await corner(page).boundingBox())!;
    expect(button.height).toBeGreaterThanOrEqual(44);
    expect(button.width).toBeGreaterThanOrEqual(44);
    expect(button.x + button.width).toBeLessThanOrEqual(1366);
    expect(button.y + button.height).toBeLessThanOrEqual(900);
    await corner(page).click();
    const dialog = dialogOf(page);
    await expect(dialog.getByLabel("Seu pedido ao Nino")).toBeFocused();
    await expect.poll(async () => {
      const box = (await dialog.boundingBox())!;
      return Math.round(box.x + box.width);
    }).toBe(1366);
    const panel = (await dialog.boundingBox())!;
    expect(panel.y).toBe(0);
    expect(panel.height).toBe(900);
    expect(panel.width).toBeLessThanOrEqual(440);
    await ask(page, mock, "quanto falta?");
    await expectFocusTrapped(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(corner(page)).toBeFocused();
  });

  test("no topo o canto cede para o controle que cobriria, e volta ao rolar", async ({ page }) => {
    await mockApi(page);
    await openApp(page);
    await expect.poll(() => page.evaluate(() => {
      const button = document.querySelector(".nino-dock-corner")!;
      const box = button.getBoundingClientRect();
      const covers = [...document.querySelectorAll("#workspace-main :is(.list-search > button, .list-section-heading button)")]
        .some((control) => {
          const other = control.getBoundingClientRect();
          return other.left < box.right && other.right > box.left && other.top < box.bottom && other.bottom > box.top;
        });
      return !covers || button.hasAttribute("data-yield");
    })).toBe(true);
    await revealCorner(page);
    await expect(corner(page)).toBeVisible();
  });

  test("o canto não encosta no aviso de desfazer, nem a 1024px", async ({ page }) => {
    await mockApi(page);
    for (const width of [1024, 1366]) {
      await page.setViewportSize({ width, height: 768 });
      await openApp(page);
      await expect(corner(page)).toHaveCount(1);
      const gap = await page.evaluate(() => {
        const toast = document.querySelector(".undo-toast-region")!.getBoundingClientRect();
        return document.querySelector(".nino-dock-corner")!.getBoundingClientRect().left - toast.right;
      });
      expect(gap).toBeGreaterThan(0);
    }
  });

  test("'Pedir ao Nino' no cabeçalho da lista abre o mesmo painel, e a falha aparece dentro dele", async ({ page }) => {
    const mock = await mockApi(page, { fail: true });
    await openApp(page);
    await page.locator(".list-section-heading").getByRole("button", { name: /Pedir ao Nino/ }).click();
    const dialog = dialogOf(page);
    await expect(dialog).toBeVisible();
    await expect(page.locator("[role=dialog]")).toHaveCount(1);
    await ask(page, mock, "comprei o sofá");
    await expect(dialog.getByRole("alert")).toContainText("descansando");
  });
});

test.describe("movimento reduzido", () => {
  test.use({ viewport: { width: 1366, height: 900 }, reducedMotion: "reduce" });

  test("painel, fundo e canto sem animação", async ({ page }) => {
    await mockApi(page);
    await openApp(page);
    await revealCorner(page);
    await expect(corner(page)).toHaveCSS("transition-duration", "0s");
    await corner(page).click();
    await expect(dialogOf(page)).toHaveCSS("animation-name", "none");
    await expect(page.locator(".dialog-backdrop")).toHaveCSS("animation-name", "none");
  });
});

for (const width of [375, 1366]) {
  test(`com o Nino desligado não há entrada nenhuma (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const mock = await mockApi(page, { available: false });
    await openApp(page);
    await expect.poll(() => mock.statusRequests).toBeGreaterThan(0);
    await expect(page.getByRole("button", { name: "Abrir o Nino" })).toHaveCount(0);
    await expect(corner(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Pedir ao Nino/ })).toHaveCount(0);
    if (width < 1024) await expect(page.locator(".mobile-bottom-nav button")).toHaveCount(4);
  });
}

const PUBLIC_SCREENS = [
  { path: "/", signedIn: false },
  { path: "/login", signedIn: false },
  { path: "/cadastro", signedIn: false },
  // Mesmo com sessão, estas não têm o Nino.
  { path: "/privacidade", signedIn: true },
  { path: "/termos", signedIn: true },
  { path: "/cha/slug-teste", signedIn: true },
  { path: "/admin", signedIn: true },
];

for (const { path, signedIn } of PUBLIC_SCREENS) {
  test(`sem Nino em ${path}`, async ({ page }) => {
    const mock = await mockApi(page, { signedIn });
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("button", { name: "Abrir o Nino" })).toHaveCount(0);
    await expect(corner(page)).toHaveCount(0);
    expect(mock.statusRequests).toBe(0);
  });
}
