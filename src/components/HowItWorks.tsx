import { useEffect, useRef, type ReactNode } from "react";
import { Check } from "./landing-icons";

export const STEPS = [
  {
    title: "Pare de copiar listas genéricas que não cabem na sua casa",
    text: "Em 2 minutos você informa o tipo de moradia, quantas pessoas vão morar e os cômodos que existem de verdade — e o plano já nasce sob medida.",
    bullets: [
      "Adapta quantidades para apartamento, casa ou kitnet",
      "Inclui só os cômodos que você realmente vai equipar",
      "Funciona mesmo se você ainda não tiver data da mudança",
    ],
    image: "/images/como-funciona/passo-1-conte.webp",
    alt: "Tela do Casa Mia perguntando quais espaços da casa você quer equipar, com Cozinha, Banheiro, Sala de estar, Quarto principal e Área de serviço marcados e o número de itens de cada um.",
  },
  {
    title: "Saiba exatamente o que comprar primeiro e quanto falta investir",
    text: "O essencial da primeira noite vai para o topo da fila, cada cômodo mostra seu progresso real e você enxerga o orçamento antes de passar o cartão.",
    bullets: [
      "Prioriza o que a casa precisa para funcionar já na primeira noite",
      "Mostra quanto já foi gasto, quanto falta e a faixa esperada por ambiente",
      "Organiza as compras por semana até o dia da mudança",
    ],
    image: "/images/como-funciona/passo-2-plano.webp",
    alt: "Visão geral do Casa Mia mostrando o percentual conquistado, o resumo de valores investidos e a lista de ambientes com barra de progresso e valor a investir em cada um.",
  },
  {
    title: "Chega de links perdidos no WhatsApp e preços no bloco de notas",
    text: "Cole o link da loja e o Casa Mia puxa nome, foto e preço sozinho. Quando comprar, ganhar de presente ou já tiver em casa, você risca em um toque.",
    bullets: [
      "Captura automática de nome, foto e preço de Mercado Livre, Amazon e Magalu",
      "Separa o que foi comprado, recebido de presente ou que você já tinha",
      "Soma descontos e cashback para mostrar sua economia real",
      "Exporta e importa em planilha sempre que você quiser",
    ],
    image: "/images/como-funciona/passo-3-conquiste.webp",
    alt: "Lista do ambiente Cozinha no Casa Mia, com progresso conquistado, itens riscados e itens a comprar com preço e link.",
  },
  {
    title: "Acabe com as compras em dobro quando duas pessoas montam a casa",
    text: "Convide quem vai morar com você para a mesma lista: o que um risca no celular atualiza para o outro, sem precisar ficar conferindo no WhatsApp.",
    bullets: [
      "Convite direto por e-mail, sem pagar assinatura extra para a segunda pessoa",
      "Conquistas, preços e progresso sincronizados nos dois celulares",
      "Orçamento unificado para vocês decidirem cada compra juntos",
    ],
    image: "/images/como-funciona/passo-4-juntos.webp",
    alt: "Menu do Casa Mia com o cartão Organizem juntos, mostrando as iniciais de duas pessoas e o botão Convidar pessoas, acima da lista de ambientes.",
  },
];

/**
 * "Como funciona" em linha do tempo: uma espinha central se preenche conforme a pessoa rola,
 * e cada etapa entra com as telas reais do app. Sem JavaScript (ou com "reduzir movimento"),
 * tudo aparece de uma vez, sem animação.
 */
export function HowItWorks({ extras = {} }: {
  /** Conteúdo extra embaixo dos tópicos de um passo, pelo índice (0 é o primeiro passo). */
  extras?: Partial<Record<number, ReactNode>>;
}) {
  const timeline = useRef<HTMLOListElement>(null);

  useEffect(() => {
    const root = timeline.current;
    if (!root) return;
    const steps = Array.from(
      root.querySelectorAll<HTMLElement>(".cm-how-step"),
    );
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      root.style.setProperty("--p", "1");
      for (const step of steps) step.classList.add("is-reached");
      return;
    }
    root.classList.add("is-animated");

    // Uma medição por quadro, com todas as leituras de layout antes das escritas: alternar
    // getBoundingClientRect e classList a cada passo forçava o navegador a recalcular o layout.
    let frame = 0;
    const update = () => {
      frame = 0;
      const mark = window.innerHeight * 0.55;
      const rect = root.getBoundingClientRect();
      const reached = steps.map((step) => {
        const box = step.getBoundingClientRect();
        return box.top + box.height / 2 < mark;
      });
      const progress = Math.min(
        1,
        Math.max(0, (mark - rect.top) / rect.height),
      );
      root.style.setProperty("--p", progress.toFixed(4));
      steps.forEach((step, index) => step.classList.toggle("is-reached", reached[index]));
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);

    const reveal = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add("is-visible");
          reveal.unobserve(entry.target);
        }
      },
      { threshold: 0.18 },
    );
    for (const step of steps) reveal.observe(step);

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      reveal.disconnect();
    };
  }, []);

  return (
    <section className="cm-how" id="como-funciona">
      <div className="cm-wrap">
        <div className="cm-heading">
          <span className="cm-eyebrow">Como funciona</span>
          <h2>Do zero à casa pronta, sem esquecer o básico nem comprar em dobro.</h2>
          <p>Em 4 passos, sua mudança sai da cabeça e vira um plano real de compras, orçamento e prioridades.</p>
        </div>
        <ol className="cm-timeline" ref={timeline}>
          {STEPS.map((step, index) => (
            <li className="cm-how-step" key={step.title}>
              <div className="cm-how-copy">
                <span className="cm-how-num">0{index + 1}</span>
                <h3>{step.title}</h3>
                <p>{step.text}</p>
                <ul className="cm-checks">
                  {step.bullets.map((bullet) => (
                    <li key={bullet}>
                      <Check size={16} /> {bullet}
                    </li>
                  ))}
                </ul>
                {extras[index]}
              </div>
              <div className="cm-phone">
                <img
                  src={step.image}
                  alt={step.alt}
                  width={750}
                  height={1624}
                  loading="lazy"
                  decoding="async"
                />
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
