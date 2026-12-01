// The Desert Ant API key, from the hub's settings (`riffpad config desertAntKey dal_...`). Each SDK
// bundle has its own DesertAnt object, so each is configured before its first model loads.
let apiKey = '';
export const setDesertAntKey = (k) => { apiKey = typeof k === 'string' ? k : ''; };
export const configureDesertAnt = (DesertAnt) => { if (apiKey && DesertAnt?.configure) DesertAnt.configure({ apiKey }); };
