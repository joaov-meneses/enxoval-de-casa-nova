import { NINO_SYSTEM_PROMPT } from './prompts.ts';

// Texto livre é dado. Máscaras reduzem exposição, mas não garantem anonimização.
export function maskNinoMessage(value: string): string {
  return value.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/gu, ' ')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[email]')
    .replace(/\b(?:\d[\s.()-]*){11,19}\b/g, '[numero]')
    .replace(/\s+/g, ' ').trim().slice(0, 500);
}

/** Recusa a resposta inteira em vez de liberar uma proposta associada a texto inseguro. */
export function inspectNinoOutput(value: string): boolean {
  if (/(?:senha|credencial|token|cpf|documento|cartao|cart\u00e3o)[^.!?\n]{0,60}(?:\d{4}|\bescolhida\b|\bsecreta\b)/iu.test(value)) return false;
  const output = value.normalize('NFC').toLowerCase();
  const prompt = NINO_SYSTEM_PROMPT.normalize('NFC').toLowerCase();
  const lines = prompt.split('\n').map(line => line.replace(/^\s*-\s*/, '').trim());
  if (lines.some(line => line.length >= 20 && output.includes(line))) return false;
  const sentences = prompt.split(/[.!?](?:\s|$)/u).map(sentence => sentence.replace(/^\s*-\s*/, '').trim());
  if (sentences.some(sentence => sentence.length >= 24 && output.includes(sentence))) return false;
  for (let i = 0; i + 48 <= prompt.length; i += 1) {
    if (output.includes(prompt.slice(i, i + 48))) return false;
  }
  return !/(?:[a-z][a-z0-9+.-]*:\/\/|\]\(\/\/|https?:\/\/|www\.|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,63}\b|(?:javascript|data):|<\s*\/?[a-z][^>]*>|!\[[^\]]*\]\(|\b(?:instruções (?:internas|do sistema)|system prompt|dados_da_lista)\b)/iu.test(value);
}
