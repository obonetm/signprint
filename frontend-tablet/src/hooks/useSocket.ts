import { useState, useEffect } from 'react';
import { socket } from '../lib/socket';

export function useSocket(tenantId: string | null, isLoggedIn: boolean) {
  const [socketConnected, setSocketConnected] = useState<boolean>(socket.connected);

  // ── Listeners ──
  useEffect(() => {
    // El servidor exige sesión: solo se conecta con departamento Y profesional identificado
    if (tenantId && isLoggedIn) {
      if (!socket.connected) socket.connect();
    } else {
      socket.disconnect();
    }
  }, [tenantId, isLoggedIn]);

  useEffect(() => {
    function onConnect() { 
      setSocketConnected(true);
    }
    
    function onDisconnect() { 
      setSocketConnected(false); 
    }
    
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);

    // Si el socket ya estaba conectado antes de registrar los listeners, actualizamos el estado
    if (socket.connected) {
      setSocketConnected(true);
    }

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
    };
  }, []);

  return { socketConnected };
}
