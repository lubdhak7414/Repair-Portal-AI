// src/context/socket.provider.jsx
import { useState, useEffect } from 'react';
import { SocketContext } from './socket.context';
import { io } from 'socket.io-client';
import { useAuth } from './AuthContext';

export const SocketProvider = ({ children }) => {
  const [socket, setSocket] = useState(null);
  const socketUrl = import.meta.env.VITE_SOCKET_URL || 'http://localhost:3000';

  const { token } = useAuth();

  useEffect(() => {
    if (!token) return;

    const socketInstance = io(socketUrl, {
      reconnection: true,
      reconnectionAttempts: 5,
      reconnectionDelay: 1000,
      transports: ['websocket'],
      auth: { token },
    });

    socketInstance.on('connect', () => {
      console.log('Socket connected');
      setSocket(socketInstance);
    });
    socketInstance.on('connect_error', (err) => {
      console.error('Socket connection error:', err);
    });

    return () => {
      socketInstance.disconnect();
      setSocket(null);
    };
  }, [socketUrl, token]);

  return (
    <SocketContext.Provider value={socket}>
      {children}
    </SocketContext.Provider>
  );
};