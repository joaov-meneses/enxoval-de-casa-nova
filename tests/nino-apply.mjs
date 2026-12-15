// Confirmar e desfazer no app: cada ação do Nino grava pelas rotas de sempre e o desfazer volta exatamente ao que
// era. Sem DOM: as funções que gravam são falsas e anotam o que receberam. Rodar: npm run test:nino
import assert from 'node:assert/strict';
import test from 'node:test';
import { applyNinoAction } from '../src/nino/applyProposal.ts';

const item = { id: 'i1', name: 'Geladeira', categoryId: 'cozinha', category: 'Cozinha', status: 'researching', priceCents: null, quantity: 1 };
const kitchen = { id: 'cozinha', name: 'Cozinha', sortOrder: 0 };
const niche = { id: 's1', categoryId: 'cozinha', kind: 'nicho', name: 'Nicho', widthCm: 70, heightCm: 180, depthCm: 60, sortOrder: 0 };
const ref = { id: 'cozinha', name: 'Cozinha' };

function fakeDeps(extra = {}) {
  const calls = [];
  const record = (name, result) => async (...args) => { calls.push([name, ...args]); return typeof result === 'function' ? result(...args) : result; };
  const deps = {
    items: [item], categories: [kitchen], moveDate: null,
    addItem: record('addItem', { ...item, id: 'novo' }),
    removeItem: record('removeItem'),
    updateItem: record('updateItem'),
    createCategory: record('createCategory', name => ({ id: 'nova', name, sortOrder: 1 })),
    deleteEmptyCategory: record('deleteEmptyCategory'),
    renameCategory: record('renameCategory'),
    updatePlanning: record('updatePlanning'),
    loadFit: record('loadFit', { spaces: [niche], measurements: [] }),
    saveSpace: record('saveSpace', (categoryId, draft, id) => ({ id: id ?? 'novo-espaco', categoryId, ...draft })),
    removeSpace: record('removeSpace'),
    saveItemMeasurement: record('saveItemMeasurement'),
    ...extra,
  };
  return { deps, calls: () => calls.splice(0) };
}

test('criar ambiente desfaz só se ficou vazio, e não apaga ambiente que já existia', async () => {
  const { deps, calls } = fakeDeps();
  const applied = await applyNinoAction({ type: 'create_room', name: 'Varanda' }, deps);
  assert.equal(applied.text, 'Ambiente Varanda criado.');
  calls();
  await applied.undo();
  assert.deepEqual(calls(), [['deleteEmptyCategory', 'nova']]);
  const existing = fakeDeps({ createCategory: async () => kitchen });
  const same = await applyNinoAction({ type: 'create_room', name: 'Cozinha' }, existing.deps);
  await same.undo();
  assert.deepEqual(existing.calls(), []);
});

test('renomear desfaz voltando ao nome anterior', async () => {
  const { deps, calls } = fakeDeps();
  const applied = await applyNinoAction({ type: 'rename_room', category: ref, name: 'Copa' }, deps);
  await applied.undo();
  assert.deepEqual(calls(), [['renameCategory', 'cozinha', 'Copa'], ['renameCategory', 'cozinha', 'Cozinha']]);
  await assert.rejects(applyNinoAction({ type: 'rename_room', category: { id: 'x', name: 'Sumiu' }, name: 'Y' }, deps), /não existe mais/);
});

const measure = (extra) => ({
  type: 'measure', target: 'space', category: ref, item: null,
  space: { id: 's1', kind: 'nicho', name: 'Nicho' }, dimensions: { widthCm: 80, heightCm: 180, depthCm: 60 }, ...extra,
});

test('espaço alterado volta às medidas anteriores; espaço novo é removido', async () => {
  const { deps, calls } = fakeDeps();
  const changed = await applyNinoAction(measure(), deps);
  await changed.undo();
  assert.deepEqual(calls(), [
    ['loadFit'],
    ['saveSpace', 'cozinha', { kind: 'nicho', name: 'Nicho', widthCm: 80, heightCm: 180, depthCm: 60 }, 's1'],
    ['saveSpace', 'cozinha', { kind: 'nicho', name: 'Nicho', widthCm: 70, heightCm: 180, depthCm: 60 }, 's1'],
  ]);
  const created = await applyNinoAction(measure({ space: { id: null, kind: 'porta', name: 'Porta' } }), deps);
  calls();
  await created.undo();
  assert.deepEqual(calls(), [['removeSpace', 'novo-espaco']]);
});

const itemMeasure = measure({ target: 'item', space: null, item: { id: 'i1', name: 'Geladeira' } });

test('medida de item mantém o lugar e o desfazer volta medidas, lugar e origem', async () => {
  const before = { itemId: 'i1', widthCm: 70, heightCm: 186, depthCm: 68, spaceId: 's1', source: 'loja' };
  const { deps, calls } = fakeDeps({ loadFit: async () => ({ spaces: [niche], measurements: [before] }) });
  const applied = await applyNinoAction(itemMeasure, deps);
  await applied.undo();
  assert.deepEqual(calls(), [
    ['saveItemMeasurement', 'i1', { widthCm: 80, heightCm: 180, depthCm: 60, spaceId: 's1', source: 'manual' }],
    ['saveItemMeasurement', 'i1', { widthCm: 70, heightCm: 186, depthCm: 68, spaceId: 's1', source: 'loja' }],
  ]);
  const empty = fakeDeps();
  const fresh = await applyNinoAction(itemMeasure, empty.deps);
  empty.calls();
  await fresh.undo();
  assert.deepEqual(empty.calls(), [['saveItemMeasurement', 'i1', { widthCm: null, heightCm: null, depthCm: null, spaceId: null, source: 'manual' }]]);
});

test('sem ler as medidas atuais, nada é gravado', async () => {
  const { deps, calls } = fakeDeps({ loadFit: async () => { throw new Error('fora do ar'); } });
  await assert.rejects(applyNinoAction(itemMeasure, deps), /fora do ar/);
  assert.deepEqual(calls(), []);
});

test('data da mudança desfaz para a anterior, inclusive sem data', async () => {
  for (const previous of [null, '2027-01-24']) {
    const { deps, calls } = fakeDeps({ moveDate: previous });
    const applied = await applyNinoAction({ type: 'move_date', date: '2027-03-10', previous }, deps);
    assert.equal(applied.text, 'Mudança marcada para 10 de março de 2027.');
    await applied.undo();
    assert.deepEqual(calls(), [['updatePlanning', { moveDate: '2027-03-10' }], ['updatePlanning', { moveDate: previous }]]);
  }
});

test('as ações da lista seguem como antes', async () => {
  const { deps, calls } = fakeDeps();
  const created = await applyNinoAction({ type: 'create', name: 'Mesa', category: ref, quantity: 1, priceCents: null, status: 'researching', categorySource: 'pedido' }, deps);
  await created.undo();
  assert.deepEqual(calls().map(call => call[0]), ['addItem', 'removeItem']);
  const status = await applyNinoAction({ type: 'status', itemId: 'i1', itemName: 'Geladeira', status: 'bought', priceCents: 100 }, deps);
  await status.undo();
  assert.deepEqual(calls(), [
    ['updateItem', 'i1', { status: 'bought', priceCents: 100 }],
    ['updateItem', 'i1', { status: 'researching', priceCents: null }],
  ]);
  await assert.rejects(applyNinoAction({ type: 'move', itemId: 'x', itemName: 'Sumiu', from: ref, to: ref }, deps), /não está mais/);
});
