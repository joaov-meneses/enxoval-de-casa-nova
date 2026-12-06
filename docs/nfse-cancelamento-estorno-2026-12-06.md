# NFS-e Nacional: cancelamento, bloqueio por estorno e substituição (06/12/2026)

## O que mudou
- **Schema fiscal (`server/fiscal/schema.ts`)**:
  - Novo status `cancelling` em `fiscal_invoices` e colunas `payment_intent_id`, `cancel_requested_at`, `cancelled_at`, `cancellation_code`, `cancellation_reason`, `cancellation_protocol`, `cancellation_xml`, `cancellation_payload`, `substituted_access_key` e `substituted_by_invoice_id`.
  - `billing_refund_cases` passa a registrar `charge_amount_cents`, `amount_refunded_cents`, `fully_refunded` e `refund_status`.
  - `billing_operation_audit` inclui as ações `cancel_fiscal` e `substitute_fiscal`.
- **XML e assinatura (`server/fiscal/dps.ts`)**:
  - Extração de `signFiscalXml` compartilhado.
  - Novo `buildCancellationPayload` gerando `pedRegEvento` (`e101101`, `PRE...101101001`) assinado em XMLDSig e compactado em gzip/base64.
  - Suporte opcional ao grupo `subst` (`chSubstda`, `cMotivo`, `xMotivo`) em `buildFiscalPayload`, validado contra o XSD oficial `DPS_v1.01.xsd`.
- **Provider SEFIN (`server/fiscal/provider.ts`)**:
  - `cancelNationalInvoice`, `queryNationalCancellation` e `parseNationalCancellation` usando mTLS em `/nfse/{chaveAcesso}/eventos`, com proteção contra XXE e verificação da chave de acesso.
  - Política configurável `NFSE_NACIONAL_CANCEL_ON_REFUND` (`manual` por padrão, ou `auto` para cancelar após estorno integral).
- **Orquestração e operação (`server/fiscal/service.ts`, `server/billingOperations.ts`, `server/workers/billingOperations.ts`)**:
  - Trava pré-emissão em `runFiscalInvoices`: notas ainda não transmitidas com estorno integral ou contestação ativa são canceladas localmente (`pre_issue`) antes de reservar DPS ou chamar a SEFIN.
  - Processamento da fila `cancelling` com persistência do payload assinado para retentativas idempotentes; rejeições definitivas da SEFIN (ex.: prazo municipal expirado) mantêm a nota em `authorized` com `error_code = 'FISCAL_CANCEL_REJECTED'` para tratamento contábil.
  - Novos comandos operacionais: `cancel-fiscal` e `substitute-fiscal` em `npm run billing:ops`.
- **API e interface (`server/fiscal/routes.ts`, `src/api.ts`, `src/components/FiscalBillingSection.tsx`)**:
  - Novo endpoint autenticado `GET /api/billing/fiscal/:id/cancel-xml` (`Cache-Control: no-store`).
  - Exibição do status **Em cancelamento**, data de cancelamento e link para baixar o XML do evento de cancelamento.

## Como validar
- `npm run lint`
- `npm run build`
- `npm run test:fiscal-provider`
- `node --import tsx tests/billing-operations-db.mjs` (com PostgreSQL local ativo via `npm run db:up`)

## Estado
Implementado e validado localmente com testes automatizados usando mocks HTTP/mTLS e PostgreSQL em schema descartável. A transmissão real de cancelamento/substituição na SEFIN Nacional continua sujeita ao certificado ICP-Brasil A1 e à homologação em produção restrita já listados em `docs/implementacoes-futuras.md`.
