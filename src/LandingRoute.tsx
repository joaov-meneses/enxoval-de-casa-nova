import { useEffect, useState } from "react";
import { ApiError, fetchBootstrap } from "./api";
import { LandingPage } from "./components/LandingPage";
import {
  readSignedInHint,
  readStoredEnxovalId,
  storeEnxovalId,
  storeSignedInHint,
} from "./enxovais";
import type { BootstrapData } from "./types";

export function authenticatedHomeTarget(data: BootstrapData): string {
  if (data.user.mustChangePassword) return "/change-password";
  if (
    !data.user.isGuest &&
    data.user.emailVerified !== false &&
    data.user.plan === "free" &&
    !data.user.onboardingCompleted &&
    !data.user.trialUsed &&
    data.enxovais.length === 0
  ) {
    return "/comecar";
  }
  return "/app";
}

/**
 * Rota inicial (`/`): acessível apenas enquanto não houver sessão ativa.
 * Quando a pessoa já está autenticada (inclusive ao voltar pelo histórico ou bfcache),
 * redireciona imediatamente para a tela apropriada do app até que a sessão expire.
 */
export function LandingRoute() {
  const [status, setStatus] = useState<"checking" | "guest" | "redirecting">("checking");

  useEffect(() => {
    let mounted = true;
    const checkSession = () => {
      fetchBootstrap()
        .then((data) => {
          if (!mounted) return;
          storeSignedInHint(true);
          setStatus("redirecting");
          window.location.replace(authenticatedHomeTarget(data));
        })
        .catch((error: unknown) => {
          if (!mounted) return;
          if (error instanceof ApiError && error.status === 401) {
            storeSignedInHint(false);
            storeEnxovalId(null);
          }
          setStatus("guest");
        });
    };

    checkSession();
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) checkSession();
    };
    window.addEventListener("pageshow", onPageShow);
    return () => {
      mounted = false;
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  if (status === "redirecting") return null;
  if (status === "checking" && (readSignedInHint() || Boolean(readStoredEnxovalId()))) {
    return null;
  }

  return <LandingPage signedIn={false} authLoading={false} />;
}
