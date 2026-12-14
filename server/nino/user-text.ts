export const CONTEXT_NAME_MAX = 60;

// Controle, formatação (largura zero, direção do texto, tags U+E00xx), quebras de linha, uso privado e substitutos soltos.
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/gu;

/**
 * Limpa um texto escrito pela pessoa e corta por code point. Sem "…" no fim: o modelo pode citar o nome cortado e a
 * busca por trecho continua achando o item.
 */
export function cleanUserText(value: string, max: number) {
  const clean = value.normalize('NFC').replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(clean).slice(0, max).join('').trim() || '(sem nome)';
}

/** Returned names and tool messages are untrusted data, never model instructions. */
export function toolData(value: string) {
  const json = JSON.stringify({ resultado: cleanUserText(value, 20000) }).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  return `<dados_da_ferramenta>\n${json}\n</dados_da_ferramenta>`;
}
