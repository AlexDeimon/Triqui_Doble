import { obtenerSalasDisponibles } from '../services/roomService.js';
import { verifyAuthToken } from '../middlewares/auth.js';
import { handleRoomEvents } from './roomEvents.js';
import { handleGameEvents } from './gameEvents.js';
import { handleDisconnectEvents } from './disconnectEvents.js';
import { handleFriendsEvents, handleUserDisconnect, registrarConexionUsuario } from './friendsEvents.js';

export const socketAuthMiddleware = (socket, next) => {
  try {
    const token = socket.handshake?.auth?.token;
    const payload = verifyAuthToken(token);
    socket.data.username = payload.username;
    socket.data.userId = payload.sub;
    next();
  } catch {
    next(new Error('unauthorized'));
  }
};

export const initializeSockets = (io) => {
  io.use(socketAuthMiddleware);

  io.on('connection', async (socket) => {
    console.log(`Jugador conectado: ${socket.id} (${socket.data.username})`);
    socket.emit('syncTime', Date.now());
    
    socket.on('pingTime', (clientSentAt) => {
      socket.emit('pongTime', { clientSentAt, serverTime: Date.now() });
    });
    
    obtenerSalasDisponibles().then(salas => {
      socket.emit('salasDisponibles', salas);
    });

    await registrarConexionUsuario(io, socket);

    handleRoomEvents(io, socket);
    handleGameEvents(io, socket);
    handleDisconnectEvents(io, socket);
    handleFriendsEvents(io, socket);

    socket.on('disconnect', async () => {
      await handleUserDisconnect(io, socket);
    });
  });
};
