// Planejamento em subtelas: o que o fluxo guiado ainda pergunta e as URLs de cada tela.
//   node --import tsx --test tests/plan-journey.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pendingSetupSteps } from '../src/planning/planSetup.ts';
import { PERIODS } from '../src/planning/purchasePlan.ts';
import { parsePlanSegments, planParent, planSegments, planTemplate } from '../shared/planRoute.ts';

const ask = (extra = {}) => pendingSetupSteps({
  enxoval: { state: null, moveDate: null }, keysExpectedOn: null, canEdit: true, canEditDate: true, ...extra,
});

test('quem nunca respondeu vê os três passos, com a data da mudança no primeiro', () => {
  assert.deepEqual(ask(), { steps: ['keys', 'place', 'tier'], askMoveDate: true });
});

test('o que o onboarding já perguntou não volta', () => {
  assert.deepEqual(ask({ enxoval: { state: 'BA', moveDate: '2027-03-01' } }), { steps: ['keys'], askMoveDate: false });
  // Respondeu "ainda não sei" à data no onboarding: não perguntamos de novo.
  assert.deepEqual(ask({ enxoval: { state: 'BA', moveDate: null } }), { steps: ['keys'], askMoveDate: false });
  assert.deepEqual(ask({ enxoval: { state: 'BA', moveDate: null }, keysExpectedOn: '2027-03-15' }), { steps: [], askMoveDate: false });
  assert.deepEqual(ask({ enxoval: { state: null, moveDate: '2027-03-01' } }), { steps: ['keys', 'place', 'tier'], askMoveDate: false });
});

test('somente quem pode alterar é perguntado', () => {
  assert.deepEqual(ask({ canEdit: false, canEditDate: false }), { steps: [], askMoveDate: false });
  assert.deepEqual(ask({ canEdit: false }), { steps: ['keys'], askMoveDate: false });
});

const SCREENS = [
  { name: 'home' }, { name: 'setup' }, { name: 'move' }, { name: 'money' }, { name: 'month', month: '2026-12' },
  { name: 'stages' }, ...PERIODS.map((period) => ({ name: 'stage', periodId: period.id })),
  { name: 'rooms' }, { name: 'all' }, { name: 'step', stepId: 'etapa 1' },
];

test('cada tela vira segmentos e volta igual; todo período tem endereço', () => {
  for (const screen of SCREENS) {
    assert.deepEqual(parsePlanSegments(planSegments(screen)), screen, JSON.stringify(screen));
    // Subir pelos pais sempre termina no início.
    let current = screen;
    for (let level = 0; level < 4 && current.name !== 'home'; level += 1) current = planParent(current);
    assert.equal(current.name, 'home');
  }
});

test('o modelo de rota não leva id de etapa nem mês', () => {
  assert.equal(planTemplate({ name: 'step', stepId: 'segredo' }), 'ate-a-chave/etapa/:etapa');
  assert.equal(planTemplate({ name: 'month', month: '2027-05' }), 'dinheiro/mes/:mes');
  assert.equal(planTemplate({ name: 'stage', periodId: 'week1' }), 'dinheiro/etapas/primeira-semana');
});

test('caminhos que não existem são recusados', () => {
  for (const segments of [
    ['extra'], ['dinheiro', 'outro'], ['dinheiro', 'mes', '2027-13'], ['dinheiro', 'mes'], ['dinheiro', 'etapas', 'week1'],
    ['ate-a-chave', 'etapa'], ['ate-a-chave', 'etapa', '%2F..'], ['ate-a-chave', 'etapa', '..'], ['ate-a-chave', 'etapa', '%E0'],
    ['ambientes', 'x'],
  ]) {
    assert.equal(parsePlanSegments(segments), null, segments.join('/'));
  }
});
