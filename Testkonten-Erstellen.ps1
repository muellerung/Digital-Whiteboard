param([ValidateRange(2, 200)][int]$Anzahl = 20)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$bundled = Join-Path $PSScriptRoot '.runtime\node-v24.11.1-win-x64\node.exe'
if (Test-Path -LiteralPath $bundled) {
    $node = $bundled
} else {
    $command = Get-Command node -ErrorAction SilentlyContinue
    if (-not $command) { throw 'Node.js 24.11.1 fehlt. Siehe README.md.' }
    $node = $command.Source
}
if ((& $node --version) -ne 'v24.11.1') { throw 'Node.js 24.11.1 erforderlich.' }
if (-not (Test-Path -LiteralPath 'dist\accounts.js')) { throw 'Zuerst im UniBoard-Hauptordner .\Entwickeln.ps1 ausfuehren.' }
Write-Warning 'Unsichere Testkonten: Passwort = kleingeschriebener Benutzername, auch fuer die beiden Administratoren. Keine vertraulichen Inhalte verwenden.'
$names = @()
for ($index = 1; $index -le $Anzahl; $index++) {
    do {
        $name = (Read-Host "Konto $index von $Anzahl (vorname.nachname, Umlaute als ae/oe/ue, ss statt Eszett)").Trim().ToLowerInvariant()
        $valid = $name -match '^[a-z0-9._-]{3,40}$' -and $name -notin $names
        if (-not $valid) { Write-Warning '3-40 Zeichen aus a-z, 0-9, Punkt, _ oder -; keine doppelten Namen.' }
    } until ($valid)
    $names += $name
}
for ($index = 0; $index -lt $names.Count; $index++) { Write-Host "$($index + 1): $($names[$index])" }
do {
    $choice = Read-Host 'Nummern der genau zwei Administratoren, mit Komma getrennt (z. B. 1,2)'
    $valid = $false
    if ($choice -match '^\s*(\d{1,3})\s*,\s*(\d{1,3})\s*$') {
        $first = [int]$Matches[1]; $second = [int]$Matches[2]
        $valid = $first -ge 1 -and $first -le $Anzahl -and $second -ge 1 -and $second -le $Anzahl -and $first -ne $second
    }
    if (-not $valid) { Write-Warning 'Zwei unterschiedliche gueltige Kontonummern auswaehlen.' }
} until ($valid)
$inputJson = @{ usernames = $names; admins = @($names[$first - 1], $names[$second - 1]) } | ConvertTo-Json -Compress
$generator = Join-Path $PSScriptRoot 'scripts\create-demo-accounts.mjs'
$result = $inputJson | & $node $generator
if ($LASTEXITCODE -ne 0) { throw 'Kontenliste konnte nicht erzeugt werden.' }
Set-Clipboard -Value ([string]$result)
Write-Host ''
Write-Host 'Die Hash-Liste liegt jetzt in der Zwischenablage. In Render unter Environment einfuegen:'
Write-Host '  DEMO_ACCOUNTS_JSON = Inhalt der Zwischenablage'
Write-Host '  ALLOW_INSECURE_DEMO_ACCOUNTS = true'
Write-Host 'Danach Save, rebuild, and deploy waehlen. Keine Hash-Liste auf GitHub oder im Chat hinterlegen.'
Write-Host 'Anmeldename und Passwort entsprechen jeweils exakt dem kleingeschriebenen Namen aus obiger Liste.'
