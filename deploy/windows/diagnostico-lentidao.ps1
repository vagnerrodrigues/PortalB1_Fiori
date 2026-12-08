<#
  Resumo das linhas "lento" do log do Portal B1, por rota: quantidade, media, p95 e maximo (ms).
  Uso:  powershell -ExecutionPolicy Bypass -File C:\PortalB1\deploy\windows\diagnostico-lentidao.ps1
        ... -Desde 2026-12-09          (so linhas com data a partir desse dia)
        ... -Desde "2026-12-09 08:00"  (a partir desse horario)
  Linhas antigas, sem data, entram so quando -Desde nao e informado.
#>
param([string]$Desde = "", [string]$InstallDir = "C:\PortalB1", [int]$Top = 25)

$logs = Join-Path $InstallDir "logs"
$files = @("portal.out.log", "service.log") | ForEach-Object { Join-Path $logs $_ } | Where-Object { Test-Path $_ }
if (-not $files) { Write-Host "Nenhum log encontrado em $logs" -ForegroundColor Yellow; exit 1 }

$re = '^(?:\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\] )?\[(sl|api)\] lento: (\d+) ms (\S+) (\S+)'
$min = ""
if ($Desde -and $Desde.Length -le 10) { $min = "$Desde 00:00:00" } elseif ($Desde -and $Desde.Length -eq 16) { $min = "${Desde}:00" } elseif ($Desde) { $min = $Desde }

$rows = foreach ($f in $files) {
  Get-Content $f | ForEach-Object {
    $m = [regex]::Match($_, $re)
    if ($m.Success) {
      $ts = $m.Groups[1].Value
      if ($min -and (-not $ts -or $ts -lt $min)) { return }
      [pscustomobject]@{
        Hora = $ts; Tipo = $m.Groups[2].Value; Ms = [int]$m.Groups[3].Value
        Rota = ("$($m.Groups[4].Value) $($m.Groups[5].Value)" -replace '\(\d+\)', '(n)' -replace '/\d+', '/n')
      }
    }
  }
}
$rows = @($rows)
$periodo = if ($Desde) { "desde $min" } else { "todo o log" }
Write-Host "Linhas lentas ($periodo): $($rows.Count)" -ForegroundColor Cyan
if (-not $rows.Count) { exit 0 }
$comData = @($rows | Where-Object { $_.Hora } | Sort-Object Hora)
if ($comData.Count) { Write-Host "Periodo com data: $($comData[0].Hora) a $($comData[-1].Hora)" }

$rows | Group-Object Tipo, Rota | ForEach-Object {
  $v = @($_.Group.Ms | Sort-Object)
  [pscustomobject]@{
    Rota = $_.Name; Qtde = $_.Count
    Media = [int]($v | Measure-Object -Average).Average
    P95 = $v[[math]::Floor(($v.Count - 1) * 0.95)]; Max = $v[-1]
    TotalSeg = [int](($v | Measure-Object -Sum).Sum / 1000)
  }
} | Sort-Object TotalSeg -Descending | Select-Object -First $Top | Format-Table -AutoSize | Out-String -Width 200

Get-Content $files | Select-String 'indisponivel|indispon|not accessible' | ForEach-Object { $_.Line } | Select-Object -Unique -First 5
