// Paprika OS (the Paprika till, site, app, Bolt and Wolt through the Paprika server) as a POS source.
import { createPaprikaClient } from '../paprika/client.js';
export { normalizeTransaction, normalizeCatalogProduct, normalizeRecipe, cookingSeconds } from '../paprika/normalize.js';

export const label = 'Paprika OS';
// The venue's "token" is its connection string: https://ACCOUNT:PIN@server/?venues=1,5&lang=et
export const createClient = (token) => createPaprikaClient(token);
// The string holds a staff PIN, so the database keeps it sealed (src/sealed.js).
export const sealsKey = true;
