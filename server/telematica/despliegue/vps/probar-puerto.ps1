# Prueba DESDE FUERA del VPS que el receptor Teltonika escucha y contesta.
#
# Ejecutar en Windows, conectado a una red que NO sea la del VPS (lo mejor:
# el movil compartiendo datos), con:
#
#   powershell -ExecutionPolicy Bypass -File probar-puerto.ps1
#
# Manda el saludo de un IMEI de PRUEBA que no esta autorizado
# (000000000005027) y espera la respuesta del protocolo Teltonika:
#   0x00 -> el receptor esta en marcha, es accesible desde Internet y ha
#           consultado la base para rechazar el IMEI. Es lo CORRECTO.
#   0x01 -> el IMEI de prueba esta autorizado: no deberia. Avisar.
#   nada -> conecta pero no contesta: el receptor no llega a la base de datos.
# No manda ningun dato AVL: no se guarda nada salvo la fila del rechazo, que
# sirve para comprobar en Supabase que la base recibe lo del receptor.
#
# Solo caracteres ASCII a proposito: PowerShell 5.1 lee los .ps1 sin BOM
# como ANSI y estropearia las tildes.
param(
  [string]$Servidor = "139.99.44.60",
  [int]$Puerto = 5027,
  [string]$Imei = "000000000005027"
)

$cliente = New-Object System.Net.Sockets.TcpClient
try {
  $intento = $cliente.BeginConnect($Servidor, $Puerto, $null, $null)
  if (-not $intento.AsyncWaitHandle.WaitOne(10000)) {
    Write-Host "FALLO: sin respuesta en 10 s. El puerto esta filtrado (cortafuegos de OVH o UFW)." -ForegroundColor Red
    exit 1
  }
  $cliente.EndConnect($intento)
  Write-Host "Conexion TCP abierta con ${Servidor}:${Puerto}."

  $flujo = $cliente.GetStream()
  $flujo.ReadTimeout = 15000
  $saludo = [byte[]](0x00, 0x0F) + [System.Text.Encoding]::ASCII.GetBytes($Imei)
  $flujo.Write($saludo, 0, $saludo.Length)

  try { $respuesta = $flujo.ReadByte() } catch { $respuesta = -2 }
  switch ($respuesta) {
    0 { Write-Host "CORRECTO: el receptor contesta 0x00 (IMEI de prueba rechazado)." -ForegroundColor Green
        Write-Host ("Hora: " + (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd HH:mm:ss") + " UTC") }
    1 { Write-Host "ATENCION: contesta 0x01, el IMEI de prueba esta autorizado. No sigas y avisa." -ForegroundColor Yellow; exit 2 }
    -1 { Write-Host "FALLO: conecta pero cierra sin contestar. El receptor no llega a la base de datos." -ForegroundColor Red; exit 1 }
    -2 { Write-Host "FALLO: conecta pero no contesta en 15 s." -ForegroundColor Red; exit 1 }
    default { Write-Host "FALLO: respuesta inesperada ($respuesta). Otro programa escucha en ese puerto?" -ForegroundColor Red; exit 1 }
  }
}
catch {
  Write-Host ("FALLO: " + $_.Exception.Message) -ForegroundColor Red
  Write-Host "Si dice 'rechazada' o 'refused': nada escucha en el puerto (receptor parado o UFW)."
  exit 1
}
finally {
  $cliente.Close()
}
