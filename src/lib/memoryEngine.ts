import type { MemoryItem } from './types';

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2);
}

function buildFrequencyMap(tokens: string[]): Map<string, number> {
  const freq = new Map<string, number>();
  for (const t of tokens) {
    freq.set(t, (freq.get(t) ?? 0) + 1);
  }
  return freq;
}

export function cosineSimilarity(a: string, b: string): number {
  const tokensA = tokenize(a);
  const tokensB = tokenize(b);
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  const mapA = buildFrequencyMap(tokensA);
  const mapB = buildFrequencyMap(tokensB);

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (const [k, v] of mapA.entries()) {
    normA += v * v;
    const vb = mapB.get(k);
    if (vb) dot += v * vb;
  }
  for (const v of mapB.values()) {
    normB += v * v;
  }

  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function semanticSearchMemories(
  memories: MemoryItem[],
  query: string,
  topK: number = 5,
): MemoryItem[] {
  if (!query.trim()) return memories.slice(0, topK);

  const scored = memories.map((item) => {
    const haystack = `${item.content} ${item.tags.join(' ')} ${item.category}`;
    const score = cosineSimilarity(query, haystack);
    const substringBonus = haystack.toLowerCase().includes(query.toLowerCase().trim()) ? 0.35 : 0;
    return {
      ...item,
      similarityScore: Math.min(1, Number((score + substringBonus).toFixed(3))),
    };
  });

  return scored
    .filter((m) => (m.similarityScore ?? 0) > 0.05)
    .sort((a, b) => (b.similarityScore ?? 0) - (a.similarityScore ?? 0))
    .slice(0, topK);
}

/**
 * Parses legacy `data/JARVIS-MEMORIA.md` entries from Thomas2306/jarvis-tiktok
 * into structured MemoryItem records ready for sqlite-vec migration.
 */
export function parseJarvisMemoriaMarkdown(markdown: string): Omit<MemoryItem, 'id' | 'createdAt'>[] {
  const lines = markdown.split('\n');
  const extracted: Omit<MemoryItem, 'id' | 'createdAt'>[] = [];
  let currentCategory: MemoryItem['category'] = 'fact';

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^#+\s*preferenz/i.test(line)) {
      currentCategory = 'preference';
      continue;
    }
    if (/^#+\s*routin|abitudin/i.test(line)) {
      currentCategory = 'routine';
      continue;
    }
    if (/^#+\s*conversazion|storic/i.test(line)) {
      currentCategory = 'conversation';
      continue;
    }
    if (/^#+\s*/.test(line)) {
      currentCategory = 'fact';
      continue;
    }

    const bulletMatch = line.match(/^[-*]\s+(.+)$/);
    if (bulletMatch) {
      const text = bulletMatch[1].trim();
      if (text.length >= 6) {
        const tagTokens = tokenize(text).slice(0, 3);
        extracted.push({
          category: currentCategory,
          content: text,
          tags: tagTokens.length > 0 ? tagTokens : ['memoria'],
          source: 'jarvis_memoria_md',
        });
      }
    }
  }

  return extracted;
}
