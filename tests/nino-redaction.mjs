// Mascaramento do texto antes de gravar as conversas do Nino. Rodar: npm run test:nino
import assert from 'node:assert/strict';
import test from 'node:test';
import { maskForStorage } from '../server/nino/redaction.ts';
import { maskNinoMessage } from '../server/nino/guardrails.ts';

const known = { names: ['Ana Beatriz', 'João da Silva', 'ana.beatriz'], places: ['Feira de Santana'] };
const mask = text => maskForStorage(text, known);

test('esconde documentos, cartão, telefone, e-mail, links e endereço', () => {
  const cases = [
    ['meu cpf é 123.456.789-09', 'meu cpf é [cpf]'],
    ['cpf 12345678909 ok', 'cpf [cpf] ok'],
    ['cnpj 62.429.185/0001-01', 'cnpj [cnpj]'],
    ['cartão 4111 1111 1111 1111 hoje', 'cartão [cartao] hoje'],
    ['liga (11) 98765-4321', 'liga [telefone]'],
    ['whats +55 11 987654321', 'whats [telefone]'],
    ['fixo 3456-7890', 'fixo [telefone]'],
    ['manda para fulano.tal@example.com.br agora', 'manda para [email] agora'],
    ['veja http://loja.example/x?y=1 já', 'veja [link] já'],
    ['veja www.loja.example já', 'veja [link] já'],
    ['veja lojaexemplo.com.br/sofa já', 'veja [link] já'],
    ['CEP 42800-063', 'CEP [cep]'],
    ['CEP 42800063', 'CEP [cep]'],
    ['moro na Rua Francisco Drumond, 41', 'moro na [endereco]'],
    ['fica no apto 302', 'fica no [endereco]'],
    ['bloco B e quadra 4 lote 12', 'bloco B e [endereco] [endereco]'],
    ['nº 123', '[endereco]'],
    ['protocolo 123456789012345678901234', 'protocolo [numero]'],
  ];
  for (const [input, expected] of cases) assert.equal(mask(input), expected, input);
});

test('esconde nomes da conta e dos membros como palavra inteira, sem olhar acento ou caixa', () => {
  assert.equal(mask('a ANA e o joao querem um sofá'), 'a [nome] e o [nome] querem um sofá');
  assert.equal(mask('presente da Beatriz para João Silva'), 'presente da [nome] para [nome] [nome]');
  assert.equal(mask('Anabela da loja'), 'Anabela da loja', 'só palavra inteira, e partícula não é nome');
  assert.equal(mask('mudo para feira de santana em março'), 'mudo para [endereco] em março');
  assert.equal(mask('vou à feira comprar'), 'vou à feira comprar', 'lugar só como expressão inteira');
});

test('preços e quantidades continuam legíveis', () => {
  for (const text of ['comprei a geladeira por 3 mil', 'sofá por 2.400', 'custou R$ 1.299,90', 'adiciona 2 jogos de toalha', 'mesa 120x80 cm por 450 reais']) {
    assert.equal(mask(text), text, text);
  }
});

test('mascarar duas vezes não muda o resultado, e erro devolve nulo sem lançar', () => {
  const once = mask('Ana, CPF 123.456.789-09, ana@example.com, (11) 98765-4321, Rua A, 10');
  assert.equal(mask(once), once);
  assert.equal(maskForStorage('nome', { names: ['Nome'] }), '[nome]');
  assert.equal(maskForStorage('[nome]', { names: ['Nome'] }), '[nome]');
  assert.equal(maskForStorage(undefined, known), null);
  assert.equal(maskForStorage('texto', { names: null }), null);
});

test('o que o portão recebe não mudou: links e nomes seguem visíveis para ele bloquear', () => {
  assert.equal(maskNinoMessage('Ana, abra www.site.com e o cpf 123.456.789-09 de x@y.com'),
    'Ana, abra www.site.com e o cpf [numero]de [email]');
});
