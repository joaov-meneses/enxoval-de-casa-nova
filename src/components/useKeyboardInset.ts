import { useEffect } from "react";

/* Acima disto a sobra é o teclado virtual, e não a barra de endereço encolhendo. */
const KEYBOARD_MIN = 120;

/**
 * Enquanto a janela do Nino está aberta no celular/tablet, grava em `--nino-keyboard-inset` quanto o teclado virtual
 * cobre do rodapé, para a gaveta subir junto. Direto no elemento raiz, sem setState. Sem visualViewport, nada muda.
 */
export function useKeyboardInset(active: boolean) {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    const mq = window.matchMedia("(max-width: 1023px)");
    const root = document.documentElement;
    const clear = () => {
      root.style.removeProperty("--nino-keyboard-inset");
      root.removeAttribute("data-nino-keyboard");
    };
    const update = () => {
      if (!mq.matches) return clear();
      const inset = Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop));
      root.style.setProperty("--nino-keyboard-inset", `${inset}px`);
      root.toggleAttribute("data-nino-keyboard", inset > KEYBOARD_MIN);
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    mq.addEventListener("change", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      mq.removeEventListener("change", update);
      clear();
    };
  }, [active]);
}
