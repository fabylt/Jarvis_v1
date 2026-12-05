import type { PluginValidationResult } from './types';

interface ForbiddenRule {
  pattern: RegExp;
  reason: string;
}

const FORBIDDEN_RULES: ForbiddenRule[] = [
  { pattern: /\bsubprocess\b/, reason: 'Import o uso di `subprocess` vietato nella sandbox plugin.' },
  { pattern: /\bos\.system\s*\(/, reason: 'Chiamata diretta a `os.system()` bloccata per sicurezza.' },
  { pattern: /\bos\.popen\s*\(/, reason: 'Chiamata diretta a `os.popen()` bloccata per sicurezza.' },
  { pattern: /\beval\s*\(/, reason: 'Esecuzione dinamica `eval()` non consentita.' },
  { pattern: /\bexec\s*\(/, reason: 'Esecuzione dinamica `exec()` non consentita.' },
  { pattern: /\b__import__\s*\(/, reason: 'Import dinamico `__import__()` bloccato nella sandbox.' },
  { pattern: /\bshutil\.rmtree\s*\(/, reason: 'Rimozione ricorsiva `shutil.rmtree()` bloccata.' },
  { pattern: /\bopen\s*\(\s*['"]\/etc\//, reason: 'Accesso diretto a file di sistema `/etc/` non consentito.' },
  { pattern: /\bctypes\b/, reason: 'Accesso memoria nativa `ctypes` non consentito nei plugin.' },
];

export function validatePythonPlugin(code: string): PluginValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const trimmed = code.trim();

  if (trimmed.length < 30) {
    errors.push('Il codice del plugin è troppo breve o vuoto.');
  }

  for (const rule of FORBIDDEN_RULES) {
    if (rule.pattern.test(trimmed)) {
      errors.push(rule.reason);
    }
  }

  const decoratorMatch = trimmed.match(
    /@jarvis_tool\s*\(\s*name\s*=\s*["']([a-zA-Z0-9_]+)["']\s*,\s*description\s*=\s*["']([^"']+)["']/,
  );

  let toolName: string | null = decoratorMatch?.[1] ?? null;
  let description: string | null = decoratorMatch?.[2] ?? null;

  const funcMatch = trimmed.match(/(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)/);
  if (!funcMatch) {
    errors.push('Manca una definizione di funzione Python (`def` o `async def`).');
  } else if (!toolName) {
    toolName = funcMatch[1];
    warnings.push('Decoratore `@jarvis_tool(name=..., description=...)` non trovato: rilevato nome funzione automaticamente.');
  }

  if (!description) {
    const docMatch = trimmed.match(/"""([\s\S]*?)"""/);
    description = docMatch ? docMatch[1].trim().split('\n')[0] : 'Strumento Python personalizzato per J.A.R.V.I.S.';
  }

  // Check balanced parentheses & quotes (fast static syntax sanity)
  let parens = 0;
  let brackets = 0;
  for (const ch of trimmed) {
    if (ch === '(') parens += 1;
    if (ch === ')') parens -= 1;
    if (ch === '[') brackets += 1;
    if (ch === ']') brackets -= 1;
  }
  if (parens !== 0) {
    errors.push('Parentesi tonde non bilanciate nel codice Python.');
  }
  if (brackets !== 0) {
    errors.push('Parentesi quadre non bilanciate nel codice Python.');
  }

  if (!/\breturn\b/.test(trimmed)) {
    warnings.push('La funzione non contiene un istruzione `return` esplicita.');
  }

  let riskLevel: 'low' | 'medium' | 'high' = 'low';
  if (errors.length > 0) {
    riskLevel = 'high';
  } else if (/\bhttpx\b|\brequests\b|\baiohttp\b/.test(trimmed)) {
    riskLevel = 'medium';
    warnings.push('Il plugin effettua richieste HTTP in uscita: verificare gli host consentiti prima dell’approvazione.');
  }

  return {
    valid: errors.length === 0,
    toolName,
    description,
    errors,
    warnings,
    riskLevel,
  };
}
