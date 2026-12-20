@echo off
rem ============================================================
rem  Compila y actualiza la Estacion Espacial en el SERVIDOR LOCAL por SSH.
rem  La VPS publica solo hace de "cara" (nginx + HTTPS) y reenvia por el
rem  tunel WireGuard a 10.10.0.2:8091. Este .bat NO toca la VPS.
rem
rem  Hace npm run build en este PC, empaqueta dist\ + servir.mjs + deploy\,
rem  lo sube y ejecuta alli setup-local.sh con sudo.
rem  Solo se alcanza desde la red de casa (192.168.88.x), con clave SSH.
rem ============================================================
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0\.."

where ssh >nul 2>&1 || (echo No se encontro ssh. & pause & exit /b 1)
where npm >nul 2>&1 || (echo No se encontro npm. & pause & exit /b 1)
where tar >nul 2>&1 || (echo No se encontro tar. & pause & exit /b 1)

set "SRV_HOST=192.168.88.232"
set /p "SRV_HOST=IP del servidor local [192.168.88.232]: "
set "SSH_PORT=22"
set /p "SSH_PORT=Puerto SSH [22]: "
set "SRV_USER=robcrack"
set /p "SRV_USER=Usuario SSH [robcrack]: "
set "PUBLIC_URL=https://atack.iot-robotics.cl"

echo.
echo Comprobando la conexion con %SRV_USER%@%SRV_HOST% ...
ssh -p %SSH_PORT% -o BatchMode=yes -o ConnectTimeout=8 -o StrictHostKeyChecking=accept-new %SRV_USER%@%SRV_HOST% "echo conectado a $(hostname)"
if errorlevel 1 (
  echo No se pudo conectar por SSH con clave. Solo se alcanza desde la red de casa ^(192.168.88.x^).
  pause
  exit /b 1
)

echo.
echo ---- Compilando ----
call npm run build
if errorlevel 1 (echo Fallo la compilacion. & pause & exit /b 1)

echo.
echo ---- Empaquetando y subiendo ----
if not exist "deploy\build" mkdir "deploy\build"
tar -czf "deploy\build\atack.tar.gz" --transform "s,^,atack/," dist servidor-local/servir.mjs deploy/setup-local.sh deploy/atack.service 2>nul
if errorlevel 1 (
  rem bsdtar de Windows no tiene --transform: se arma en una carpeta temporal
  if exist "deploy\build\atack" rmdir /s /q "deploy\build\atack"
  mkdir "deploy\build\atack\servidor-local" "deploy\build\atack\deploy"
  xcopy /e /i /q /y dist "deploy\build\atack\dist" >nul
  copy /y servidor-local\servir.mjs "deploy\build\atack\servidor-local\" >nul
  copy /y deploy\setup-local.sh "deploy\build\atack\deploy\" >nul
  copy /y deploy\atack.service "deploy\build\atack\deploy\" >nul
  tar -czf "deploy\build\atack.tar.gz" -C "deploy\build" atack
  if errorlevel 1 (echo No se pudo crear el paquete. & pause & exit /b 1)
)
for %%f in ("deploy\build\atack.tar.gz") do echo Paquete listo: %%~zf bytes

ssh -p %SSH_PORT% -o BatchMode=yes %SRV_USER%@%SRV_HOST% "rm -rf /tmp/atack && cat > /tmp/atack.tar.gz && tar -xzf /tmp/atack.tar.gz -C /tmp atack/deploy && sed -i 's/\r$//' /tmp/atack/deploy/setup-local.sh /tmp/atack/deploy/atack.service" < "deploy\build\atack.tar.gz"
if errorlevel 1 (echo Fallo la subida. & pause & exit /b 1)

echo.
echo ---- Instalando ----
ssh -t -p %SSH_PORT% %SRV_USER%@%SRV_HOST% "sudo bash /tmp/atack/deploy/setup-local.sh /tmp/atack.tar.gz"
if errorlevel 1 (echo La instalacion termino con errores. & pause & exit /b 1)

echo.
echo ---- Comprobando desde internet (VPS -^> tunel -^> servidor local) ----
where curl >nul 2>&1 || goto done
for /f "delims=" %%i in ('curl -s -o nul -m 15 -w "%%{http_code}" "%PUBLIC_URL%/"') do set "CODE=%%i"
echo      %PUBLIC_URL%/ respondio HTTP %CODE%

:done
echo.
echo Listo: %PUBLIC_URL%
pause
