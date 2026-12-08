// POS adapters. A venue names its POS in accounts.pos_kind; each adapter turns
// that POS's API into the one shape the sync engine understands:
//   createClient(token)  → { getTransactions, getTransaction, getProducts, getWorkshops,
//                            getEmployees, getSettings?, getProduct }
//   normalizeTransaction, normalizeCatalogProduct, normalizeRecipe, cookingSeconds
// Screens, reports and the sync engine never know which POS is behind an order.
import * as poster from './poster.js';
import * as paprika from './paprika.js';
import { sealKey } from '../sealed.js';

const ADAPTERS = { poster, paprika };

export const POS_KINDS = Object.keys(ADAPTERS);
export const posLabel = (kind) => ADAPTERS[kind]?.label ?? kind;

// POS kinds whose key the database keeps sealed. A Poster token stays as it was, so a
// rollback of the server to an earlier version keeps every Poster venue working.
export const SEALED_KEY_KINDS = POS_KINDS.filter((k) => ADAPTERS[k].sealsKey === true);
// The venue's key → what the database keeps for it.
export const keyToStore = (kind, key) => (SEALED_KEY_KINDS.includes(kind) ? sealKey(key) : (key || null));

export function posAdapter(kind = 'poster') {
  const a = ADAPTERS[kind];
  if (!a) throw new Error(`Неизвестная касса: ${kind}`);
  return a;
}
