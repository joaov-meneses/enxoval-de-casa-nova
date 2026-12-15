// Grava uma proposta do Nino já confirmada, pelas rotas de sempre, e devolve como desfazer. Sem React: o useWorkspace
// entrega as funções que gravam e atualizam a tela, e tests/nino-apply.mjs confere cada desfazer com elas falsas.
import { ITEM_STATUS_META } from "../itemStatus";
import { longDate } from "./labels";
import type { EnxovalCategory, EnxovalItem } from "../types";
import type { Dimensions, FitData, MeasurementSource, PortableSpace, RoomSpace } from "../../shared/fit";
import type { NinoAction, NinoMeasureAction } from "../../shared/nino";

export interface ApplyDeps {
  /** A lista, os ambientes e a data como estão na tela agora. */
  items: EnxovalItem[];
  categories: EnxovalCategory[];
  moveDate: string | null;
  addItem: (
    name: string,
    categoryId: string | undefined,
    categoryName: string | undefined,
    details: Pick<EnxovalItem, "priceCents" | "quantity" | "discountCents" | "link" | "description" | "status">,
  ) => Promise<EnxovalItem>;
  removeItem: (itemId: string) => Promise<void>;
  updateItem: (itemId: string, changes: Partial<EnxovalItem>) => Promise<unknown>;
  createCategory: (name: string) => Promise<EnxovalCategory>;
  /** Só exclui se o ambiente seguir sem item (o servidor recusa com 409). */
  deleteEmptyCategory: (categoryId: string) => Promise<void>;
  renameCategory: (categoryId: string, name: string) => Promise<void>;
  updatePlanning: (updates: { moveDate: string | null }) => Promise<void>;
  /** Medidas como estão agora: é delas que o desfazer parte. */
  loadFit: () => Promise<FitData>;
  saveSpace: (categoryId: string, draft: PortableSpace, spaceId?: string) => Promise<RoomSpace>;
  removeSpace: (spaceId: string) => Promise<void>;
  saveItemMeasurement: (
    itemId: string,
    value: Dimensions & { spaceId: string | null; source: MeasurementSource },
  ) => Promise<unknown>;
}

export interface Applied {
  /** A frase do que foi feito. */
  text: string;
  undo: () => Promise<void>;
}

const portable = ({ kind, name, widthCm, heightCm, depthCm }: PortableSpace): PortableSpace =>
  ({ kind, name, widthCm, heightCm, depthCm });

async function applyMeasure(action: NinoMeasureAction, deps: ApplyDeps): Promise<Applied> {
  const fit = await deps.loadFit();
  if (action.target === "item") {
    const item = deps.items.find((candidate) => candidate.id === action.item?.id);
    if (!item) throw new Error(`${action.item?.name ?? "O item"} não está mais na lista.`);
    const previous = fit.measurements.find((entry) => entry.itemId === item.id);
    await deps.saveItemMeasurement(item.id, { ...action.dimensions, spaceId: previous?.spaceId ?? null, source: "manual" });
    return {
      text: `Medidas de ${item.name} anotadas.`,
      undo: async () => {
        // Sem medida antes, gravar tudo vazio apaga a anotação.
        await deps.saveItemMeasurement(item.id, previous
          ? { widthCm: previous.widthCm, heightCm: previous.heightCm, depthCm: previous.depthCm, spaceId: previous.spaceId, source: previous.source }
          : { widthCm: null, heightCm: null, depthCm: null, spaceId: null, source: "manual" });
      },
    };
  }
  const space = action.space!;
  const draft: PortableSpace = { kind: space.kind, name: space.name, ...action.dimensions };
  const text = `Medidas de ${space.name} anotadas em ${action.category.name}.`;
  if (space.id === null) {
    const saved = await deps.saveSpace(action.category.id, draft);
    return { text, undo: () => deps.removeSpace(saved.id) };
  }
  const previous = fit.spaces.find((candidate) => candidate.id === space.id);
  if (!previous) throw new Error(`O espaço ${space.name} não está mais anotado.`);
  await deps.saveSpace(action.category.id, draft, space.id);
  return { text, undo: async () => { await deps.saveSpace(action.category.id, portable(previous), previous.id); } };
}

/** `categoryId` vem da escolha da pessoa quando o Nino deixou o ambiente do item em aberto. */
export async function applyNinoAction(action: NinoAction, deps: ApplyDeps, categoryId?: string): Promise<Applied> {
  switch (action.type) {
    case "create": {
      const created = await deps.addItem(
        action.name,
        categoryId ?? action.category?.id,
        categoryId || action.category ? undefined : action.newCategoryName,
        { priceCents: action.priceCents, quantity: action.quantity, discountCents: 0, link: "", description: "", status: action.status },
      );
      const where = deps.categories.find((category) => category.id === created.categoryId)?.name ?? action.newCategoryName;
      return {
        text: where ? `${created.name} entrou em ${where}.` : `${created.name} entrou na lista.`,
        undo: () => deps.removeItem(created.id),
      };
    }
    case "update":
    case "move":
    case "status": {
      const previous = deps.items.find((item) => item.id === action.itemId);
      if (!previous) throw new Error(`${action.itemName} não está mais na lista.`);
      const save = async (changes: Partial<EnxovalItem>) => { await deps.updateItem(previous.id, changes); };
      if (action.type === "update") {
        await save(action.changes);
        const back: Partial<EnxovalItem> = {};
        if (action.changes.name !== undefined) back.name = previous.name;
        if ("priceCents" in action.changes) back.priceCents = previous.priceCents;
        if (action.changes.quantity !== undefined) back.quantity = previous.quantity;
        return { text: `${action.changes.name ?? previous.name} foi atualizado.`, undo: () => save(back) };
      }
      if (action.type === "move") {
        await save({ categoryId: action.to.id });
        return { text: `${previous.name} foi para ${action.to.name}.`, undo: () => save({ categoryId: previous.categoryId }) };
      }
      const changes: Partial<EnxovalItem> = { status: action.status };
      if (action.priceCents !== undefined) changes.priceCents = action.priceCents;
      await save(changes);
      const back: Partial<EnxovalItem> = { status: previous.status };
      if (action.priceCents !== undefined) back.priceCents = previous.priceCents;
      return {
        text: `${previous.name} ficou como ${ITEM_STATUS_META[action.status].label.toLowerCase()}.`,
        undo: () => save(back),
      };
    }
    case "create_room": {
      const before = new Set(deps.categories.map((category) => category.id));
      const created = await deps.createCategory(action.name);
      // Outra pessoa pode ter criado o mesmo ambiente: desfazer não apaga o que não foi criado aqui.
      if (before.has(created.id)) return { text: `O ambiente ${created.name} já existia.`, undo: async () => {} };
      return { text: `Ambiente ${created.name} criado.`, undo: () => deps.deleteEmptyCategory(created.id) };
    }
    case "rename_room": {
      const previous = deps.categories.find((category) => category.id === action.category.id);
      if (!previous) throw new Error(`O ambiente ${action.category.name} não existe mais.`);
      await deps.renameCategory(previous.id, action.name);
      return {
        text: `${previous.name} agora se chama ${action.name}.`,
        undo: () => deps.renameCategory(previous.id, previous.name),
      };
    }
    case "measure":
      return applyMeasure(action, deps);
    case "move_date": {
      const previous = deps.moveDate;
      await deps.updatePlanning({ moveDate: action.date });
      return {
        text: `Mudança marcada para ${longDate(action.date)}.`,
        undo: () => deps.updatePlanning({ moveDate: previous }),
      };
    }
    default: {
      const unknown: never = action;
      throw new Error(`Ação desconhecida: ${JSON.stringify(unknown)}`);
    }
  }
}
