# PHARMASOFT - chay 1 lenh: Docker Oracle 23ai + tao 28 bang + chay web noi vao Oracle
# Cach chay (trong VS Code Terminal, dang o thu muc PharmaSoft):
#   powershell -ExecutionPolicy Bypass -File .\run-oracle.ps1
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root
$envFile = Join-Path $root 'Database\.env'
$compose = Join-Path $root 'Database\docker-compose.oracle.yml'

function Fail($m) { Write-Host ""; Write-Host "LOI: $m" -ForegroundColor Red; exit 1 }

docker version --format '{{.Server.Version}}' 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) { Fail "Docker Desktop chua chay. Mo Docker Desktop, doi no bao Running, roi chay lai." }
if (-not (Get-Command dotnet -ErrorAction SilentlyContinue)) { Fail "Chua cai .NET SDK 8. Tai o https://dotnet.microsoft.com/download" }

if (-not (Test-Path $envFile)) { Copy-Item (Join-Path $root 'Database\.env.example') $envFile }
$cfg = @{}
Get-Content $envFile | ForEach-Object { if ($_ -match '^\s*([^#=]+)=(.*)$') { $cfg[$matches[1].Trim()] = $matches[2].Trim() } }
$sysPw = $cfg['ORACLE_PASSWORD']; $appPw = $cfg['APP_USER_PASSWORD']
if (-not $sysPw -or -not $appPw) { Fail "File Database\.env thieu ORACLE_PASSWORD hoac APP_USER_PASSWORD." }
$port = $cfg['ORACLE_PORT']; if (-not $port) { $port = '1521' }

# Cong da bi chuong trinh/container khac chiem (vd: mot Oracle khac dang chay) thi bao cach doi cong
$owner = @(docker ps --filter "publish=$port" --format '{{.Names}}' 2>$null)
$listening = Get-NetTCPConnection -LocalPort ([int]$port) -State Listen -ErrorAction SilentlyContinue
if ($listening -and ($owner -notcontains 'pharmasoft-oracle')) {
  $who = if ($owner) { "container '" + ($owner -join ', ') + "'" } else { 'mot chuong trinh khac' }
  Fail "Cong $port dang bi $who dung. Mo Database\.env, them dong ORACLE_PORT=1522 (hoac cong trong khac) roi chay lai."
}

Write-Host "[1/5] Bat Oracle 23ai trong Docker (lan dau tai image ~ 1-2 GB, hay doi)..." -ForegroundColor Cyan
docker compose --env-file $envFile -f $compose up -d
if ($LASTEXITCODE -ne 0) { Fail "Khong bat duoc container. Neu bao 'TLS handshake timeout' la mang chan Docker Hub: doi mang/hotspot/tat VPN roi chay lai." }

Write-Host "[2/5] Cho Oracle khoi dong xong (lan dau 2-5 phut)..." -ForegroundColor Cyan
$ok = $false
for ($i = 0; $i -lt 90; $i++) {
  $st = docker inspect -f '{{.State.Health.Status}}' pharmasoft-oracle 2>$null
  if ($st -eq 'healthy') { $ok = $true; break }
  Start-Sleep -Seconds 10
  Write-Host "   ...dang cho ($st)"
}
if (-not $ok) { Fail "Oracle chua san sang sau 15 phut. Xem log: docker logs pharmasoft-oracle" }

Write-Host "[3/5] Cap quyen cho user pharmasoft..." -ForegroundColor Cyan
# Dong trong dau tien: PowerShell 5.1 chen ky tu BOM vao dau du lieu truyen qua | lam hong dong lenh dau
$grant = "`nGRANT DB_DEVELOPER_ROLE TO pharmasoft;`nALTER USER pharmasoft QUOTA UNLIMITED ON users;`nEXIT;`n"
$grant | docker exec -i pharmasoft-oracle sqlplus -s "system/$sysPw@//localhost:1521/FREEPDB1" | Where-Object { $_ -notmatch 'SP2-0042|sp2-0042' }

Write-Host "[4/5] Tao 28 bang + Duality View (log: Database\schema-log.txt)..." -ForegroundColor Cyan
# Da tao bang tu lan chay truoc thi bo qua (chay lai schema se bao loi "da ton tai"). Muon tao lai tu dau: xem README (down -v).
$exists = "`nSET HEADING OFF FEEDBACK OFF PAGESIZE 0`nSELECT COUNT(*) FROM user_tables WHERE table_name = 'MEDICINES';`nEXIT;`n" |
  docker exec -i pharmasoft-oracle sqlplus -s "pharmasoft/$appPw@//localhost:1521/FREEPDB1"
$tableCount = [regex]::Matches(($exists -join "`n"), '(?m)^\s*(\d+)\s*$') | Select-Object -Last 1
if ($tableCount -and $tableCount.Groups[1].Value -eq '1') {
  Write-Host "   Cac bang da co san tu lan chay truoc, bo qua buoc tao bang (du lieu duoc giu nguyen)." -ForegroundColor Green
} else {
  docker cp (Join-Path $root 'Database\PHARMASOFT_oracle23ai_schema.sql') pharmasoft-oracle:/tmp/PHARMASOFT_oracle23ai_schema.sql | Out-Null
  docker cp (Join-Path $root 'Database\run-schema.sql') pharmasoft-oracle:/tmp/run-schema.sql | Out-Null
  $log = Join-Path $root 'Database\schema-log.txt'
  docker exec -e NLS_LANG=.AL32UTF8 pharmasoft-oracle sqlplus -s "pharmasoft/$appPw@//localhost:1521/FREEPDB1" "@/tmp/run-schema.sql" 2>&1 | Out-File -FilePath $log -Encoding utf8
  $errs = (Select-String -Path $log -Pattern 'ORA-|SP2-' -ErrorAction SilentlyContinue | Measure-Object).Count
  if ($errs -gt 0) { Write-Host "   Co $errs dong loi trong schema-log.txt (app van chay duoc; hay gui file do cho minh de sua)." -ForegroundColor Yellow }
  else { Write-Host "   Schema chay khong loi." -ForegroundColor Green }
}

Write-Host "[5/5] Chay web (lan dau tai goi Oracle.ManagedDataAccess can Internet)..." -ForegroundColor Cyan
$env:Storage__Provider = 'Oracle'
$env:ConnectionStrings__Oracle = "User Id=pharmasoft;Password=$appPw;Data Source=localhost:$port/FREEPDB1"
Write-Host ""
Write-Host "Mo http://localhost:5080  (admin / Admin@123)" -ForegroundColor Green
Write-Host "DBeaver: Host localhost, Port $port, Service name FREEPDB1, User pharmasoft, Password trong Database\.env" -ForegroundColor Green
Set-Location (Join-Path $root 'PharmaSoft.Web')
dotnet run -p:UseOracle=true
