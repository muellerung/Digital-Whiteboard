import { test } from "node:test";
import assert from "node:assert/strict";
import { scryptSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { parseDemoAccounts } from "../dist/accounts.js";

test("Windows PowerShell wizard generates twenty usable accounts without touching the clipboard", {
  skip: process.platform !== "win32" ? "Requires Windows PowerShell used by the CMD launcher." : false
}, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "uniboard-account-wizard-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const harness = join(directory, "wizard-check.ps1");
  await writeFile(harness, `
param([string]$Wizard)
$ErrorActionPreference = 'Stop'
$global:answers = [System.Collections.Generic.Queue[string]]::new()
$global:answers.Enqueue('invalid!')
1..20 | ForEach-Object {
    if ($_ -eq 2) { $global:answers.Enqueue('person.01') }
    $global:answers.Enqueue(('Person.{0:d2}' -f $_))
}
$global:answers.Enqueue('1,1')
$global:answers.Enqueue('1,21')
$global:answers.Enqueue('1,2')
function Read-Host { param([string]$Prompt) return $global:answers.Dequeue() }
function Set-Clipboard { param([string]$Value) $global:generated = $Value }
& $Wizard
if (-not $global:generated) { throw 'No generated account list.' }
Write-Output ('CONFIG:' + $global:generated)
`);
  const wizard = fileURLToPath(new URL("../Testkonten-Erstellen.ps1", import.meta.url));
  const result = spawnSync("powershell.exe", ["-NoProfile", "-File", harness, wizard], {
    encoding: "utf8", timeout: 30_000, windowsHide: true
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const configuration = result.stdout.split(/\r?\n/).find((line) => line.startsWith("CONFIG:"));
  assert.ok(configuration, result.stdout);
  const accounts = parseDemoAccounts(configuration.slice("CONFIG:".length));
  assert.equal(accounts.length, 20);
  assert.deepEqual(accounts.filter((account) => account.admin).map((account) => account.username), ["person.01", "person.02"]);
  for (const [index, account] of accounts.entries()) {
    assert.equal(account.username, `person.${String(index + 1).padStart(2, "0")}`);
    assert.equal(account.passwordHash, scryptSync(account.username, account.salt, 64).toString("hex"));
  }
});
