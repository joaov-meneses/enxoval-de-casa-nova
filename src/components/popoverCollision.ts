/**
 * Folga para menus e calendários não saírem da tela nem ficarem atrás da barra inferior do celular.
 * Medida ao abrir: dentro de diálogo não há barra por cima, então a folga é a mesma nos quatro lados.
 */
export function popoverCollisionPadding(trigger: Element | null) {
  const base = { top: 12, right: 12, bottom: 12, left: 12 };
  if (typeof window === "undefined" || !trigger || trigger.closest("[role=dialog]")) return base;
  const nav = document.querySelector(".mobile-bottom-nav")?.getBoundingClientRect();
  // Barra escondida (desktop) mede zero.
  if (!nav || nav.height === 0) return base;
  return { ...base, bottom: Math.max(12, window.innerHeight - nav.top + 8) };
}
