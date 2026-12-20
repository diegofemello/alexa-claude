# Empacota a Lambda da skill "Meu Claude" em dist\lambda.zip (Windows PowerShell 5.1).
# - roda "npm ci --omit=dev" em lambda\ (instala so as dependencias de producao, pelo lock);
# - poe index.js, os modulos, package.json, package-lock.json e node_modules na RAIZ do zip;
# - deixa test\ de fora; nao toca em nada fora desta pasta.
# O zip e montado pela API .NET com separador "/": o Compress-Archive do Windows PowerShell 5.1
# (Microsoft.PowerShell.Archive 1.0.1) grava "\" nos caminhos, e o Linux da Lambda nao enxerga as pastas.

$ErrorActionPreference = 'Stop'

$raiz = $PSScriptRoot
$lambda = Join-Path $raiz 'lambda'
$modulos = Join-Path $lambda 'node_modules'
$dist = Join-Path $raiz 'dist'
$zip = Join-Path $dist 'lambda.zip'

if (-not (Test-Path -LiteralPath (Join-Path $lambda 'package-lock.json'))) {
    throw "package-lock.json ausente em $lambda; gere com 'npm install --package-lock-only' dentro de lambda."
}

Push-Location -LiteralPath $lambda
try {
    npm ci --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) {
        throw "npm ci --omit=dev falhou em $lambda (exit $LASTEXITCODE)."
    }
}
finally {
    Pop-Location
}

if (-not (Test-Path -LiteralPath $modulos)) {
    throw "node_modules nao apareceu em $lambda depois do npm ci."
}

New-Item -ItemType Directory -Force -Path $dist | Out-Null
if (Test-Path -LiteralPath $zip) {
    Remove-Item -LiteralPath $zip -Force
}

$atalhosNpm = (Join-Path $modulos '.bin') + '\*'
$arquivos = @()
$arquivos += Get-ChildItem -LiteralPath $lambda -File |
    Where-Object { $_.Extension -eq '.js' -or $_.Name -eq 'package.json' -or $_.Name -eq 'package-lock.json' }
$arquivos += Get-ChildItem -LiteralPath $modulos -File -Recurse -Force |
    Where-Object { $_.FullName -notlike $atalhosNpm }

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$fluxo = [System.IO.File]::Open($zip, [System.IO.FileMode]::CreateNew)
try {
    $pacote = New-Object System.IO.Compression.ZipArchive($fluxo, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($arquivo in $arquivos) {
            $relativo = $arquivo.FullName.Substring($lambda.Length + 1).Replace('\', '/')
            [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $pacote, $arquivo.FullName, $relativo, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
        }
    }
    finally {
        $pacote.Dispose()
    }
}
finally {
    $fluxo.Dispose()
}

$tamanho = [Math]::Round((Get-Item -LiteralPath $zip).Length / 1MB, 2)
Write-Output "Pronto: $zip ($($arquivos.Count) arquivos, $tamanho MB). Envie pela aba Code da Lambda (Upload from .zip file)."
