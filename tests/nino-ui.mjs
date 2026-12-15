// Nino no celular: abre pelo botão de adicionar, manda um pedido, confirma e desfaz, sem nada vazando da tela.
// Precisa do app rodando (npm run dev) e de um navegador do Playwright instalado (npx playwright install chromium).
// Rodar: NINO_UI_URL=http://localhost:3000 npm run test:nino-ui
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';

const WIDTHS = [320, 375, 390, 414, 425, 768];
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : 'chromium' });

/** Nada sai da largura da tela, e todo botão visível do diálogo cabe inteiro nela. */
async function assertFits(page, label) {
  const report = await page.evaluate(() => {
    const width = innerWidth;
    const outside = [];
    for (const element of document.querySelectorAll('[role=dialog] button, [role=dialog] textarea, [role=dialog] .nino-card, [role=dialog] .nino-context')) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      if (box.left < -1 || box.right > width + 1) outside.push(`${element.tagName}.${element.className} ${Math.round(box.left)}..${Math.round(box.right)}`);
    }
    return { scroll: document.documentElement.scrollWidth <= width, outside };
  });
  assert.equal(report.scroll, true, `${label}: a página não rola para o lado`);
  assert.deepEqual(report.outside, [], `${label}: nada do diálogo fica fora da tela`);
}

try {
  for (const width of WIDTHS) {
    const page = await browser.newPage({ viewport: { width, height: width >= 768 ? 900 : 640 }, reducedMotion: 'reduce' });
    const home = { id: 'home', name: 'Nossa casa nova', ownerId: 'owner', role: 'owner', discountCents: 0, moveDate: null, state: 'BA', city: null, spendingTier: 'equilibrado' };
    let items = ['Cama de casal', 'Sofá'].map((name, index) => ({
      id: `item-${index}`, name, categoryId: index === 0 ? 'bedroom' : 'living', category: index === 0 ? 'Quarto' : 'Sala', checked: false,
      status: 'researching', link: '', description: '', priceCents: null, quantity: 1, discountCents: 0, sortOrder: index, buyWeek: null,
      priceCategory: null, priority: null, timing: null, updatedAt: '2026-12-13T12:00:00Z',
    }));
    const patches = [];
    const sent = [];
    const ratings = [];
    let ratingFails = false;
    await page.route('**/api/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/bootstrap') return route.fulfill({ json: {
        user: { id: 'owner', name: 'Ana', email: 'ana@example.invalid', plan: 'free', isGuest: false, onboardingCompleted: true },
        enxovais: [home], activeEnxoval: home, members: [],
        categories: [{ id: 'bedroom', name: 'Quarto', sortOrder: 0 }, { id: 'living', name: 'Sala', sortOrder: 1 }], items,
      } });
      if (path === '/api/nino/status') return route.fulfill({ json: { available: true, dailyLimit: 10, remainingToday: 10 } });
      if (path === '/api/nino/rating') {
        ratings.push(route.request().postDataJSON());
        return ratingFails ? route.fulfill({ status: 500, json: { error: 'x' } }) : route.fulfill({ status: 204 });
      }
      if (path === '/api/nino/message') { sent.push(route.request().postDataJSON()); return route.fulfill({ json: {
        id: '44444444-4444-4444-8444-444444444444', text: 'Separei isto para você confirmar.', remainingToday: 9,
        proposals: [{
          id: 'p1', tool: 'marcar_situacao', summary: 'Marcar Sofá como comprado por R$ 2.400,00', warnings: [],
          action: { type: 'status', itemId: 'item-1', itemName: 'Sofá', status: 'bought', priceCents: 240000 },
        }],
      } }); }
      if (path.startsWith('/api/items/') && route.request().method() === 'PATCH') {
        const id = path.split('/').at(-1);
        const body = route.request().postDataJSON();
        patches.push(body);
        items = items.map((item) => (item.id === id ? { ...item, ...body } : item));
        return route.fulfill({ json: items.find((item) => item.id === id) });
      }
      return route.fulfill({ json: {} });
    });
    await page.goto(`${process.env.NINO_UI_URL ?? 'http://localhost:3000'}/app`);
    await page.locator('.workspace-app').waitFor();
    await page.locator('.mobile-bottom-nav').getByRole('button', { name: 'Meu enxoval', exact: true }).click();
    // A lista monta depois do clique e a troca de tela volta ao topo, onde o botão flutuante cede: rolar só depois.
    await page.locator('[data-item-id="item-0"]').first().waitFor();
    await expect(async () => {
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await expect(page.locator('.mobile-fab-add')).not.toHaveAttribute('data-yield', /.*/, { timeout: 500 });
    }).toPass();
    await page.getByRole('button', { name: 'Adicionar item ou ambiente', exact: true }).click();
    await page.getByRole('button', { name: /Pedir ao Nino/ }).click();

    const dialog = page.getByRole('dialog', { name: 'Pedir ao Nino' });
    await dialog.waitFor();
    assert.equal(await page.locator('[role=dialog]').count(), 1, 'uma janela só');
    await assertFits(page, `${width}px vazio`);
    const notice = dialog.getByRole('note', { name: 'Aviso sobre as conversas' });
    await expect(notice).toBeVisible();
    await expect(notice.getByRole('button', { name: 'Não guardar minhas mensagens' })).toBeInViewport({ ratio: 1 });
    assert.equal(await page.getByRole('button', { name: 'Adicionar item ou ambiente', exact: true }).isVisible(), false, 'o botão flutuante some com o Nino aberto');

    await dialog.getByLabel('Seu pedido ao Nino').fill('comprei o sofá por 2.400');
    await dialog.getByRole('button', { name: 'Enviar pedido ao Nino', exact: true }).click();
    await dialog.getByText('Marcar Sofá como comprado por R$ 2.400,00').waitFor();
    await assertFits(page, `${width}px com proposta`);
    assert.equal(sent[0].noticeVersion, undefined, 'sem escolher, nada de versão do aviso');

    const up = dialog.getByRole('button', { name: 'Resposta útil', exact: true });
    const down = dialog.getByRole('button', { name: 'Resposta não ajudou', exact: true });
    for (const button of [up, down]) {
      await button.scrollIntoViewIfNeeded();
      const box = await button.boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44, 'alvo de toque de 44 px');
    }
    await up.click();
    await expect(up).toHaveAttribute('aria-pressed', 'true');
    await down.click();
    await expect(down).toHaveAttribute('aria-pressed', 'true');
    await expect(up).toHaveAttribute('aria-pressed', 'false');
    await down.click();
    await expect(down).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => ratings.map((entry) => entry.rating)).toEqual(['up', 'down', null]);
    assert.equal(ratings[0].id, '44444444-4444-4444-8444-444444444444');
    ratingFails = true;
    await up.click();
    await dialog.getByText('Não deu para registrar a avaliação.').waitFor();
    await expect(up).toHaveAttribute('aria-pressed', 'false');
    await assertFits(page, `${width}px avaliação`);
    if (process.env.NINO_UI_SHOTS) await page.screenshot({ path: `${process.env.NINO_UI_SHOTS}/nino-${width}.png` });

    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await dialog.getByRole('button', { name: 'Desfazer', exact: true }).waitFor();
    assert.equal(items[1].status, 'bought');
    await assertFits(page, `${width}px confirmado`);

    await dialog.getByRole('button', { name: 'Desfazer', exact: true }).click();
    await dialog.getByText('Desfeito. A lista voltou como estava.').waitFor();
    assert.equal(items[1].status, 'researching', 'desfazer volta a situação anterior');
    assert.ok(patches.length >= 2);
    await assertFits(page, `${width}px desfeito`);

    // Aceitar passa a enviar a versão; recusar volta a não enviar; a escolha é lembrada.
    const reopen = async () => {
      await dialog.getByRole('button', { name: 'Fechar janela', exact: true }).click();
      await page.getByRole('button', { name: 'Adicionar item ou ambiente', exact: true }).click();
      await page.getByRole('button', { name: /Pedir ao Nino/ }).click();
      await dialog.waitFor();
    };
    const ask = async () => {
      const before = sent.length;
      await dialog.getByLabel('Seu pedido ao Nino').fill('quanto falta?');
      await dialog.getByRole('button', { name: 'Enviar pedido ao Nino', exact: true }).click();
      await expect.poll(() => sent.length).toBe(before + 1);
      await expect(dialog.getByLabel('Seu pedido ao Nino')).toBeEnabled();
      return sent.at(-1);
    };
    await dialog.getByRole('tab', { name: 'Conversa', exact: true }).click();
    await notice.getByRole('button', { name: 'Entendi', exact: true }).click();
    await expect(notice).toHaveCount(0);
    assert.equal((await ask()).noticeVersion, '2026-12-14');
    await dialog.getByRole('button', { name: 'Mudar', exact: true }).click();
    await notice.getByRole('button', { name: 'Não guardar minhas mensagens', exact: true }).click();
    assert.equal((await ask()).noticeVersion, undefined);
    await assertFits(page, `${width}px escolha`);
    await page.reload();
    await page.locator('.workspace-app').waitFor();
    await page.locator('.mobile-bottom-nav').getByRole('button', { name: 'Meu enxoval', exact: true }).click();
    await page.locator('[data-item-id="item-0"]').first().waitFor();
    await expect(async () => {
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await expect(page.locator('.mobile-fab-add')).not.toHaveAttribute('data-yield', /.*/, { timeout: 500 });
    }).toPass();
    await page.getByRole('button', { name: 'Adicionar item ou ambiente', exact: true }).click();
    await page.getByRole('button', { name: /Pedir ao Nino/ }).click();
    await dialog.waitFor();
    await expect(notice).toHaveCount(0);
    await expect(dialog.getByText('O texto das suas mensagens não é guardado', { exact: false })).toBeVisible();
    if (width === 375) {
      const messages = [];
      await page.route('**/api/nino/message', (route) => {
        messages.push(route.request().postDataJSON());
        return route.fulfill(messages.length === 1
          ? { status: 503, json: { error: 'Tente novamente.' } }
          : { json: { text: 'Tudo certo.', remainingToday: 8, proposals: [] } });
      });
      // O pedido rápido anterior não pode virar histórico da conversa; falhar não consome fresh.
      await dialog.getByRole('tab', { name: 'Conversa', exact: true }).click();
      await dialog.getByLabel('Seu pedido ao Nino').fill('Quanto falta comprar?');
      await dialog.getByRole('button', { name: 'Enviar pedido ao Nino', exact: true }).click();
      await expect(dialog.getByLabel('Seu pedido ao Nino')).toHaveValue('Quanto falta comprar?');
      await dialog.getByRole('button', { name: 'Enviar pedido ao Nino', exact: true }).click();
      await dialog.getByText('Tudo certo.', { exact: true }).waitFor();
      assert.equal(messages.length, 2);
      assert.ok(messages.every((message) => message.mode === 'chat' && message.fresh === true));
      await dialog.getByRole('button', { name: 'Fechar janela', exact: true }).click();
      await page.getByRole('button', { name: 'Adicionar item ou ambiente', exact: true }).click();
      await page.getByRole('button', { name: /Pedir ao Nino/ }).click();
      await expect(dialog.getByRole('tab', { name: 'Pedido rápido', exact: true })).toHaveAttribute('aria-selected', 'true');
      await expect(dialog.getByText('Tudo certo.', { exact: true })).toHaveCount(0);
      let release;
      const pending = new Promise((resolve) => { release = resolve; });
      const delayed = [];
      await page.route('**/api/nino/message', async (route) => {
        delayed.push(route.request().postDataJSON());
        if (delayed.length === 1) await pending;
        await route.fulfill({ json: { text: delayed.length === 1 ? 'Resposta do modo antigo.' : 'Conversa nova.', remainingToday: 7, proposals: [] } });
      });
      await dialog.getByLabel('Seu pedido ao Nino').fill('Pedido demorado');
      await dialog.getByRole('button', { name: 'Enviar pedido ao Nino', exact: true }).click();
      await expect.poll(() => delayed.length).toBe(1);
      await dialog.getByRole('tab', { name: 'Conversa', exact: true }).click();
      release();
      await expect(dialog.getByLabel('Seu pedido ao Nino')).toBeEnabled();
      await expect(dialog.getByText('Resposta do modo antigo.', { exact: true })).toHaveCount(0);
      await dialog.getByLabel('Seu pedido ao Nino').fill('Conversa após pedido antigo');
      await dialog.getByRole('button', { name: 'Enviar pedido ao Nino', exact: true }).click();
      await dialog.getByText('Conversa nova.', { exact: true }).waitFor();
      assert.equal(delayed[1].mode, 'chat');
      assert.equal(delayed[1].fresh, true);
    }
    console.log(`PASS: Nino cabe na tela, confirma e desfaz em ${width}px.`);
    await page.close();
  }
} finally {
  await browser.close();
}
