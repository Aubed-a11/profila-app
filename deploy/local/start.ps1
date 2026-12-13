# Lance l'architecture locale du mini-projet 4 (Windows, Docker Desktop).
#   powershell -ExecutionPolicy Bypass -File deploy\local\start.ps1
# Génère deploy\local\.env (mots de passe aléatoires, ignoré par Git) au premier lancement,
# construit l'image, démarre edge + app + db, crée un compte de démonstration.
$ErrorActionPreference = 'Stop'
Set-Location -Path $PSScriptRoot

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Write-Host "Docker introuvable : installez et démarrez Docker Desktop, puis relancez." -ForegroundColor Red
  exit 1
}

function New-Secret {
  $bytes = New-Object byte[] 24
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  ($bytes | ForEach-Object { $_.ToString('x2') }) -join ''
}

if (-not (Test-Path .env)) {
  Write-Host "Premier lancement : génération des mots de passe (jamais affichés)."
  $secure = Read-Host "Clé GEMINI_API_KEY (facultative, Entrée pour passer)" -AsSecureString
  $gemini = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
    [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
  $lines = @(
    "DB_ADMIN_PASSWORD=$(New-Secret)",
    "DB_APP_PASSWORD=$(New-Secret)",
    "GEMINI_API_KEY=$gemini"
  )
  # Fins de ligne LF, sans BOM : lisible par Docker Compose.
  [IO.File]::WriteAllText((Join-Path $PSScriptRoot '.env'), (($lines -join "`n") + "`n"), (New-Object Text.UTF8Encoding $false))
  Remove-Variable gemini, secure
}

Write-Host "Construction et démarrage (premier lancement : quelques minutes)..."
docker compose up -d --build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "Attente du site https://localhost:8443 ..."
$ok = $false
for ($i = 0; $i -lt 60; $i++) {
  $code = & curl.exe -sk -o NUL -w "%{http_code}" https://localhost:8443/healthz
  if ($code -eq '200') { $ok = $true; break }
  Start-Sleep -Seconds 3
}
if (-not $ok) {
  Write-Host "Le site ne répond pas encore. Diagnostic : docker compose logs app" -ForegroundColor Yellow
  exit 1
}

Write-Host "Compte de démonstration :"
docker compose exec -T app node server/db/scripts/createUser.js --email demo@profila.local --name "Compte demo" --plan free

Write-Host ""
Write-Host "Site : https://localhost:8443  (certificat autosigné : cliquez sur Avancé puis Continuer)" -ForegroundColor Green
Write-Host "Pour utiliser l'assistant IA, dans la console du navigateur (F12) :"
Write-Host "  localStorage.setItem('profila.userId', '<id affiché ci-dessus>')"
Write-Host "Arrêter : docker compose -f deploy\local\docker-compose.yml down   (les données sont conservées)"
Start-Process "https://localhost:8443"
