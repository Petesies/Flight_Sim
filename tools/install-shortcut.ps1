# Creates an "Aerie Flight Sim" shortcut on your Desktop (and in the project folder).
# The shortcut runs node.exe directly, so it works even where cmd.exe and .bat files are
# disabled by policy. Run once:  powershell -ExecutionPolicy Bypass -File tools\install-shortcut.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw 'Node.js 18+ is required (https://nodejs.org).' }
$icon = Join-Path $root 'assets\aerie.ico'
$shell = New-Object -ComObject WScript.Shell
foreach ($dir in @([Environment]::GetFolderPath('Desktop'), $root)) {
    $lnk = $shell.CreateShortcut((Join-Path $dir 'Aerie Flight Sim.lnk'))
    $lnk.TargetPath = $node
    $lnk.Arguments = '"' + (Join-Path $root 'server\serve.mjs') + '" --open'
    $lnk.WorkingDirectory = $root
    $lnk.Description = 'Aerie: low-fi procedural flight simulator (close the window to stop)'
    if (Test-Path $icon) { $lnk.IconLocation = $icon } else { $lnk.IconLocation = "$node,0" }
    $lnk.Save()
    Write-Host "Created $(Join-Path $dir 'Aerie Flight Sim.lnk')"
}
