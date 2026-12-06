// Integração PostgreSQL em schema descartável; não acessa Stripe, Railway ou e-mail reais.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { gzipSync, gunzipSync } from 'node:zlib';
import pg from 'pg';
import { checkBilling, listBillingCases, reviewBillingCase, recordRefundEvent, cancelFiscalInvoice, substituteFiscalInvoice, REQUIRED_BILLING_EVENTS } from '../server/billingOperations.ts';
import { runFiscalInvoices } from '../server/fiscal/service.ts';
import { getPool } from '../server/database.ts';
import { migrateDatabase } from '../server/migrations.ts';

if (!process.env.DATABASE_URL) throw new Error('Configure DATABASE_URL local para o teste.');
const connection = new URL(process.env.DATABASE_URL);
if (!['localhost', '127.0.0.1', '[::1]'].includes(connection.hostname)) throw new Error('Este teste exige PostgreSQL local.');
const control = new pg.Pool({ connectionString: connection.toString() });
const schema = `casamia_ops_test_${randomUUID().replaceAll('-', '')}`;
let created = false;
const note = 'Conferência sintética concluída, sem operação financeira.';
try {
  await control.query(`CREATE SCHEMA "${schema}"`); created = true;
  connection.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = connection.toString();
  process.env.STRIPE_SECRET_KEY = 'rk_test_sensitive_marker';
  process.env.RAILWAY_ENVIRONMENT_NAME = 'staging';
  process.env.STRIPE_PRICE_MONTHLY = 'price_monthly';
  process.env.STRIPE_PRICE_PASS = 'price_pass';
  process.env.STRIPE_PORTAL_CONFIGURATION_ID = 'bpc_test';
  process.env.NFSE_NACIONAL_ENVIRONMENT = 'homologacao';
  process.env.MAIL_DRIVER = 'memory';
  process.env.LOG_LEVEL = 'silent';
  await migrateDatabase();
  const db = getPool();
  const kind = 'invoice.payment_failed';
  const seed = (environment, source, event = 'evt_current') => db.query(`INSERT INTO billing_risk_cases
    (environment,kind,source_id,last_event_id,last_event_created) VALUES ($1,$2,$3,$4,123)`, [environment, kind, source, event]);
  await seed('homologacao', 'in_review'); await seed('producao', 'in_other_environment');
  await db.query(`INSERT INTO billing_refund_cases(environment,charge_id,currency,last_event_id,last_event_created)
    VALUES ('homologacao','ch_review','brl','evt_refund',123)`);

  const list = await listBillingCases('homologacao');
  assert.equal(list.readOnly, true); assert.equal(list.cases.length, 2); assert.equal(list.hasMore, false);
  assert(list.cases.every(row => row.environment === 'homologacao'));
  assert(list.cases.every(row => !('review_note' in row) && !('customer_id' in row)));
  assert.equal((await listBillingCases('homologacao', 'refund')).cases.length, 1);
  await assert.rejects(() => listBillingCases('production'));
  await assert.rejects(() => listBillingCases('homologacao', 'anything'));

  await assert.rejects(() => reviewBillingCase('producao', kind, 'in_review', 'evt_current', note));
  await assert.rejects(() => reviewBillingCase('homologacao', kind, 'in_review', 'evt_stale', note));
  for (const invalidNote of ['curta', 'x'.repeat(1001)])
    await assert.rejects(() => reviewBillingCase('homologacao', kind, 'in_review', 'evt_current', invalidNote));
  assert.equal((await db.query('SELECT count(*)::int AS n FROM billing_operation_audit')).rows[0].n, 0);

  const concurrent = await Promise.allSettled([1, 2].map(() => reviewBillingCase('homologacao', kind, 'in_review', 'evt_current', note)));
  assert.equal(concurrent.filter(result => result.status === 'fulfilled').length, 1, 'somente um operador confirma o mesmo evento');
  assert.equal(concurrent.filter(result => result.status === 'rejected').length, 1);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM billing_operation_audit WHERE action='review_billing_case'")).rows[0].n, 1);
  assert.equal((await listBillingCases('homologacao', kind)).cases.length, 0);
  assert.equal((await listBillingCases('producao', kind)).cases.length, 1);

  // Um evento posterior reabre a pendência; uma leitura antiga não pode encerrar o caso atual.
  await db.query(`UPDATE billing_risk_cases SET last_event_id='evt_new',review_status='pending',reviewed_at=NULL WHERE source_id='in_review'`);
  await assert.rejects(() => reviewBillingCase('homologacao', kind, 'in_review', 'evt_current', note));
  assert.equal((await listBillingCases('homologacao', kind)).cases[0].last_event_id, 'evt_new');
  await reviewBillingCase('homologacao', kind, 'in_review', 'evt_new', note);
  await reviewBillingCase('homologacao', 'refund', 'ch_review', 'evt_refund', note);
  await assert.rejects(() => reviewBillingCase('homologacao', 'refund', 'ch_review', 'evt_refund', note));
  const history = (await db.query("SELECT note FROM billing_operation_audit WHERE action='review_billing_case' AND source_id=$1", [`${kind}:in_review`])).rows.map(row => row.note);
  assert.equal(history.length, 2);
  assert(history.includes(`[event_id=evt_current] ${note}`), 'auditoria conserva o evento da primeira revisão após a reabertura');
  assert(history.includes(`[event_id=evt_new] ${note}`), 'auditoria distingue a nova ocorrência revisada');
  assert.equal((await db.query("SELECT note FROM billing_operation_audit WHERE action='review_refund' AND source_id='ch_review'")).rows[0].note,
    `[event_id=evt_refund] ${note}`);
  assert.equal((await db.query("SELECT review_note FROM billing_risk_cases WHERE source_id='in_review'")).rows[0].review_note, note,
    'nota operacional original permanece separada do identificador histórico');

  const fake = {
    accounts: { retrieve: async () => ({ id: 'acct_synthetic', country: 'BR', charges_enabled: true, payouts_enabled: true, details_submitted: true }) },
    paymentMethodConfigurations: { list: async () => ({ data: [{ id: 'pmc_test', active: true, livemode: false, pix: { available: true, display_preference: { value: 'on' } } }] }) },
    webhookEndpoints: { list: async function* () { yield { url: 'https://example.invalid/api/billing/webhook', status: 'enabled', enabled_events: [...REQUIRED_BILLING_EVENTS] }; } },
    prices: { retrieve: async id => ({ active: true, currency: 'brl', livemode: false, type: id === 'price_pass' ? 'one_time' : 'recurring', recurring: { interval: 'month', interval_count: 1 } }) },
    billingPortal: { configurations: { retrieve: async () => ({ active: true, livemode: false, features: {
      subscription_cancel: { enabled: true, mode: 'immediately' }, invoice_history: { enabled: true }, payment_method_update: { enabled: true }
    } }), list: async () => ({ data: [] }) } }
  };
  const check = await checkBilling(fake, 'https://example.invalid/api/billing/webhook');
  assert.equal(check.portal.active, true); assert.equal(check.portal.modeMatches, true);
  assert.equal(check.environment.modeMatches, true); assert(check.prices.every(price => price.valid));
  assert.deepEqual(check.webhook.missingEvents, []);
  assert.equal(JSON.stringify(check).includes('sensitive_marker'), false, 'diagnóstico não revela chave');
  process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
  const mismatch = await checkBilling(fake, 'https://example.invalid/api/billing/webhook');
  assert.equal(mismatch.environment.modeMatches, false); assert(mismatch.prices.every(price => !price.valid));
  delete process.env.STRIPE_PORTAL_CONFIGURATION_ID;
  assert.equal((await checkBilling(fake)).portal.found, false);

  // Fluxo de exceções fiscais: pré-emissão bloqueada por estorno, cancelamento na SEFIN, rejeição por prazo e substituição.
  const tax = { cnpj:'04252011000110',municipio:'2905701',municipioPrestacao:'2905701',serie:'40000',primeiroNumero:'1',
    opSimpNac:'3',regApTribSN:'1',regEspTrib:'0',cTribNac:'010701',descricao:'Teste',tribISSQN:'1',tpRetISSQN:'1',pTotTribSN:'6.00' };
  let cancelMode = 'ok';
  const sefin = createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET' && req.url?.endsWith('/eventos')) { res.statusCode = 404; return res.end(JSON.stringify({ erros: [{ Codigo: 'E404' }] })); }
      if (req.method === 'POST' && req.url?.endsWith('/eventos')) {
        if (cancelMode === 'reject') { res.statusCode = 400; return res.end(JSON.stringify({ erros: [{ Codigo: 'E_PRAZO', Descricao: 'Prazo expirado' }] })); }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const xml = gunzipSync(Buffer.from(body.pedidoRegistroEventoXmlGZipB64, 'base64')).toString('utf8');
        res.statusCode = 201;
        return res.end(JSON.stringify({ nProt: 'PROT_999', eventoXmlGZipB64: gzipSync(Buffer.from(xml)).toString('base64') }));
      }
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise(resolve => sefin.listen(0, '127.0.0.1', resolve));
  try {
    const port = sefin.address().port;
    Object.assign(process.env, {
      NFSE_NACIONAL_ENABLED: 'true', NFSE_NACIONAL_ENVIRONMENT: 'homologacao', NFSE_NACIONAL_ISSUER_ENABLED: 'true',
      NFSE_NACIONAL_CERT_PATH: 'tests/fixtures/nfse/test-cert.pem', NFSE_NACIONAL_KEY_PATH: 'tests/fixtures/nfse/test-key.pem',
      NFSE_NACIONAL_ALLOW_LOCAL_SIMULATION: 'true', NFSE_NACIONAL_BASE_URL: `http://127.0.0.1:${port}`,
      NFSE_NACIONAL_REQUIRE_ADDRESS: 'false', NFSE_NACIONAL_TAX_CONFIG: JSON.stringify(tax),
      NFSE_NACIONAL_ISSUE_ON: 'payment_confirmed', NFSE_NACIONAL_ACCOUNTING_REFERENCE: 'Orientação teste',
      NFSE_NACIONAL_CANCEL_ON_REFUND: 'auto',
    });
    const nowSec = Math.floor(Date.now() / 1000);
    await recordRefundEvent(db, { id: 'evt_full_ref', object: 'event', type: 'charge.refunded', created: nowSec, livemode: false,
      data: { object: { id: 'ch_full_ref', object: 'charge', payment_intent: 'pi_pre_cancel', currency: 'brl', amount: 8900, amount_refunded: 8900, refunded: true } } });
    const preId = randomUUID();
    await db.query(`INSERT INTO fiscal_invoices (id, source_id, reference, environment, amount_cents, currency, plan, provider, status, competence, issue_at, payment_intent_id)
      VALUES ($1, 'cs_pre_cancel', 'ref_pre_cancel', 'homologacao', 8900, 'brl', 'pass', 'national', 'pending', '2026-10-01', now(), 'pi_pre_cancel')`, [preId]);
    const authId = randomUUID(); const authKey = '2'.repeat(50);
    await db.query(`INSERT INTO fiscal_invoices (id, source_id, reference, environment, amount_cents, currency, plan, provider, status, access_key, number, competence, issue_at)
      VALUES ($1, 'in_auth_cancel', 'ref_auth_cancel', 'homologacao', 2990, 'brl', 'monthly', 'national', 'authorized', $2, '10', '2026-10-01', now())`, [authId, authKey]);
    await cancelFiscalInvoice(authId, '2', 'Cancelamento operacional por solicitação do cliente');
    const summary = await runFiscalInvoices();
    assert.equal(summary.cancelled, 2);
    assert.equal((await db.query('SELECT status, cancellation_code FROM fiscal_invoices WHERE id=$1', [preId])).rows[0].status, 'cancelled');
    const cancelledRow = (await db.query('SELECT status, cancellation_protocol, cancellation_xml FROM fiscal_invoices WHERE id=$1', [authId])).rows[0];
    assert.equal(cancelledRow.status, 'cancelled');
    assert.equal(cancelledRow.cancellation_protocol, 'PROT_999');
    assert.match(cancelledRow.cancellation_xml, /<e101101>/);

    const rejId = randomUUID(); const rejKey = '3'.repeat(50);
    await db.query(`INSERT INTO fiscal_invoices (id, source_id, reference, environment, amount_cents, currency, plan, provider, status, access_key, number, competence, issue_at)
      VALUES ($1, 'in_rej_cancel', 'ref_rej_cancel', 'homologacao', 2990, 'brl', 'monthly', 'national', 'authorized', $2, '11', '2026-10-01', now())`, [rejId, rejKey]);
    cancelMode = 'reject';
    await cancelFiscalInvoice(rejId, '1', 'Tentativa de cancelamento fora do prazo municipal');
    await runFiscalInvoices();
    const rejRow = (await db.query('SELECT status, error_code FROM fiscal_invoices WHERE id=$1', [rejId])).rows[0];
    assert.equal(rejRow.status, 'authorized');
    assert.equal(rejRow.error_code, 'FISCAL_CANCEL_REJECTED');

    const sub = await substituteFiscalInvoice(rejId, '99', 'Substituição por necessidade de ajuste cadastral');
    const subRow = (await db.query('SELECT substituted_access_key, status FROM fiscal_invoices WHERE id=$1', [sub.substituteId])).rows[0];
    assert.equal(subRow.substituted_access_key, rejKey);
    assert.equal(subRow.status, 'pending');
  } finally {
    sefin.closeAllConnections();
    await new Promise(resolve => sefin.close(resolve));
  }
  console.log('Operações: fila isolada, validação, concorrência, evento atual, auditoria e diagnóstico sanitizado passaram.');
} finally {
  await getPool().end().catch(() => {});
  if (created) await control.query(`DROP SCHEMA "${schema}" CASCADE`);
  await control.end();
}
