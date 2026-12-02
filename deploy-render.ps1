# Deploy PaperPop to Render using the Render API (no browser needed).
# One-time setup, in YOUR OWN terminal (so the key never lands in a chat log):
#   1. Create a key: Render dashboard -> Account Settings -> API Keys
#   2. setx RENDER_API_KEY "rnd_..."      (then open a new terminal)
# Then any time:  powershell -ExecutionPolicy Bypass -File deploy-render.ps1
$ErrorActionPreference = 'Stop'
$key = $env:RENDER_API_KEY
if (-not $key) { $key = [Environment]::GetEnvironmentVariable('RENDER_API_KEY', 'User') }
if (-not $key) { Write-Host 'RENDER_API_KEY is not set. See the top of this script.' -ForegroundColor Yellow; exit 1 }

$api = 'https://api.render.com/v1'
$h = @{ Authorization = "Bearer $key"; Accept = 'application/json' }
$name = 'paperpop'
$repo = 'https://github.com/rubberly/paperpop'

function Unwrap($x, $prop) { if ($x.PSObject.Properties.Name -contains $prop) { $x.$prop } else { $x } }

$existing = @(Invoke-RestMethod -Headers $h -Uri "$api/services?name=$name&limit=20") | ForEach-Object { Unwrap $_ 'service' } |
  Where-Object { $_.name -eq $name }

if ($existing) {
  $svc = $existing[0]
  Write-Host "Service exists ($($svc.id)) - triggering a deploy..."
  Invoke-RestMethod -Method Post -Headers $h -ContentType 'application/json' -Uri "$api/services/$($svc.id)/deploys" -Body '{}' | Out-Null
} else {
  $owner = Unwrap (@(Invoke-RestMethod -Headers $h -Uri "$api/owners?limit=20")[0]) 'owner'
  Write-Host "Creating static site '$name' for $($owner.name)..."
  $body = @{
    type = 'static_site'; name = $name; ownerId = $owner.id; repo = $repo; branch = 'main'; autoDeploy = 'yes'
    serviceDetails = @{ buildCommand = ''; publishPath = '.'; pullRequestPreviewsEnabled = 'no' }
  } | ConvertTo-Json -Depth 5
  $svc = Unwrap (Invoke-RestMethod -Method Post -Headers $h -ContentType 'application/json' -Uri "$api/services" -Body $body) 'service'
}

$url = $svc.serviceDetails.url
if (-not $url) { $url = "https://$name.onrender.com" }
Write-Host "Done. Live in about a minute at: $url" -ForegroundColor Green
