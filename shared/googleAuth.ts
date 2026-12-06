/**
 * Constantes e contratos compartilhados para autenticação com o Google.
 * Os códigos de erro e aviso viajam na URL apenas como identificadores fixos (sem texto livre ou dado pessoal).
 */

export const GOOGLE_AUTH_ERROR_MESSAGES = {
  cancelled: 'Você cancelou a entrada com o Google. Se preferir, entre com e-mail e senha abaixo.',
  oauth_expired: 'Esta tentativa de entrar com o Google expirou. Tente novamente.',
  oauth_failed: 'Não foi possível concluir a entrada com o Google agora. Tente novamente em instantes.',
  oauth_unavailable: 'A entrada com o Google não está disponível neste momento.',
  unverified_email: 'O e-mail da sua conta Google ainda não foi confirmado pelo Google. Confirme lá primeiro ou use e-mail e senha.',
  account_inactive: 'Esta conta está inativa. Entre em contato com o suporte.',
  account_blocked:
    'O acesso ao Casa Mia foi bloqueado para esta conta ou conexão. Se você acha que é um engano, responda a qualquer e-mail do Casa Mia pedindo uma revisão.',
  auth_temporarily_blocked: 'Muitas tentativas a partir desta rede. Aguarde um pouco e tente novamente.',
  temp_password_expired: 'Sua senha temporária expirou. Solicite uma nova ao suporte.',
  google_already_linked: 'Esta conta Google já está conectada a outra conta do Casa Mia.',
  google_slot_taken: 'Sua conta do Casa Mia já está conectada a outra conta Google. Desconecte a atual no perfil antes de trocar.',
  session_mismatch: 'Sua sessão mudou durante a conexão com o Google. Entre na conta certa e tente novamente.',
  invite_invalid: 'Este convite expirou ou já foi usado. Peça um novo convite a quem convidou você.',
  invite_email_mismatch: 'Use a conta Google do e-mail convidado para aceitar este convite.',
} as const;

export type GoogleAuthErrorCode = keyof typeof GOOGLE_AUTH_ERROR_MESSAGES;

export function isGoogleAuthErrorCode(value: unknown): value is GoogleAuthErrorCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(GOOGLE_AUTH_ERROR_MESSAGES, value);
}

export const GOOGLE_AUTH_NOTICE_MESSAGES = {
  google_linked: 'Conta Google conectada com sucesso.',
} as const;

export type GoogleAuthNoticeCode = keyof typeof GOOGLE_AUTH_NOTICE_MESSAGES;

export function isGoogleAuthNoticeCode(value: unknown): value is GoogleAuthNoticeCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(GOOGLE_AUTH_NOTICE_MESSAGES, value);
}

export type GoogleAuthMode = 'login' | 'register' | 'link' | 'invite';

export type GoogleAuthReturnEvent = 'google_signup' | 'google_login' | 'google_invite';

export function isGoogleAuthReturnEvent(value: unknown): value is GoogleAuthReturnEvent {
  return value === 'google_signup' || value === 'google_login' || value === 'google_invite';
}
