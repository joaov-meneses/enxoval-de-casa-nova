import { captureOnce, identifyAnalytics } from '../analytics';
import type { AuthUser } from '../types';
import { isGoogleAuthReturnEvent } from '../../shared/googleAuth';

/**
 * Lê e limpa o marcador `?auth=google_signup|google_login|google_invite` após o retorno do callback OAuth,
 * identificando o usuário e registrando o evento uma única vez sem deixar parâmetros na barra de endereço.
 */
export function consumeAuthReturn(user: AuthUser) {
  const params = new URLSearchParams(window.location.search);
  const auth = params.get('auth');
  if (!isGoogleAuthReturnEvent(auth)) return;

  params.delete('auth');
  const nextUrl = `${window.location.pathname}${params.size ? `?${params}` : ''}${window.location.hash}`;
  window.history.replaceState(window.history.state, '', nextUrl);

  identifyAnalytics(user);
  if (auth === 'google_signup') {
    captureOnce(`google_auth:${user.id}:signup`, 'signup_success', { method: 'google' });
  } else if (auth === 'google_invite') {
    captureOnce(`google_auth:${user.id}:invite`, 'invitation_accepted');
    captureOnce(`google_auth:${user.id}:login`, 'login_success', { method: 'google' });
  } else {
    captureOnce(`google_auth:${user.id}:login`, 'login_success', { method: 'google' });
  }
}
