// Mascaramento do texto ANTES de gravar em nino_conversations. É diferente de `maskNinoMessage` (guardrails.ts), que
// prepara o que o portão de segurança lê: lá, esconder links e nomes apagaria os sinais que ele precisa para bloquear.
// Reduz a exposição, mas não garante anonimato.

export interface KnownTerms {
  /** Nomes da conta e dos membros: cada parte com 3 letras ou mais é escondida. */
  names: string[];
  /** Lugares conhecidos (cidade): escondidos só como expressão inteira. */
  places?: string[];
}

const PARTICLES = new Set(['de', 'da', 'do', 'das', 'dos']);
const TLDS = 'com|br|net|org|io|app|me|co|info|biz|shop|store|online|site|xyz|dev|gov|edu|tv|link|ly|gl|be';
const BEFORE = '(?<![\\p{L}\\p{N}])';
const AFTER = '(?![\\p{L}\\p{N}])';
const word = (source: string) => new RegExp(`${BEFORE}${source}`, 'giu');

// A ordem importa: o mais específico vem antes (URL e e-mail antes de números; CPF antes de telefone).
const PATTERNS: [RegExp, string][] = [
  [/(?<![\p{L}\p{N}@])[a-z][a-z0-9+.-]*:\/\/\S+/giu, '[link]'],
  [word('www\\.\\S+'), '[link]'],
  // Domínio solto (loja.com.br/x). O que vem antes ou depois de "@" é e-mail e fica para a regra seguinte.
  [new RegExp(`(?<![\\p{L}\\p{N}@._+-])(?![\\p{L}\\p{N}._+-]*@)(?:[\\p{L}\\p{N}-]+\\.)+(?:${TLDS})${AFTER}(?:/\\S*)?`, 'giu'), '[link]'],
  [/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/giu, '[email]'],
  [/(?<!\d)\d{3}[.\s]?\d{3}[.\s]?\d{3}[-.\s]?\d{2}(?!\d)/g, '[cpf]'],
  [/(?<!\d)\d{2}[.\s]?\d{3}[.\s]?\d{3}[/\s]?\d{4}[-\s]?\d{2}(?!\d)/g, '[cnpj]'],
  // Com "+55" é telefone: sem esta regra, os 13 dígitos cairiam na de cartão.
  [/\+\s?55[\s.-]?\(?\d{2}\)?[\s.-]?(?:9[\s.]?)?\d{4}[\s.-]?\d{4}(?!\d)/g, '[telefone]'],
  [/(?<!\d)\d(?:[ .-]?\d){12,18}(?!\d)/g, '[cartao]'],
  // Com +55 ou DDD, o separador é opcional; sem DDD, o fixo precisa do separador (senão parece CEP).
  [/(?<![\p{L}\p{N}])(?:(?:\+?55[\s.-]?)?(?:\(\d{2}\)|\d{2})[\s.-]?(?:9[\s.]?\d{4}|[2-8]\d{3})[\s.-]?\d{4}|9\d{4}[\s.-]?\d{4}|[2-9]\d{3}[\s-]\d{4})(?!\d)/gu, '[telefone]'],
  [/(?<!\d)\d{2}\.?\d{3}-?\d{3}(?!\d)/g, '[cep]'],
  [word('(?:rua|r\\.|avenida|av\\.?|travessa|alameda|estrada|rodovia|praça|praca)\\s+[^,;!?\\n\\[\\]]{1,60}?,?\\s*(?:(?:n[º°]|número|numero|n\\.)\\s*)?\\d{1,5}(?![\\p{L}\\p{N}])'), '[endereco]'],
  [word(`(?:apartamento|apto\\.?|ap\\.?|bloco|bl\\.?|quadra|qd\\.?|n[º°]\\.?|número|numero)\\s*\\d{1,5}[a-z]?${AFTER}`), '[endereco]'],
  // "casa 3 quartos" e "lote 2 de toalhas" são pedidos comuns, não endereço.
  [word(`(?:casa|lote)\\s*\\d{1,5}[a-z]?${AFTER}(?!\\s+(?:de|quartos?|camas?|banheiros?|c[oô]modos|pessoas|moradores)(?![\\p{L}]))`), '[endereco]'],
  [/(?<!\d)\d(?:[\s.()/-]*\d){10,}(?!\d)/g, '[numero]']
];

const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Palavras do texto; os marcadores já colocados ([cpf], [nome]...) passam inteiros. */
const TOKEN = /\[[a-z]+\]|[\p{L}\p{M}]+/gu;
const words = (value: string) => (value.match(/[\p{L}\p{M}]+/gu) ?? []).map(fold);

function maskPlaces(text: string, places: string[]) {
  let output = text;
  for (const place of places) {
    const wanted = words(place);
    if (wanted.join('').length < 3) continue;
    const tokens = [...output.matchAll(TOKEN)];
    for (let index = tokens.length - wanted.length; index >= 0; index -= 1) {
      if (!wanted.every((part, offset) => fold(tokens[index + offset][0]) === part)) continue;
      const last = tokens[index + wanted.length - 1];
      output = `${output.slice(0, tokens[index].index)}[endereco]${output.slice(last.index + last[0].length)}`;
      index -= wanted.length - 1;
    }
  }
  return output;
}

/** Devolve o texto mascarado, ou `null` se algo der errado: nulo significa não gravar texto. Nunca lança. */
export function maskForStorage(text: string, known: KnownTerms): string | null {
  try {
    let output = text.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/gu, ' ');
    for (const [pattern, marker] of PATTERNS) output = output.replace(pattern, marker);
    const names = new Set(known.names.flatMap(words).filter(part => part.length >= 3 && !PARTICLES.has(part)));
    output = maskPlaces(output, known.places ?? []);
    output = output.replace(TOKEN, token => (token.startsWith('[') || !names.has(fold(token)) ? token : '[nome]'));
    return output.replace(/\s+/g, ' ').trim();
  } catch {
    return null;
  }
}
