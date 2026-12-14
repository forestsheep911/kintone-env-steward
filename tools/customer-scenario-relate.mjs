import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const LINKS_URL = new URL('../data/customer-scenario-typical-links.json', import.meta.url);

export function loadTypicalLinks() {
  return JSON.parse(readFileSync(LINKS_URL, 'utf8'));
}

export function inferRelatedTypicalSystems(text, links = loadTypicalLinks()) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const haystack = text.toLowerCase();
  const scores = [];
  for (const [systemId, meta] of Object.entries(links.systems ?? {})) {
    const keywords = meta.match_keywords ?? [];
    let score = 0;
    for (const keyword of keywords) {
      if (haystack.includes(String(keyword).toLowerCase())) score += 1;
    }
    if (score > 0) scores.push({ system_id: systemId, score });
  }
  return scores
    .sort((a, b) => b.score - a.score || a.system_id.localeCompare(b.system_id))
    .slice(0, 3)
    .map((row) => row.system_id);
}

export function typicalLinksForSystem(systemId, links = loadTypicalLinks()) {
  const meta = links.systems?.[systemId];
  if (!meta) return { intake_preset_keys: [] };
  return {
    intake_preset_keys: [...(meta.intake_preset_keys ?? [])],
  };
}

export const DEFAULT_RESEARCH_RELATIVE_PATHS = [
  'outputs/kintone-env-steward/business-research/2026-11-15-source-derived-12',
  'outputs/kintone-env-steward/incoming/business-research/2026-11-15-source-derived-12',
  'outputs/kintone-env-steward/business-research/2026-11-11-first-sample',
  'outputs/kintone-env-steward/incoming/business-research/2026-11-11-first-sample',
];