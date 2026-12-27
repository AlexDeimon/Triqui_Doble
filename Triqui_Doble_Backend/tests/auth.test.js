import { describe, it, expect, vi, beforeEach } from 'vitest';
import { requireAuth, signAuthToken, verifyAuthToken } from '../middlewares/auth.js';
import { socketAuthMiddleware } from '../sockets/socketManager.js';
import { handleRoomEvents } from '../sockets/roomEvents.js';
import { actualizarPerfil, enviarSolicitudAmistad } from '../controllers/user.js';

const { redisMock } = vi.hoisted(() => ({
  redisMock: {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue('OK'),
    del: vi.fn().mockResolvedValue(1),
    keys: vi.fn().mockResolvedValue([])
  }
}));

vi.mock('../config/db.js', () => ({
  redisClient: redisMock,
  connectDB: vi.fn()
}));

vi.mock('../models/user.js', () => ({
  Usuario: {
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
    updateOne: vi.fn()
  }
}));

vi.mock('../models/game.js', () => ({
  Partidas: {}
}));

const crearResMock = () => {
  const res = {
    statusCode: 200,
    body: null,
    status: vi.fn((code) => {
      res.statusCode = code;
      return res;
    }),
    json: vi.fn((data) => {
      res.body = data;
      return res;
    })
  };
  return res;
};

describe('Autenticación JWT y Autorización', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.JWT_SECRET = 'clave-secreta-de-prueba-super-segura-32bytes';
  });

  it('firma y verifica correctamente un JWT con id y username', () => {
    const token = signAuthToken({ _id: '507f1f77bcf86cd799439011', username: 'Diego' });
    const payload = verifyAuthToken(token);

    expect(payload.sub).toBe('507f1f77bcf86cd799439011');
    expect(payload.username).toBe('Diego');
  });

  it('requireAuth responde 401 si falta el header Bearer o el token es inválido', () => {
    const next = vi.fn();

    const resSinHeader = crearResMock();
    requireAuth({ headers: {} }, resSinHeader, next);
    expect(resSinHeader.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();

    const resTokenMalo = crearResMock();
    requireAuth({ headers: { authorization: 'Bearer token.falso.123' } }, resTokenMalo, next);
    expect(resTokenMalo.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('requireAuth inyecta req.user y llama next() cuando el token es válido', () => {
    const token = signAuthToken({ _id: 'uid-1', username: 'Diego' });
    const req = { headers: { authorization: `Bearer ${token}` } };
    const res = crearResMock();
    const next = vi.fn();

    requireAuth(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.user).toEqual({ id: 'uid-1', username: 'Diego' });
  });

  it('socketAuthMiddleware rechaza sin token ("unauthorized") y autentica con token válido', () => {
    const nextInvalido = vi.fn();
    socketAuthMiddleware({ handshake: { auth: {} }, data: {} }, nextInvalido);
    expect(nextInvalido).toHaveBeenCalledWith(expect.objectContaining({ message: 'unauthorized' }));

    const token = signAuthToken({ _id: 'uid-2', username: 'Ana' });
    const socketValido = { handshake: { auth: { token } }, data: {} };
    const nextValido = vi.fn();
    socketAuthMiddleware(socketValido, nextValido);

    expect(nextValido).toHaveBeenCalledWith();
    expect(socketValido.data.username).toBe('Ana');
    expect(socketValido.data.userId).toBe('uid-2');
  });

  it('rechaza con 403 si un usuario autenticado intenta modificar el perfil o enviar amistad como otro', async () => {
    const resPerfil = crearResMock();
    await actualizarPerfil(
      { user: { username: 'Atacante' }, body: { username: 'Victima', profileImage: '🤖' } },
      resPerfil
    );
    expect(resPerfil.status).toHaveBeenCalledWith(403);

    const resAmigo = crearResMock();
    await enviarSolicitudAmistad(
      { user: { username: 'Atacante' }, body: { usernameOrigen: 'Victima', usernameDestino: 'Ana' } },
      resAmigo
    );
    expect(resAmigo.status).toHaveBeenCalledWith(403);
  });

  it('reconectar ignora el username del payload e impide secuestrar el asiento de otro jugador', async () => {
    const partida = {
      sala: 'SALA_SEC',
      estado: 'jugando',
      jugadores: { X: 'sock-victima', O: 'sock-o' },
      usernames: { X: 'Victima', O: 'Otro' },
      espectadores: []
    };
    redisMock.get.mockResolvedValueOnce(JSON.stringify(partida));

    const handlers = {};
    const mockSocket = {
      id: 'sock-atacante',
      data: { username: 'Atacante' },
      rooms: new Set(['sock-atacante']),
      on: vi.fn((ev, fn) => { handlers[ev] = fn; }),
      emit: vi.fn(),
      join: vi.fn(),
      leave: vi.fn()
    };
    const mockIo = { to: vi.fn(() => ({ emit: vi.fn() })), emit: vi.fn() };

    handleRoomEvents(mockIo, mockSocket);
    await handlers['reconectar']({ roomId: 'SALA_SEC', username: 'Victima' });

    const savedState = JSON.parse(redisMock.set.mock.calls[0][1]);
    expect(savedState.jugadores.X).toBe('sock-victima');
    expect(mockSocket.emit).toHaveBeenCalledWith('salaUnida', {
      roomId: 'SALA_SEC',
      jugador: 'Espectador'
    });
  });
});
