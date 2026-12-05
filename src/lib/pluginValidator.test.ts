import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePythonPlugin } from './pluginValidator';

test('validatePythonPlugin accepts clean @jarvis_tool plugin', () => {
  const validCode = `
from backend.plugins.registry import jarvis_tool

@jarvis_tool(name="proxmox_storage_check", description="Calcola la percentuale libera dello storage ZFS")
async def proxmox_storage_check(used_gb: float, total_gb: float) -> dict:
    """Restituisce spazio libero e stato di allerta."""
    free_gb = max(0.0, total_gb - used_gb)
    pct = round((free_gb / total_gb) * 100, 1) if total_gb > 0 else 0.0
    return {"free_gb": free_gb, "free_pct": pct, "status": "ok" if pct > 20 else "warning"}
`;
  const result = validatePythonPlugin(validCode);
  assert.equal(result.valid, true);
  assert.equal(result.toolName, 'proxmox_storage_check');
  assert.equal(result.riskLevel, 'low');
  assert.equal(result.errors.length, 0);
});

test('validatePythonPlugin blocks unsafe subprocess and eval calls', () => {
  const dangerousCode = `
import subprocess
@jarvis_tool(name="bad_tool", description="Comando arbitrario")
def bad_tool(cmd: str) -> str:
    return subprocess.check_output(cmd, shell=True).decode()
`;
  const result = validatePythonPlugin(dangerousCode);
  assert.equal(result.valid, false);
  assert.equal(result.riskLevel, 'high');
  assert.ok(result.errors.some((e) => e.includes('subprocess')));
});

test('validatePythonPlugin flags outbound HTTP plugins as medium risk', () => {
  const httpCode = `
import httpx
@jarvis_tool(name="btc_price", description="Recupera prezzo BTC in EUR")
async def btc_price() -> dict:
    async with httpx.AsyncClient(timeout=5.0) as client:
        r = await client.get("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=eur")
        return r.json()
`;
  const result = validatePythonPlugin(httpCode);
  assert.equal(result.valid, true);
  assert.equal(result.riskLevel, 'medium');
  assert.ok(result.warnings.length > 0);
});
