import { describe, it, expect, vi, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { enviarSolicitudAmistad, aceptarSolicitudAmistad, rechazarSolicitudAmistad, eliminarAmigo } from '../controllers/user.js';

const { findOneMock, updateOneMock, sessionMock } = vi.hoisted(() => {
  const sMock = {
    withTransaction: vi.fn(async (cb) => await cb()),
    endSession: vi.fn().mockResolvedValue(undefined)
  };
  return {
    findOneMock: vi.fn(),
    updateOneMock: vi.fn(),
    sessionMock: sMock
  };
});

vi.mock('../models/user.js', () => ({
  Usuario: {
    findOne: findOneMock,
    updateOne: updateOneMock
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

describe('Controlador de Amistades · Transacciones y atomicidad (T-17 / B-08)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(mongoose, 'startSession').mockResolvedValue(sessionMock);
  });

  describe('enviarSolicitudAmistad', () => {
    it('rechaza con 400 si origen y destino son el mismo usuario', async () => {
      const res = crearResMock();
      await enviarSolicitudAmistad({ body: { usernameOrigen: 'Diego', usernameDestino: 'Diego' } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.body.msg).toContain('ti mismo');
      expect(mongoose.startSession).not.toHaveBeenCalled();
    });

    it('devuelve 404 y cierra sesión si el origen o destino no existen', async () => {
      findOneMock.mockResolvedValueOnce(null).mockResolvedValueOnce({ _id: 'id-dest' });
      const res = crearResMock();

      await enviarSolicitudAmistad({ body: { usernameOrigen: 'NoExiste', usernameDestino: 'Ana' } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.body.msg).toBe('Usuario no encontrado');
      expect(updateOneMock).not.toHaveBeenCalled();
      expect(sessionMock.endSession).toHaveBeenCalledTimes(1);
    });

    it('inserta la relación en ambos usuarios dentro de la transacción usando guarda $ne', async () => {
      findOneMock
        .mockResolvedValueOnce({ _id: 'id-diego' })
        .mockResolvedValueOnce({ _id: 'id-ana' });
      updateOneMock
        .mockResolvedValueOnce({ modifiedCount: 1 })
        .mockResolvedValueOnce({ modifiedCount: 1 });

      const res = crearResMock();
      await enviarSolicitudAmistad({ body: { usernameOrigen: 'Diego', usernameDestino: 'Ana' } }, res);

      expect(updateOneMock).toHaveBeenNthCalledWith(
        1,
        { _id: 'id-diego', 'amigos.username': { $ne: 'Ana' } },
        { $push: { amigos: { usuario: 'id-ana', username: 'Ana', estado: 'solicitado' } } },
        { session: sessionMock }
      );
      expect(updateOneMock).toHaveBeenNthCalledWith(
        2,
        { _id: 'id-ana', 'amigos.username': { $ne: 'Diego' } },
        { $push: { amigos: { usuario: 'id-diego', username: 'Diego', estado: 'pendiente' } } },
        { session: sessionMock }
      );
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ msg: 'Solicitud enviada' });
      expect(sessionMock.endSession).toHaveBeenCalledTimes(1);
    });

    it('rechaza con 400 si una petición concurrente ya insertó la relación en destino (modifiedCount === 0)', async () => {
      findOneMock
        .mockResolvedValueOnce({ _id: 'id-diego' })
        .mockResolvedValueOnce({ _id: 'id-ana' });
      updateOneMock
        .mockResolvedValueOnce({ modifiedCount: 1 })
        .mockResolvedValueOnce({ modifiedCount: 0 });

      const res = crearResMock();
      await enviarSolicitudAmistad({ body: { usernameOrigen: 'Diego', usernameDestino: 'Ana' } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.body.msg).toContain('relación pendiente o existente');
      expect(sessionMock.endSession).toHaveBeenCalledTimes(1);
    });
  });

  describe('aceptarSolicitudAmistad', () => {
    it('devuelve 404 si no existe una solicitud pendiente real entre ambos usuarios', async () => {
      findOneMock
        .mockResolvedValueOnce({ _id: 'id-ana' })
        .mockResolvedValueOnce({ _id: 'id-diego' });
      updateOneMock.mockResolvedValueOnce({ modifiedCount: 0 });

      const res = crearResMock();
      await aceptarSolicitudAmistad({ body: { usernameAcepta: 'Ana', usernameAmigo: 'Diego' } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.body.msg).toBe('Solicitud de amistad no encontrada');
      expect(updateOneMock).toHaveBeenCalledTimes(1);
      expect(sessionMock.endSession).toHaveBeenCalledTimes(1);
    });

    it('actualiza ambos lados a "aceptado" atómicamente con $elemMatch dentro de la transacción', async () => {
      findOneMock
        .mockResolvedValueOnce({ _id: 'id-ana' })
        .mockResolvedValueOnce({ _id: 'id-diego' });
      updateOneMock
        .mockResolvedValueOnce({ modifiedCount: 1 })
        .mockResolvedValueOnce({ modifiedCount: 1 });

      const res = crearResMock();
      await aceptarSolicitudAmistad({ body: { usernameAcepta: 'Ana', usernameAmigo: 'Diego' } }, res);

      expect(updateOneMock).toHaveBeenNthCalledWith(
        1,
        { _id: 'id-ana', amigos: { $elemMatch: { username: 'Diego', estado: 'pendiente' } } },
        { $set: { 'amigos.$.estado': 'aceptado' } },
        { session: sessionMock }
      );
      expect(updateOneMock).toHaveBeenNthCalledWith(
        2,
        { _id: 'id-diego', amigos: { $elemMatch: { username: 'Ana', estado: 'solicitado' } } },
        { $set: { 'amigos.$.estado': 'aceptado' } },
        { session: sessionMock }
      );
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ msg: 'Solicitud aceptada' });
    });
  });

  describe('rechazarSolicitudAmistad y eliminarAmigo', () => {
    it('ejecuta $pull en ambos usuarios dentro de la misma transacción', async () => {
      updateOneMock.mockResolvedValue({ modifiedCount: 1 });

      const resRechazo = crearResMock();
      await rechazarSolicitudAmistad({ body: { usernameRechaza: 'Ana', usernameAmigo: 'Diego' } }, resRechazo);
      expect(resRechazo.body).toEqual({ msg: 'Solicitud rechazada' });

      const resEliminar = crearResMock();
      await eliminarAmigo({ body: { usernameSolicita: 'Ana', usernameAmigo: 'Diego' } }, resEliminar);
      expect(resEliminar.body).toEqual({ msg: 'Amigo eliminado' });

      expect(updateOneMock).toHaveBeenCalledTimes(4);
      expect(sessionMock.endSession).toHaveBeenCalledTimes(2);
    });
  });
});
