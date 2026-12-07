import { Card } from "@/src/components/ui/card";
import { Badge } from "@/src/components/ui/badge";
import { Accordion } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  BedDouble,
  Bath,
  Check,
  ChevronDown,
  Coffee,
  Home,
  Menu,
  ShieldCheck,
  Sofa,
  WashingMachine,
  X,
} from "./landing-icons";
import { Brand } from "./Brand";
import { HowItWorks } from "./HowItWorks";
import { Nino } from "./Nino";
import { PAID_PLAN_OFFERS, PASS_MONTHS } from "../plans";
import type { PaidPlanId } from "../api";
import { trackLandingCta } from '../analytics';
import { consentRequired, openConsentPreferences } from '../analytics/consent';
import { PLAN_URL_VALUE } from '../planChoice';

const FAQS = [
  [
    "Preciso ter a casa pronta para começar?",
    "De jeito nenhum. Toda casa começa com um primeiro passo: pode ser só a ideia de se mudar. Você cria a lista, vai conquistando um item de cada vez e ajusta tudo quando a vida mudar.",
  ],
  [
    "Como funciona o teste de 2 dias?",
    "O teste é do plano Mensal. Você cadastra o cartão e tem 48 horas completas de acesso a tudo, sem cobrança. A gente avisa por e-mail 24 horas antes; se cancelar no app antes do fim, nada é cobrado. Se continuar, a mensalidade passa a ser cobrada todo mês no cartão.",
  ],
  [
    "Posso montar a lista com outra pessoa?",
    "Pode, e é muito mais gostoso assim. Quem mora com você entra pelo e-mail e usa a mesma lista pela sua assinatura, sem pagar nada. O que um risca, o outro vê ao abrir o app. Se a sua assinatura terminar, o acesso dessa pessoa pausa junto com o seu.",
  ],
  [
    "O que é o Chá de Casa Nova?",
    "É uma página pública da sua lista, disponível nos planos pagos. Você escolhe os itens e compartilha o convite. Seus convidados podem reservar um presente, mandar um Pix direto para você e deixar um recado de carinho, sem precisar de cadastro.",
  ],
  [
    "Funciona no celular e no computador?",
    "Sim. O Casa Mia se ajusta à tela e fica à mão na loja ou no sofá. No celular, você ainda pode adicionar um atalho à tela inicial pelo navegador.",
  ],
  [
    "Passe ou Mensal: qual escolho?",
    "O Passe da Casa Nova é para quem vai montar a casa ao longo dos meses: R$ 99 de uma vez, 12 meses de acesso e nenhuma renovação, o mesmo que 3 meses do Mensal. O Mensal serve para a reta final da mudança ou para experimentar antes: 2 dias grátis com cartão e depois R$ 29,90 por mês, até você cancelar. Quando os 12 meses do Passe acabam, o acesso termina sem cobrança e a sua conta continua guardada.",
  ],
];

type Plan = {
  id: PaidPlanId;
  name: string;
  price: string;
  per: string;
  billing: string;
  badge?: string;
  featured?: boolean;
  cta: string;
};

/** O que os dois planos liberam: a lista aparece uma vez, abaixo dos cartões. */
const PAID_FEATURES = [
  "Cômodos e itens ilimitados",
  "Lista a dois, com quem mora com você",
  "Sugestões do Nino para cada cômodo",
  "Página do Chá de Casa Nova",
  "Importar e exportar em Excel e CSV",
];

const passOffer = PAID_PLAN_OFFERS.find((offer) => offer.id === "pass");

const PLANS: Plan[] = PAID_PLAN_OFFERS.map((offer) => ({
  ...offer,
  billing: offer.id === "pass"
    ? offer.billing
    : `2 dias grátis com cartão; depois, ${offer.price.replace(" ", " ")} por mês até você cancelar.`,
  cta: offer.id === "pass" ? "Escolher o Passe" : "Começar teste de 2 dias",
}));

type MoveHorizon = "fast" | "mid" | "open";

const MOVE_HORIZONS: Array<{ id: MoveHorizon; label: string; recommended: PaidPlanId; message: string }> = [
  {
    id: "fast",
    label: "Até 2 meses",
    recommended: "monthly",
    message: "Para reta final até 2 meses, o Mensal (R$ 29,90/mês) sai mais em conta.",
  },
  {
    id: "mid",
    label: "3 a 12 meses",
    recommended: "pass",
    message: "Para 3 a 12 meses, o Passe (R$ 99 único) custa o mesmo que 3 meses e economiza até R$ 259.",
  },
  {
    id: "open",
    label: "Sem data",
    recommended: "pass",
    message: "Sem data definida, o Passe te dá 12 meses tranquilos sem fatura recorrente.",
  },
];
const HERO_BENEFITS = [
  "Quantidades na medida da casa",
  "Aviso de itens repetidos",
];

/** Exemplo ilustrativo do progresso por cômodo (não são dados de ninguém). */
const ROOM_PROGRESS = [
  { icon: Coffee, name: "Cozinha", done: 9, total: 14 },
  { icon: BedDouble, name: "Quarto", done: 6, total: 8 },
  { icon: Bath, name: "Banheiro", done: 7, total: 7 },
  { icon: Sofa, name: "Sala", done: 2, total: 9 },
  { icon: WashingMachine, name: "Lavanderia", done: 1, total: 6 },
];

/** Dores das personas do manual de marca, lado a lado com o que o Casa Mia faz. */
const CALM_PAIRS = [
  ["Esquecer o abridor de lata e só perceber na hora de usar", "O essencial do Primeiro Dia vem no começo da lista"],
  ["Comprar em dobro por insegurança", "Aviso gentil quando um item pode ser repetido"],
  ["Planilha que ninguém mais atualiza", "Uma lista só, que você e quem mora com você editam juntos"],
];

const NINO_SUGGESTIONS = [
  { label: "Próximo item da Cozinha", title: "Panela de pressão", note: "Essencial do Primeiro Dia" },
  { label: "Um aviso amigo", title: "Torradeira", note: "Você já tem airfryer e forno elétrico. Dá para deixar para depois." },
];

/** Dentro do passo 02 do "Como funciona": o progresso de cada cômodo, no estilo do app. */
function RoomProgress() {
  return (
    <figure className="cm-rooms-example">
      <figcaption>Exemplo: cada cômodo com o próprio progresso</figcaption>
      <ul className="cm-rooms-progress">
        {ROOM_PROGRESS.map((room) => {
          const complete = room.done === room.total;
          return (
            <li key={room.name} className={complete ? "is-complete" : undefined}>
              <span className="cm-card-icon"><room.icon size={22} strokeWidth={1.7} aria-hidden="true" /></span>
              <div>
                <strong>{room.name}</strong>
                <small>{room.done} de {room.total} itens{complete ? " · Completo" : ""}</small>
                <span
                  className="cm-progress-bar"
                  role="img"
                  aria-label={`${room.name}: ${room.done} de ${room.total} itens conquistados`}
                >
                  <span style={{ width: `${Math.round((room.done / room.total) * 100)}%` }} />
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </figure>
  );
}

/**
 * Os espaços que a frase do hero percorre, na ordem em que aparecem. São só quatro de propósito:
 * três trocas de 1,5 s somam 4,5 s, abaixo dos 5 s de movimento automático que o DESIGN.md e a
 * WCAG 2.2.2 aceitam sem um botão de pausa. A frase para no último.
 */
const PLACES = [
  "o primeiro lar",
  "a sua kitnet",
  "o seu apartamento",
  "o lar de vocês dois",
];
const PLACE_INTERVAL_MS = 1500;

/**
 * "Para quem está montando …" com o final trocando a cada 1,5 s até o último lugar. Para quem
 * usa leitor de tela, fica uma frase fixa (a animação é decorativa). Pausa ao passar o mouse e
 * não gira para quem prefere menos movimento.
 */
function RotatingPlace() {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const finished = index === PLACES.length - 1;
  useEffect(() => {
    if (paused || finished || window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      return;
    const timer = window.setTimeout(() => setIndex((current) => current + 1), PLACE_INTERVAL_MS);
    return () => window.clearTimeout(timer);
  }, [paused, finished, index]);
  return (
    <span
      className="cm-eyebrow cm-rotator"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <span className="sr-only">Para quem está montando {PLACES[PLACES.length - 1]}</span>
      <span aria-hidden="true">
        Para quem está montando{" "}
        <span className="cm-rotator-window">
          <span key={index} className="cm-rotator-word">
            {PLACES[index]}
          </span>
        </span>
      </span>
    </span>
  );
}

/** Prévia real da tela principal do app (Meu Lar) com dados ilustrativos. */
function AppMock() {
  return (
    <div className="cm-mock cm-mock-shot">
      <img
        src="/images/como-funciona/passo-2-plano.webp"
        alt="Tela principal Meu Lar do Casa Mia mostrando 43% conquistado, valores investidos, ambientes e a barra de navegação inferior."
        width={750}
        height={1624}
        fetchPriority="high"
        decoding="async"
      />
    </div>
  );
}

export function LandingPage({ signedIn, authLoading = false }: { signedIn: boolean; authLoading?: boolean }) {
  const [menuOpen, setMenuOpen] = useState(false);
  // No topo o menu fica sem fundo; ao rolar, vira a barra de vidro.
  const [scrolled, setScrolled] = useState(false);
  const [moveHorizon, setMoveHorizon] = useState<MoveHorizon>("mid");
  const activeHorizon = MOVE_HORIZONS.find((h) => h.id === moveHorizon) ?? MOVE_HORIZONS[1];
  const orderedPlans = [...PLANS].sort((a, b) => (a.id === activeHorizon.recommended ? -1 : b.id === activeHorizon.recommended ? 1 : 0));
  const navRef = useRef<HTMLElement>(null);
  const [navPill, setNavPill] = useState({ left: 0, width: 0, visible: false });
  const moveNavPill = (el: HTMLElement) => {
    const nav = navRef.current;
    if (!nav || window.innerWidth <= 920) return;
    const nr = nav.getBoundingClientRect();
    const ar = el.getBoundingClientRect();
    setNavPill({ left: ar.left - nr.left, width: ar.width, visible: true });
  };
  const hideNavPill = () => setNavPill((prev) => (prev.visible ? { ...prev, visible: false } : prev));
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => {
    document.title = "Casa Mia | Enxoval de casa nova";
  }, []);
  const start = signedIn || authLoading ? "/app" : "/cadastro";
  const startLabel = signedIn || authLoading ? "Acessar meu lar" : "Começar minha lista";
  const closeMenu = () => setMenuOpen(false);
  const trackStart = (position: 'header' | 'hero' | 'pricing' | 'footer_cta') => trackLandingCta(signedIn || authLoading ? 'open_app' : 'start_trial', position);

  return (
    <div className="cm-page">
      <a className="skip-link" href="#conteudo">
        Pular para o conteúdo
      </a>

      <header className={`cm-header${scrolled ? " is-scrolled" : ""}`}>
        <a
          href="/"
          className="brand-link"
          aria-label="Casa Mia, página inicial"
        >
          <Brand />
        </a>
        <nav
          ref={navRef}
          className={`cm-nav${menuOpen ? " is-open" : ""}`}
          onMouseLeave={hideNavPill}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) hideNavPill();
          }}
          aria-label="Navegação principal"
        >
          <span
            className={`cm-nav-pill${navPill.visible ? " is-visible" : ""}`}
            aria-hidden="true"
            style={{
              width: `${navPill.width}px`,
              transform: `translateX(${navPill.left}px)`,
            }}
          />
          <a href="#como-funciona" onMouseEnter={(e) => moveNavPill(e.currentTarget)} onFocus={(e) => moveNavPill(e.currentTarget)} onClick={() => { trackLandingCta('view_how_it_works', 'navigation'); closeMenu(); }}>
            Como funciona
          </a>
          <a href="#nino" onMouseEnter={(e) => moveNavPill(e.currentTarget)} onFocus={(e) => moveNavPill(e.currentTarget)} onClick={() => { trackLandingCta('view_nino', 'navigation'); closeMenu(); }}>
            O Nino
          </a>
          <a href="#planos" onMouseEnter={(e) => moveNavPill(e.currentTarget)} onFocus={(e) => moveNavPill(e.currentTarget)} onClick={() => { trackLandingCta('view_pricing', 'navigation'); closeMenu(); }}>
            Preços
          </a>
          {!authLoading && signedIn && <a className="cm-nav-login cm-btn cm-btn-primary is-signed-in" href="/app" onClick={() => trackLandingCta('open_app', 'navigation')}>
            <Home size={18} /> Acessar meu lar
          </a>}
        </nav>
        <div className="cm-header-actions">
          {!authLoading && signedIn && <a className="cm-login cm-btn cm-btn-sm cm-btn-primary is-signed-in" href="/app" onClick={() => trackLandingCta('open_app', 'header')}>
            <Home size={18} /> Acessar meu lar
          </a>}
          {!signedIn && !authLoading && <a className="cm-btn cm-btn-primary cm-btn-sm" href="/login" onClick={() => trackStart('header')}>
            Começar minha lista
          </a>}
          <button
            type="button"
            className="cm-menu-toggle"
            aria-label={menuOpen ? "Fechar menu" : "Abrir menu"}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(!menuOpen)}
          >
            {menuOpen ? <X size={22} /> : <Menu size={22} />}
          </button>
        </div>
      </header>

      <main id="conteudo">
        <section className="cm-hero cm-wrap">
          <div className="cm-hero-copy">
            <RotatingPlace />
            <h1>
              Transforme o sonho da casa nova em uma lista que dá para riscar,{" "}
              <em>item por item.</em>
            </h1>
            <p>
              Uma lista só para vocês dois: cada um risca do próprio celular, e o Nino
              lembra o essencial do Primeiro Dia, o que a casa precisa para funcionar
              já na primeira noite.
            </p>
            <div className="cm-hero-actions">
              <a className="cm-btn cm-btn-primary cm-btn-lg" href={start} onClick={() => trackStart('hero')}>
                {startLabel} <ArrowRight size={18} />
              </a>
              <a
                className="cm-btn cm-btn-ghost cm-btn-lg"
                href="#como-funciona"
                onClick={() => trackLandingCta('view_how_it_works', 'hero')}
              >
                Ver como funciona
              </a>
            </div>
            {!signedIn && !authLoading && (
              <p className="cm-hero-terms">
                Primeiro você monta a lista; depois escolhe entre o Passe ({passOffer?.price.replace(" ", " ")}, {PASS_MONTHS}{" "}meses)
                e o Mensal com 2 dias grátis, que pede o cartão.
              </p>
            )}
            <ul className="cm-hero-notes">
              {(signedIn || authLoading) && (
                <li>
                  <Check size={15} /> Seu enxoval sempre à mão
                </li>
              )}
              {HERO_BENEFITS.map((benefit) => (
                <li key={benefit}>
                  <Check size={15} /> {benefit}
                </li>
              ))}
            </ul>
          </div>
          <div className="cm-hero-visual">
            <AppMock />
            <Nino pose="wave" size={190} className="cm-hero-nino" />
          </div>
        </section>

        <HowItWorks extras={{ 1: <RoomProgress /> }} />

        <section className="cm-nino" id="nino">
          <div className="cm-wrap cm-nino-grid">
            <div className="cm-nino-figure">
              <Nino
                pose="think"
                size={250}
                loading="lazy"
                title="Nino, a casinha-chaveiro do Casa Mia, com uma pranchetinha"
              />
            </div>
            <div className="cm-nino-copy">
              <span className="cm-eyebrow">Conheça o Nino</span>
              <h2>Uma ajudinha para o seu cantinho.</h2>
              <p>
                Com jeitinho de casinha e pranchetinha na mão, o Nino é o
                mascote do Casa Mia. Ele ajuda a organizar a lista e as
                prioridades, para vocês cuidarem do novo lar uma escolha de cada vez.
              </p>
              <div className="cm-nino-demo" role="group" aria-label="Exemplo de sugestões do Nino">
                {NINO_SUGGESTIONS.map((suggestion) => (
                  <div className="cm-nino-suggestion" key={suggestion.title}>
                    <small>{suggestion.label}</small>
                    <strong>{suggestion.title}</strong>
                    <span>{suggestion.note}</span>
                  </div>
                ))}
              </div>
              <p className="cm-nino-how">
                Na área Ajuda do Nino, escolha um cômodo e peça uma sugestão. Ao
                adicionar um item, ele também sugere o cômodo e avisa sobre possíveis
                repetições. As sugestões são dele; as escolhas são de vocês.
              </p>
            </div>
          </div>
        </section>

        <section className="cm-section cm-wrap cm-calm" id="da-bagunca-a-calma">
          <div className="cm-calm-intro">
            <div className="cm-heading">
              <span className="cm-eyebrow">Da bagunça à calma</span>
              <h2>Menos susto, mais casa em ordem.</h2>
              <p>Toda mudança tem os seus imprevistos. Veja o que muda quando a lista cuida deles com vocês.</p>
            </div>
            <div className="cm-calm-couple" aria-hidden="true">
              <span className="cm-mock-avatars">
                <span>A</span>
                <span>L</span>
              </span>
              <p>
                <strong>Apê da Ana e do Léo</strong>
                Uma lista, dois celulares. Exemplo ilustrativo.
              </p>
            </div>
          </div>
          <ul className="cm-calm-list">
            {CALM_PAIRS.map(([before, after]) => (
              <li key={before}>
                <p className="cm-calm-before"><span>Antes</span>{before}</p>
                <p className="cm-calm-after"><span>Com o Casa Mia</span>{after}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="cm-section cm-wrap" id="planos">
          <div className="cm-heading">
            <span className="cm-eyebrow">Preços</span>
            <h2>Um ano de casa nova num pagamento só, ou um mês de cada vez.</h2>
            <p>Quando vocês vão se mudar? Toque no prazo e veja qual plano compensa mais.</p>
          </div>
          <div className="cm-plan-horizon" role="group" aria-label="Quando vocês vão se mudar?">
            {MOVE_HORIZONS.map((horizon) => (
              <button
                key={horizon.id}
                type="button"
                className={`cm-plan-chip${moveHorizon === horizon.id ? " is-active" : ""}`}
                aria-pressed={moveHorizon === horizon.id}
                onClick={() => setMoveHorizon(horizon.id)}
              >
                {horizon.label}
              </button>
            ))}
          </div>
          <p className="cm-plan-rec" aria-live="polite">
            {activeHorizon.message}
          </p>
          <div className="cm-plans">
            {orderedPlans.map((plan) => {
              const isRecommended = plan.id === activeHorizon.recommended;
              return (
                <Card key={plan.id} asChild className="block gap-0"><article
                  className={`cm-plan${isRecommended ? " is-featured" : ""}`}
                >
                  <div className="cm-plan-top">
                    <h3>{plan.name}</h3>
                    {isRecommended && (
                      <Badge asChild variant="outline"><span className="cm-plan-badge">Recomendado para você</span></Badge>
                    )}
                  </div>
                  <p className="cm-plan-price">
                    <strong>{plan.price}</strong>
                    {plan.per && <span>{plan.per}</span>}
                  </p>
                  <p className="cm-plan-billing">{plan.billing}</p>
                  <a
                    className={`cm-btn ${isRecommended ? "cm-btn-primary" : "cm-btn-outline"}`}
                    href={`${start}?plano=${PLAN_URL_VALUE[plan.id]}`}
                    onClick={() => trackStart('pricing')}
                  >
                    {signedIn || authLoading ? `Ver o ${plan.name} no app` : plan.cta}
                  </a>
                </article></Card>
              );
            })}
          </div>
          <div className="cm-plan-includes">
            <h3>Os dois planos liberam tudo</h3>
            <ul>
              {PAID_FEATURES.map((feature) => (
                <li key={feature}>
                  <Check size={15} /> {feature}
                </li>
              ))}
            </ul>
          </div>
          <p className="cm-disclaimer">
            <ShieldCheck size={15} /> Os 2 dias grátis são só do Mensal e pedem o cartão.
            Cancele no app antes de 48 horas e nada é cobrado.
          </p>
        </section>

        <section className="cm-section cm-wrap cm-faq" id="duvidas">
          <div className="cm-heading">
            <span className="cm-eyebrow">Dúvidas</span>
            <h2>Conversa franca, do jeito que a gente gosta.</h2>
          </div>
          <Accordion.Root type="single" collapsible className="cm-faq-list">
            {FAQS.map(([question, answer], index) => (
              <Accordion.Item className="cm-faq-item border-b last:border-b-0" key={question} value={`faq-${index}`}>
                <Accordion.Header className="flex">
                  <Accordion.Trigger className="flex flex-1 items-start justify-between gap-4 rounded-md py-4 text-left text-sm font-medium transition-all outline-none hover:underline focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50">
                    {question}
                    <ChevronDown size={16} className="pointer-events-none size-4 shrink-0 translate-y-0.5 text-muted-foreground transition-transform duration-200" />
                  </Accordion.Trigger>
                </Accordion.Header>
                <Accordion.Content className="overflow-hidden text-sm data-[state=closed]:animate-accordion-up data-[state=open]:animate-accordion-down">
                  <div className="pt-0 pb-4"><p>{answer}</p></div>
                </Accordion.Content>
              </Accordion.Item>
            ))}
          </Accordion.Root>
        </section>

        <section className="cm-final cm-wrap">
          <Nino pose="wave" size={120} className="cm-final-nino" loading="lazy" />
          <h2>Toda casa começa com um primeiro passo.</h2>
          <p>Que tal colocar a cama ou o chuveiro na lista agora?</p>
          <a className="cm-btn cm-btn-primary cm-btn-lg" href={start} onClick={() => trackStart('footer_cta')}>
            {signedIn || authLoading ? "Acessar meu lar" : "Começar minha lista"} <ArrowRight size={18} />
          </a>
        </section>
      </main>

      <footer className="cm-footer cm-wrap">
        <div className="cm-footer-top">
          <div className="cm-footer-brand">
            <a
              href="/"
              className="brand-link"
              aria-label="Casa Mia, página inicial"
            >
              <Brand />
            </a>
            <p>Feito com carinho para quem está montando o próprio cantinho.</p>
          </div>
          <nav className="cm-footer-cols" aria-label="Rodapé">
            <div className="cm-footer-col">
              <p className="cm-footer-col-title">Produto</p>
              <ul className="cm-footer-list">
                <li><a href="#como-funciona" onClick={() => trackLandingCta('view_how_it_works', 'footer')}>Como funciona</a></li>
                <li><a href="#planos" onClick={() => trackLandingCta('view_pricing', 'footer')}>Preços</a></li>
                <li><a href="/como-o-nino-escolhe">Como o Nino escolhe</a></li>
              </ul>
            </div>
            <div className="cm-footer-col">
              <p className="cm-footer-col-title">Legal</p>
              <ul className="cm-footer-list">
                <li><a href="/privacidade">Privacidade</a></li>
                <li><a href="/termos">Termos de Uso</a></li>
                <li><a href="/reembolso">Cancelamento e reembolso</a></li>
              </ul>
            </div>
          </nav>
        </div>
        <div className="cm-footer-bottom">
          <span className="cm-footer-copy">
            © {new Date().getFullYear()} Casa Mia
          </span>
          {consentRequired() && (
            <button
              type="button"
              className="cm-footer-pref"
              onClick={() => openConsentPreferences()}
            >
              Preferências de privacidade
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
