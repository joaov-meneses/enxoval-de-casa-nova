// Jornada do Planejamento no celular: início, fluxo guiado, subtelas, folhas e menus em 320, 375 e 425 px.
// A API é simulada; basta o app no ar (PLAYWRIGHT_BASE_URL ou `npm run dev`).
import { test, expect, type Locator, type Page } from "@playwright/test";

const CATALOG = ["cronograma", "medir", "orcar", "instaladores", "agendar-vistoria", "vistoria", "luz", "gas", "instalacoes", "limpeza", "mudanca"];
const KEYS = "2027-03-15";

interface Options {
  state?: string | null;
  city?: string | null;
  keys?: string | null;
  role?: "owner" | "editor";
  moveDate?: string | null;
}

async function open(page: Page, options: Options = {}, path = "/app/home/plano") {
  const role = options.role ?? "owner";
  await page.addInitScript(() => localStorage.setItem("casamia:consent", JSON.stringify({ analytics: false, marketing: false, version: "2026-10", decidedAt: new Date().toISOString() })));
  await page.clock.setFixedTime(new Date("2026-12-13T12:00:00-03:00"));
  let home: Record<string, unknown> = {
    id: "home", name: "Nossa casa nova", ownerId: "owner", ownerName: "Ana", role, discountCents: 0,
    moveDate: options.moveDate ?? null, state: options.state === undefined ? "BA" : options.state, city: options.city ?? null,
    spendingTier: "equilibrado", monthlyBudgetCents: 50000,
  };
  const categories = [
    { id: "kitchen", name: "Cozinha", sortOrder: 0 },
    { id: "living", name: "Sala de estar com um nome comprido", sortOrder: 1 },
    { id: "bedroom", name: "Quarto", sortOrder: 2 },
    { id: "bath", name: "Banheiro", sortOrder: 3 },
  ];
  const item = (id: string, name: string, category: { id: string; name: string }, extra: Record<string, unknown> = {}) => ({
    id, name, categoryId: category.id, category: category.name, checked: false, status: "researching", link: "",
    description: "", priceCents: 350000, quantity: 1, discountCents: 0, sortOrder: 0, buyWeek: -6, priceCategory: null,
    priority: null, timing: null, updatedAt: "2026-12-01T12:00:00Z", ...extra,
  });
  let items = [
    item("fridge", "Geladeira frost free com um nome bem comprido para quebrar a linha", categories[0], { installments: 10 }),
    ...Array.from({ length: 6 }, (_, index) => item(`bed-${index}`, `Jogo de cama ${index + 1}`, categories[2], { priceCents: 12000 })),
  ];
  const step = (key: string) => ({ id: `s-${key}`, key, title: null, monthOverride: null, doneAt: null as string | null, hidden: false, createdAt: "2026-12-01T12:00:00Z" });
  let keys = options.keys === undefined ? KEYS : options.keys;
  let handover: Record<string, any> = {
    keysExpectedOn: keys, offPlan: keys ? true : null, moveDate: home.moveDate, canEditDate: role === "owner",
    steps: keys ? CATALOG.map(step) : [],
  };
  const writes: any[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => {
    errors.push(`diálogo do navegador: ${dialog.message()}`);
    void dialog.dismiss();
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url()).pathname;
    const method = request.method();
    if (url === "/api/bootstrap")
      return route.fulfill({ json: { user: { id: role === "owner" ? "owner" : "other", name: "Ana", email: "ana@example.invalid", plan: "monthly", isGuest: false, onboardingCompleted: true }, enxovais: [home], activeEnxoval: home, categories, items, members: [] } });
    if (url === "/api/billing/status")
      return route.fulfill({ json: { available: true, plan: "monthly", status: "active", accessAllowed: true, isOwner: true, trialUsed: true, trialNotice: null } });
    if (url === "/api/enxovais/home" && method === "PATCH") {
      const body = request.postDataJSON();
      writes.push(["ENXOVAL", body]);
      home = { ...home, ...body };
      return route.fulfill({ json: home });
    }
    if (url === "/api/enxovais/home/handover" && method === "GET") return route.fulfill({ json: handover });
    if (url === "/api/enxovais/home/handover" && method === "PUT") {
      const body = request.postDataJSON();
      writes.push(["KEYS", body]);
      handover = { ...handover, ...body, steps: handover.steps.length ? handover.steps : CATALOG.map(step) };
      return route.fulfill({ json: handover });
    }
    if (url === "/api/enxovais/home/handover/steps" && method === "POST") {
      const body = request.postDataJSON();
      const created = { ...step(""), id: "custom-1", key: null, title: body.title, monthOverride: body.month };
      handover = { ...handover, steps: [...handover.steps, created] };
      return route.fulfill({ status: 201, json: created });
    }
    if (url.startsWith("/api/enxovais/home/handover/steps/")) {
      const id = url.split("/").at(-1);
      const body = request.postDataJSON();
      writes.push(["STEP", id, body]);
      handover = {
        ...handover,
        steps: handover.steps.map((entry: any) => entry.id !== id ? entry : {
          ...entry,
          ...("done" in body ? { doneAt: body.done ? "2026-12-13T12:00:00Z" : null } : {}),
          ...("hidden" in body ? { hidden: body.hidden } : {}),
          ...("month" in body ? { monthOverride: body.month } : {}),
        }),
      };
      return route.fulfill({ json: handover.steps.find((entry: any) => entry.id === id) });
    }
    if (url.startsWith("/api/items/")) {
      const id = url.split("/").at(-1);
      items = items.map((entry) => (entry.id === id ? { ...entry, ...request.postDataJSON() } : entry));
      return route.fulfill({ json: items.find((entry) => entry.id === id) });
    }
    if (url.includes("/fit")) return route.fulfill({ json: { spaces: [], measurements: [] } });
    return route.fulfill({ json: {} });
  });
  await page.goto(path);
  await expect(page.locator(".pp .plan-title")).toBeVisible();
  return { writes, errors };
}

const title = (page: Page) => page.locator(".pp .plan-title");

/** Nada sai para o lado, alvos com 44 px, texto com 14 px, campos com 16 px e nenhum controle nativo à vista. */
async function assertFits(page: Page, label: string) {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((animation) => animation.effect?.getTiming().iterations !== Infinity).map((animation) => animation.finished.catch(() => null))));
  const report = await page.evaluate(() => {
    const width = innerWidth;
    const scope = [...document.querySelectorAll(".pp, [role=dialog]")];
    const all = scope.flatMap((root) => [...root.querySelectorAll<HTMLElement>("*")]);
    const visible = (element: HTMLElement) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return box.width > 1 && box.height > 1 && style.visibility !== "hidden" && style.opacity !== "0"
        && !element.closest("[aria-hidden=true], .sr-only");
    };
    const name = (element: HTMLElement) => `${element.tagName}.${String(element.getAttribute("class")).slice(0, 40)} "${element.textContent?.trim().slice(0, 30)}"`;
    const outside: string[] = [];
    const small: string[] = [];
    const tiny: string[] = [];
    const inputs: string[] = [];
    for (const element of all) {
      if (!visible(element)) continue;
      const box = element.getBoundingClientRect();
      if (box.left < -1 || box.right > width + 1) outside.push(name(element));
      // Radix desenha caixas pequenas dentro de um rótulo, que é o alvo de toque.
      if (element.matches("button, input:not([type=hidden]), [role=combobox]") && !element.matches("[role=checkbox], [role=radio]")
        && box.height < 43.5) small.push(`${name(element)} ${Math.round(box.height)}px`);
      const ownText = [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim());
      if (ownText && parseFloat(getComputedStyle(element).fontSize) < 13.9) tiny.push(`${name(element)} ${getComputedStyle(element).fontSize}`);
      if (element.matches("input, textarea") && parseFloat(getComputedStyle(element).fontSize) < 16) inputs.push(name(element));
    }
    const native = [...document.querySelectorAll<HTMLElement>("select, input[type=date], input[type=checkbox], input[type=radio], datalist, details")]
      .filter((element) => scope.some((root) => root.contains(element)) && visible(element)).map(name);
    return { scroll: document.documentElement.scrollWidth <= width, outside, small, tiny, inputs, native };
  });
  expect.soft(report, label).toEqual({ scroll: true, outside: [], small: [], tiny: [], inputs: [], native: [] });
}

/** Rola até o fim: nenhum botão da tela fica sob a barra inferior ou o botão de adicionar. */
async function assertClearOfBars(page: Page, label: string) {
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
  await page.waitForTimeout(350);
  const covered = await page.evaluate(() => {
    const bars = [...document.querySelectorAll<HTMLElement>(".mobile-bottom-nav, .mobile-fab-add")]
      .filter((element) => getComputedStyle(element).visibility !== "hidden" && getComputedStyle(element).opacity !== "0")
      .map((element) => element.getBoundingClientRect());
    return [...document.querySelectorAll<HTMLElement>(".pp button")].filter((button) => {
      const box = button.getBoundingClientRect();
      return box.height > 0 && bars.some((bar) => box.left < bar.right - 1 && box.right > bar.left + 1 && box.top < bar.bottom - 1 && box.bottom > bar.top + 1);
    }).map((button) => button.textContent?.trim());
  });
  expect.soft(covered, label).toEqual([]);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
}

/** Abre um menu ou calendário e confere que ele fica inteiro na tela e acima da barra inferior. */
async function assertMenu(page: Page, trigger: Locator, label: string) {
  await trigger.click();
  const menu = page.locator("[data-slot=select-content], .date-picker-pop");
  await expect(menu).toBeVisible();
  await page.waitForTimeout(250);
  const report = await menu.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const dialog = document.querySelector("[role=dialog].casamia-dialog");
    const nav = document.querySelector(".mobile-bottom-nav")?.getBoundingClientRect();
    const floor = !dialog && nav && nav.height ? nav.top : innerHeight;
    return { top: box.top >= -0.5, left: box.left >= -0.5, right: box.right <= innerWidth + 0.5, bottom: box.bottom <= floor + 0.5, height: box.height > 60 };
  });
  expect.soft(report, label).toEqual({ top: true, left: true, right: true, bottom: true, height: true });
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
}

async function assertSheet(page: Page, dialog: Locator, label: string) {
  await expect(dialog).toBeVisible();
  await assertFits(page, label);
  const box = (await dialog.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect.soft(box.height, `${label}: altura máxima`).toBeLessThanOrEqual(viewport.height * 0.88 + 1);
  expect.soft(box.y + box.height, `${label}: dentro da tela`).toBeLessThanOrEqual(viewport.height + 1);
}

const closeSheet = (page: Page) => page.getByRole("button", { name: "Fechar janela" }).click();

for (const width of [320, 375, 425]) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 640 }, isMobile: true, hasTouch: true });

    test("primeiro acesso: três passos puláveis, com menus dentro da tela", async ({ page }) => {
      const { writes, errors } = await open(page, { state: null, keys: null });
      await expect(title(page)).toHaveText("Vamos montar seu plano");
      await assertFits(page, "início sem previsão");
      await assertClearOfBars(page, "início sem previsão");
      await page.getByRole("button", { name: "Informar a previsão" }).click();
      await expect(page).toHaveURL(/\/plano\/previsao$/);
      await expect(title(page)).toHaveText("Chaves e mudança");
      await expect(title(page)).toBeFocused();
      await expect(page.getByText("Passo 1 de 3")).toBeVisible();
      await assertMenu(page, page.getByRole("combobox", { name: "Mês" }), "mês das chaves");
      await assertMenu(page, page.getByRole("combobox", { name: "Ano" }), "ano das chaves");
      await assertMenu(page, page.locator(".date-picker-trigger"), "calendário");
      await assertFits(page, "passo 1");
      await page.getByRole("button", { name: "Continuar" }).click();
      expect(writes.at(-1)[0]).toBe("KEYS");
      await expect(title(page)).toHaveText("Onde fica a casa nova?");
      await expect(title(page)).toBeFocused();
      await page.getByRole("combobox", { name: "Estado" }).click();
      await page.getByRole("option", { name: "Bahia" }).click();
      await assertMenu(page, page.getByRole("combobox", { name: "Estado" }), "estado");
      await assertMenu(page, page.getByRole("combobox", { name: "Cidade" }), "cidade");
      await assertFits(page, "passo 2");
      await page.getByRole("button", { name: "Continuar" }).click();
      expect(writes.at(-1)).toEqual(["ENXOVAL", { state: "BA", city: null }]);
      await expect(title(page)).toHaveText("Como você quer gastar?");
      await assertFits(page, "passo 3");
      await assertClearOfBars(page, "passo 3");
      await page.getByRole("button", { name: "Pular" }).click();
      await expect(page).toHaveURL(/\/plano$/);
      await expect(title(page)).toHaveText("Faltam 6 meses para a chave");
      expect(errors).toEqual([]);
    });

    test("quem já passou pelo onboarding responde só as chaves", async ({ page }) => {
      await open(page, { state: "BA", keys: null }, "/app/home/plano/previsao");
      await expect(title(page)).toHaveText("Chaves e mudança");
      await expect(page.getByText(/Passo \d de/)).toHaveCount(0);
      await expect(page.locator(".date-picker-trigger")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Ver meu plano" })).toBeVisible();
    });

    test("Ainda não sei vira um lembrete que sobrevive a recarregar", async ({ page }) => {
      await open(page, { keys: null });
      await page.getByRole("button", { name: "Ainda não sei" }).click();
      await expect(page.getByRole("heading", { name: "Falta a previsão das chaves" })).toBeVisible();
      await page.reload();
      await expect(page.getByRole("heading", { name: "Falta a previsão das chaves" })).toBeVisible();
      await expect(title(page)).toHaveText("Seu plano");
      await assertFits(page, "lembrete");
      await page.getByRole("button", { name: "Ver tudo até a chave" }).click();
      await expect(title(page)).toHaveText("Tudo até a chave");
      await expect(page.getByRole("button", { name: "Adicionar etapa" })).toHaveCount(0);
    });

    test("próximo passo: marcar, desfazer e abrir o detalhe", async ({ page }) => {
      const { writes, errors } = await open(page);
      await expect(title(page)).toHaveText("Faltam 3 meses para a chave");
      const next = page.locator(".plan-card.is-next");
      const first = await next.locator(".plan-step-title").innerText();
      await assertFits(page, "início");
      await assertClearOfBars(page, "início");
      await next.getByRole("button", { name: "Marcar como feita" }).click();
      await expect(next.locator(".plan-step-title")).not.toHaveText(first);
      await expect(page.getByRole("heading", { name: "Seu próximo passo" })).toBeFocused();
      const stacked = await next.locator(".plan-actions button").evaluateAll((buttons) => {
        const boxes = buttons.map((button) => button.getBoundingClientRect());
        const sameSpan = boxes.every((box) => Math.abs(box.left - boxes[0].left) <= 1 && Math.abs(box.width - boxes[0].width) <= 1);
        const verticalOrder = boxes.every((box, index) => index === 0 || box.top >= boxes[index - 1].bottom - 0.5);
        return { count: boxes.length, sameSpan, verticalOrder };
      });
      expect(stacked).toEqual({ count: 3, sameSpan: true, verticalOrder: true });
      await page.getByRole("button", { name: "Desfazer" }).click();
      await expect(next.locator(".plan-step-title")).toHaveText(first);
      expect(writes.slice(-2).map((write) => write[2])).toEqual([{ done: true }, { done: false }]);

      await next.getByRole("button", { name: "Ver detalhes" }).click();
      await expect(page).toHaveURL(/\/plano\/ate-a-chave\/etapa\//);
      await expect(title(page)).toHaveText(first);
      await expect(title(page)).toBeFocused();
      await assertFits(page, "detalhe");
      await assertClearOfBars(page, "detalhe");
      await page.getByRole("button", { name: "Mudar o mês" }).click();
      const move = page.getByRole("dialog", { name: "Mudar o mês da etapa" });
      await assertSheet(page, move, "mudar o mês");
      await assertMenu(page, move.getByRole("combobox", { name: "Mês" }), "mês da etapa");
      await closeSheet(page);
      await page.getByRole("button", { name: "Esconder esta etapa" }).click();
      await expect(page).toHaveURL(/\/plano$/);
      await page.getByRole("button", { name: "Desfazer" }).click();
      await expect(next.locator(".plan-step-title")).toHaveText(first);
      expect(errors).toEqual([]);
    });

    test("cada atalho, subtela e folha; voltar do aparelho e o botão Voltar", async ({ page }) => {
      test.setTimeout(120_000);
      const { errors } = await open(page, { moveDate: "2027-03-20" });

      await page.getByRole("button", { name: /^Minha mudança/ }).click();
      await expect(page).toHaveURL(/\/plano\/mudanca$/);
      await expect(title(page)).toBeFocused();
      expect(await page.evaluate(() => scrollY)).toBe(0);
      await assertFits(page, "minha mudança");
      await assertMenu(page, page.locator(".date-picker-trigger"), "calendário da mudança");
      await page.getByRole("button", { name: /^Previsão das chaves/ }).click();
      await assertSheet(page, page.getByRole("dialog", { name: "Previsão das chaves" }), "folha da previsão");
      await closeSheet(page);
      await page.getByRole("button", { name: /^Cidade/ }).click();
      const place = page.getByRole("dialog", { name: "Cidade" });
      await assertSheet(page, place, "folha da cidade");
      await assertMenu(page, place.getByRole("combobox", { name: "Estado" }), "estado na folha");
      await assertMenu(page, place.getByRole("combobox", { name: "Cidade" }), "cidade na folha");
      await closeSheet(page);
      await page.getByRole("button", { name: /^Perfil de gasto/ }).click();
      await assertSheet(page, page.getByRole("dialog", { name: "Perfil de gasto" }), "folha do perfil");
      await closeSheet(page);
      await assertClearOfBars(page, "minha mudança");
      await page.goBack();
      await expect(page).toHaveURL(/\/plano$/);

      await page.getByRole("button", { name: /^Dinheiro/ }).click();
      await expect(title(page)).toHaveText("Dinheiro");
      await assertFits(page, "dinheiro");
      await assertClearOfBars(page, "dinheiro");
      await page.getByRole("button", { name: "Ver em tabela" }).click();
      await assertSheet(page, page.getByRole("dialog", { name: "Parcelas e previsão por mês" }), "tabela");
      await closeSheet(page);
      await page.getByRole("button", { name: "Próximos meses" }).click();
      await page.getByRole("button", { name: "Meses anteriores" }).click();
      await page.locator(".flow-bar-hit").first().click();
      await expect(page).toHaveURL(/\/plano\/dinheiro\/mes\/2026-12$/);
      await expect(title(page)).toHaveText("Compras de dezembro");
      await assertFits(page, "compras do mês");
      await page.getByRole("button", { name: "Voltar para Dinheiro" }).click();
      await expect(page).toHaveURL(/\/plano\/dinheiro$/);

      await page.getByRole("button", { name: /^Etapas até a casa pronta/ }).click();
      await expect(title(page)).toHaveText("Etapas até a casa pronta");
      await assertFits(page, "etapas de compra");
      await assertClearOfBars(page, "etapas de compra");
      await page.getByRole("button", { name: /sugest(ão|ões) para quem mora/ }).click();
      await assertSheet(page, page.getByRole("dialog"), "sugestões");
      await closeSheet(page);
      await page.getByRole("button", { name: "Como a semana é sugerida?" }).click();
      await assertSheet(page, page.getByRole("dialog", { name: "Como a semana é sugerida?" }), "como sugerimos");
      await closeSheet(page);
      await page.locator(".pp-period").first().click();
      await expect(page).toHaveURL(/\/plano\/dinheiro\/etapas\//);
      await assertFits(page, "período");
      await assertClearOfBars(page, "período");
      const weeks = page.getByRole("combobox", { name: /^Semana de compra de/ });
      await assertMenu(page, weeks.first(), "semana do primeiro item");
      await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
      await assertMenu(page, weeks.last(), "semana do último item, no rodapé");
      await page.goBack();
      await page.goBack();
      await page.goBack();
      await expect(page).toHaveURL(/\/plano$/);

      await page.getByRole("button", { name: /^Ambientes e medidas/ }).click();
      await assertFits(page, "ambientes");
      await assertClearOfBars(page, "ambientes");
      await page.getByRole("button", { name: /^Quarto/ }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Voltar para Planejamento" }).click();

      await page.getByRole("button", { name: "Ver tudo até a chave" }).click();
      await expect(title(page)).toHaveText("Tudo até a chave");
      await assertFits(page, "tudo até a chave");
      await assertClearOfBars(page, "tudo até a chave");
      await page.getByRole("button", { name: "Mudar a previsão das chaves" }).click();
      await assertSheet(page, page.getByRole("dialog", { name: "Previsão das chaves" }), "previsão em tudo");
      await closeSheet(page);

      // Teclado aberto: a folha encolhe e o botão de salvar continua alcançável.
      await page.getByRole("button", { name: "Adicionar etapa" }).click();
      const add = page.getByRole("dialog", { name: "Nova etapa" });
      await page.setViewportSize({ width, height: 420 });
      await add.getByLabel("O que precisa ser feito").fill("Pedir orçamento de cortinas");
      await assertSheet(page, add, "nova etapa com teclado");
      const save = add.getByRole("button", { name: "Adicionar etapa" });
      await save.scrollIntoViewIfNeeded();
      await expect(save).toBeInViewport({ ratio: 1 });
      await save.click();
      await expect(add).toBeHidden();
      await page.setViewportSize({ width, height: 640 });

      await page.locator(".mobile-bottom-nav").getByRole("button", { name: /Planejamento/ }).click();
      await expect(page).toHaveURL(/\/plano$/);
      await page.goto("/app/home/plano/dinheiro");
      await page.setViewportSize({ width, height: 420 });
      const budget = page.getByLabel("Quanto você pode destinar à casa por mês?");
      await budget.fill("90000");
      await budget.press("Enter");
      await expect(budget).toHaveValue(/900,00/);
      expect(errors).toEqual([]);
    });
  });
}

test("quem não é dono não altera data, lugar, perfil nem teto, com movimento reduzido", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { errors } = await open(page, { role: "editor", city: "salvador" }, "/app/home/plano/mudanca");
  await expect(page.getByText("Só quem criou o enxoval altera a data, o lugar e o perfil de gasto.")).toBeVisible();
  await expect(page.getByText(/Salvador:/)).toBeVisible();
  await expect(page.getByText(/Faixa do enxoval:/)).toBeVisible();
  await expect(page.locator(".date-picker-trigger")).toBeDisabled();
  await expect(page.getByRole("button", { name: /^(Previsão das chaves|Cidade|Perfil de gasto)/ })).toHaveCount(0);
  await assertFits(page, "somente leitura");
  await page.getByRole("button", { name: "Voltar para Planejamento" }).click();
  await page.getByRole("button", { name: /^Dinheiro/ }).click();
  await expect(page.getByLabel("Quanto você pode destinar à casa por mês?")).toBeDisabled();
  expect(errors).toEqual([]);
});
