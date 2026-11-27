// POS adapters. A venue names its POS in accounts.pos_kind; each adapter turns
// that POS's API into the one shape the sync engine understands:
//   createClient(token)  → { getTransactions, getTransaction, getProducts, getWorkshops,
//                            getEmployees, getSettings?, getProduct }
//   normalizeTransaction, normalizeCatalogProduct, normalizeRecipe, cookingSeconds
// Screens, reports and the sync engine never know which POS is behind an order.
import * as poster from './poster.js';

const ADAPTERS = { poster };

export const POS_KINDS = Object.keys(ADAPTERS);
export const posLabel = (kind) => ADAPTERS[kind]?.label ?? kind;

export function posAdapter(kind = 'poster') {
  const a = ADAPTERS[kind];
  if (!a) throw new Error(`Неизвестная касса: ${kind}`);
  return a;
}
