#!/bin/bash

export STANDALONE_MODE=true
export PORT=3000
export PYTHON_ENGINE_URL=http://localhost:8000

echo "===================================================="
echo "   CLINICAL PRINT SIGN - MAC/LINUX STANDALONE MODE  "
echo "===================================================="
echo ""

# 1. Averiguar la IP Local
LOCAL_IP=$(ipconfig getifaddr en0 || ipconfig getifaddr en1 || hostname -I | awk '{print $1}')
if [ -z "$LOCAL_IP" ]; then
    LOCAL_IP="127.0.0.1"
fi

# 2. Frontend Build
echo -e "\033[1;33m[1/4] Verificando compilación del Frontend...\033[0m"
cd frontend-tablet
if [ ! -d "dist" ]; then
    echo -e "\033[1;33m      Compilando frontend por primera vez...\033[0m"
    npm install
    npm run build
else
    echo -e "\033[1;32m      Frontend ya está compilado.\033[0m"
fi
cd ..

# 3. Levantar Motor de Python (Microservicio de firmas)
echo -e "\033[1;33m[2/4] Iniciando Motor de Firmas (Python)...\033[0m"
cd python-pdf-engine
# Las dependencias (parcheadas, ver requirements.txt) requieren Python >= 3.11
PY=python3
for candidate in python3.13 python3.12 python3.11; do
    if command -v "$candidate" >/dev/null 2>&1; then PY="$candidate"; break; fi
done
if ! "$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)'; then
    echo -e "\033[1;31m      ERROR: se requiere Python 3.11 o superior (encontrado: $($PY --version 2>&1)).\033[0m"
    exit 1
fi
if [ -d ".venv" ] && ! .venv/bin/python -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' 2>/dev/null; then
    echo -e "\033[1;31m      ERROR: .venv usa un Python antiguo con dependencias sin parchear. Bórralo (rm -rf python-pdf-engine/.venv) y vuelve a ejecutar.\033[0m"
    exit 1
fi
if [ ! -d ".venv" ]; then
    echo -e "\033[1;33m      Creando entorno virtual e instalando dependencias...\033[0m"
    "$PY" -m venv .venv
    source .venv/bin/activate
    pip install -r requirements.txt
else
    source .venv/bin/activate
fi
# Matar procesos en puerto 8000 si existen
lsof -i :8000 -t | xargs kill -9 2>/dev/null
export ENABLE_TSA=false
# El motor solo escucha en local y exige la clave compartida con el backend
export ENGINE_API_KEY=$(openssl rand -hex 32)
# POC: certificado autofirmado de PRUEBAS (sin validez legal). En producción: ENGINE_CERT_FILE o certificado por departamento.
export ENGINE_DEV_CERT=true
uvicorn main:app --host 127.0.0.1 --port 8000 &
PYTHON_PID=$!
deactivate
cd ..

# 4. Levantar Backend en segundo plano
echo -e "\033[1;33m[3/4] Iniciando Servidor Principal (Node.js)...\033[0m"
cd backend
if [ ! -d "node_modules" ]; then
    npm install
fi
# Siempre recompilar el backend por si hubo cambios
npm run build

# Matar procesos en puerto 3000 si existen
lsof -i :3000 -t | xargs kill -9 2>/dev/null
npm start &
BACKEND_PID=$!
cd ..

# Pausa breve
sleep 3

# 5. Levantar Agente en segundo plano
echo -e "\033[1;33m[4/4] Iniciando Agente de Impresión Local...\033[0m"
cd windows-agent
if [ ! -d "node_modules" ]; then
    npm install
fi
node agent.js &
AGENT_PID=$!
cd ..

echo ""
echo -e "\033[1;32m====================================================\033[0m"
echo -e "\033[1;32m                  SISTEMA LISTO                     \033[0m"
echo -e "\033[1;32m====================================================\033[0m"
echo ""
echo -e "\033[1;37m1. El ordenador (servidor) abrirá el panel de control.\033[0m"
echo -e "\033[1;37m2. Para acceder desde la TABLET usa esta URL exacta:\033[0m"
echo ""
echo -e "\033[1;42;30m http://${LOCAL_IP}:3000 \033[0m"
echo ""
echo -e "\033[1;37mAsegúrate de que la Tablet está en la misma red Wi-Fi.\033[0m"
echo -e "\033[1;36mPresiona CTRL+C para apagar todo.\033[0m"
echo ""

# 5. Abrir Navegador
open http://localhost:3000 || xdg-open http://localhost:3000

# Esperar a interrupción para matar los procesos hijos
trap "kill $BACKEND_PID $AGENT_PID $PYTHON_PID" EXIT
wait
