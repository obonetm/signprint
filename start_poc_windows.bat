@echo off
cd /d "%~dp0"
setlocal EnableDelayedExpansion

:: Configuracion
set "STANDALONE_MODE=true"
set "PORT=3000"
:: Motor PDF: solo escucha en local y exige una clave compartida con el backend (generada en cada arranque)
for /f "delims=" %%i in ('powershell -NoProfile -Command "$b=New-Object byte[] 32;[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b);[Convert]::ToBase64String($b)"') do set "ENGINE_API_KEY=%%i"
:: POC: certificado autofirmado de PRUEBAS (sin validez legal). En produccion: certificado por departamento o de la clinica.
set "ENGINE_DEV_CERT=true"

:: Colores de consola (funciona en Windows 10+)
for /F %%a in ('echo prompt $E ^| cmd') do set "ESC=%%a"

echo %ESC%[1;36m====================================================%ESC%[0m
echo %ESC%[1;36m   CLINICAL PRINT SIGN - WINDOWS STANDALONE MODE    %ESC%[0m
echo %ESC%[1;36m====================================================%ESC%[0m
echo.

:: 1. Averiguar la IP Local
set "LOCAL_IP=localhost"
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /i "IPv4"') do (
    set "IP_TEMP=%%a"
    set "LOCAL_IP=!IP_TEMP: =!"
)

:: 2. Frontend Build
echo %ESC%[1;33m[1/4] Verificando compilacion del Frontend...%ESC%[0m
cd frontend-tablet
if not exist "dist\index.html" (
    echo %ESC%[1;31m      ERROR: Falta la carpeta dist del frontend.%ESC%[0m
) else (
    echo %ESC%[1;32m      Frontend ya esta compilado.%ESC%[0m
)
cd ..

:: 3. Levantar Motor de Python (Microservicio de firmas)
echo %ESC%[1;33m[2/4] Iniciando Motor de Firmas (Python)...%ESC%[0m
cd python-pdf-engine
python -c "import sys; sys.exit(0 if sys.version_info >= (3,11) else 1)" || (
    echo %ESC%[1;31m      ERROR: se requiere Python 3.11 o superior para el motor de firmas.%ESC%[0m
    pause
    exit /b 1
)
if not exist ".venv" (
    echo %ESC%[1;33m      Creando entorno virtual e instalando dependencias...%ESC%[0m
    python -m venv .venv
    call .venv\Scripts\activate.bat
    pip install -r requirements.txt
    deactivate
)
start "Clinical Python Engine" cmd /k "set ENABLE_TSA=false&& call .venv\Scripts\activate.bat&& uvicorn main:app --host 127.0.0.1 --port 8000"
cd ..

:: 4. Levantar Backend en segundo plano
echo %ESC%[1;33m[3/4] Iniciando Servidor Principal (Node.js)...%ESC%[0m
cd backend
if exist "bin\clinical-signature-backend-win.exe" (
    start "Clinical Backend" cmd /k "set STANDALONE_MODE=true&& set PORT=3000&& bin\clinical-signature-backend-win.exe"
) else (
    echo %ESC%[1;31m      ERROR FATAL: No se encuentra clinical-signature-backend-win.exe.%ESC%[0m
)
cd ..

:: Pausa breve para asegurar que el backend levanta y el sqlite arranca
timeout /t 5 /nobreak > nul

:: 5. Levantar Agente de Windows en segundo plano
echo %ESC%[1;33m[4/4] Iniciando Agente de Impresion Local...%ESC%[0m
cd windows-agent
if exist "bin\windows-agent.exe" (
    start "Clinical Agent" cmd /k "set STANDALONE_MODE=true&& bin\windows-agent.exe"
) else (
    echo %ESC%[1;31m      ERROR FATAL: No se encuentra windows-agent.exe.%ESC%[0m
)
cd ..

echo.
echo %ESC%[1;32m====================================================%ESC%[0m
echo %ESC%[1;32m                  SISTEMA LISTO                     %ESC%[0m
echo %ESC%[1;32m====================================================%ESC%[0m
echo.
echo %ESC%[1;37m1. El ordenador (servidor) abrira el panel de control.%ESC%[0m
echo %ESC%[1;37m2. Para acceder desde la TABLET usa esta URL exacta:%ESC%[0m
echo.
echo      %ESC%[1;42;30m http://!LOCAL_IP!:3000 %ESC%[0m
echo.
echo %ESC%[1;37mAsegurate de que la Tablet esta en la misma red Wi-Fi.%ESC%[0m
echo %ESC%[1;36mCierra esta ventana negra cuando desees apagar todo.%ESC%[0m
echo.

:: 5. Abrir Navegador
start http://localhost:3000

:: Esperar a que cierren la consola
pause
