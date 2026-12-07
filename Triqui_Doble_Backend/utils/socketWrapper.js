import { SOCKET_ERROR_EVENT } from './constants.js';

export const socketWrapper = (socket, fn) => async (...args) => {
  try {
    await fn(...args);
  } catch (error) {
    console.error(`[Socket Error - ID ${socket.id}]:`, error.message);
    socket.emit(SOCKET_ERROR_EVENT, 'Ocurrió un error inesperado en el servidor.');
  }
};
