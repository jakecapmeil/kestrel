// Real coach prompts for the speculative decoding test: 24 of the 100 synthetic evaluation cases (used to time decoding only,
// never for training), each with the card sentences Kestrel could already write for that runner.   node prompts.mjs <out.json>
import { readFileSync, writeFileSync } from 'node:fs';
import { contextFor, promptFor } from '../../llm/eval/prompt.mjs';
import { buildCard, CARDS, SLOTS } from '../../src/train/cards.js';
const gold = readFileSync(new URL('../../llm/eval/gold.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const by = {}; for (const g of gold) (by[g.category] ||= []).push(g);
const pick = []; for (let i = 0; pick.length < 24; i++) for (const c of Object.keys(by)) if (by[c][i] && pick.length < 24) pick.push(by[c][i]);
const SLOT_OF = { race_estimate: 'event', pr: 'event', pace_zone: 'zone', plan_day: 'day', howto: 'topic' };
writeFileSync(process.argv[2], JSON.stringify(pick.map((g) => {
  const p = promptFor(g), ctx = contextFor(g), cards = [];
  for (const id of Object.keys(CARDS)) for (const s of SLOT_OF[id] ? SLOTS[SLOT_OF[id]] : ['']) { let c = null; try { c = buildCard(id, s, ctx); } catch { /* no data for it */ } if (c?.answer) cards.push(c.answer); }
  return { id: g.id, category: g.category, system: p.system, prompt: p.prompt, keys: Object.keys(p.schema.properties), cards };
})));
