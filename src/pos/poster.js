// Poster (joinposter.com) as a POS source.
import { createPosterClient } from '../poster/client.js';
export { normalizeTransaction, normalizeCatalogProduct, normalizeRecipe, cookingSeconds } from '../poster/normalize.js';

export const label = 'Poster';
export const createClient = (token) => createPosterClient(token);
