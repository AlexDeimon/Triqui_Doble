import mongoose from 'mongoose';
import { Usuario } from '../models/user.js';
import { Partidas } from '../models/game.js';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { signAuthToken } from '../middlewares/auth.js';

const resolverActorAutenticado = (req, bodyUsername) => {
  if (!req.user?.username) return bodyUsername;
  if (bodyUsername !== undefined && bodyUsername !== req.user.username) {
    return null;
  }
  return req.user.username;
};

const escapeRegExp = (str = '') => String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

class FriendTxError extends Error {
  constructor(status, msg) {
    super(msg);
    this.status = status;
  }
}

const runFriendTransaction = async (res, fn) => {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(() => fn(session));
    return true;
  } catch (error) {
    if (error instanceof FriendTxError) {
      res.status(error.status).json({ msg: error.message });
      return false;
    }
    throw error;
  } finally {
    await session.endSession();
  }
};

const removerRelacionAmistad = (res, userA, userB) =>
  runFriendTransaction(res, async (session) => {
    await Usuario.updateOne(
      { username: userA },
      { $pull: { amigos: { username: userB } } },
      { session }
    );
    await Usuario.updateOne(
      { username: userB },
      { $pull: { amigos: { username: userA } } },
      { session }
    );
  });

const usernameSchema = z.string().trim().min(3).max(10).regex(/^[a-zA-Z0-9_]+$/);

const registroSchema = z.object({
  username: z.string({ error: 'El nombre de usuario es requerido' }).trim()
    .min(3, 'El nombre de usuario debe tener al menos 3 caracteres').max(10, 'El nombre de usuario no debe superar los 10 caracteres')
    .regex(/^[a-zA-Z0-9_]+$/, 'El nombre de usuario solo puede contener letras, números y guion bajo'),
  password: z.string({ error: 'La contraseña es requerida' }).min(6, 'La contraseña debe tener al menos 6 caracteres').max(30, 'La contraseña no debe superar los 30 caracteres')
});

const loginSchema = z.object({
  username: z.string({ error: 'El nombre de usuario es requerido' }).trim(),
  password: z.string({ error: 'La contraseña es requerida' })
});

export const registrar = async (req, res) => {
  const parseResult = registroSchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(400).json({ msg: parseResult.error.issues[0].message });
  }

  const { username, password } = parseResult.data;
  let user = await Usuario.findOne({ username });
  if (user) return res.status(400).json({ msg: 'El usuario ya existe' });

  const salt = await bcrypt.genSalt(10);
  const hashedPassword = await bcrypt.hash(password, salt);

  user = new Usuario({ username, password: hashedPassword });
  await user.save();
  res.json({ msg: 'Usuario creado', userId: user._id });
};

export const login = async (req, res) => {
  const parseResult = loginSchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(400).json({ msg: parseResult.error.issues[0].message });
  }

  const { username, password } = parseResult.data;
  const user = await Usuario.findOne({ username }).select('+password');
  if (!user) {
    await bcrypt.compare(password, '');
    return res.status(400).json({ msg: 'Credenciales inválidas' });
  }

  const isMatch = await bcrypt.compare(password, user.password);
  if (!isMatch) {
    return res.status(400).json({ msg: 'Credenciales inválidas' });
  }

  const token = signAuthToken(user);
  res.json({ msg: 'Login exitoso', username: user.username, token });
};

export const actualizarEstadisticas = async (username, resultado, puntaje) => {
  const user = await Usuario.findOne({ username });
  if (!user) return;

  if (resultado === 'G') {
    user.estadisticas.partidasGanadas = (user.estadisticas.partidasGanadas || 0) + 1;
    user.estadisticas.rachaActual = (user.estadisticas.rachaActual || 0) + 1;
    if (user.estadisticas.rachaActual > (user.estadisticas.recordRacha || 0)) {
      user.estadisticas.recordRacha = user.estadisticas.rachaActual;
    }
  } else if (resultado === 'P') {
    user.estadisticas.partidasPerdidas = (user.estadisticas.partidasPerdidas || 0) + 1;
    user.estadisticas.rachaActual = 0;
  } else if (resultado === 'E') {
    user.estadisticas.partidasEmpatadas = (user.estadisticas.partidasEmpatadas || 0) + 1;
  }

  if (puntaje > 0) {
    user.estadisticas.puntaje = (user.estadisticas.puntaje || 0) + puntaje;
  }

  await user.save();
};

export const ranking = async (req, res) => {
  const top = await Usuario.find({ 'estadisticas.puntaje': { $gt: 0 } })
  .sort({ 'estadisticas.puntaje': -1 }).limit(50)
  .select('username profileImage estadisticas').lean();
  res.json(top);
};

export const historialJugador = async (req, res) => {
  const parsed = usernameSchema.safeParse(req.params.username);
  if (!parsed.success) return res.status(400).json({ msg: 'Usuario inválido' });
  const username = parsed.data;

  const regex = new RegExp(`(^|,)${escapeRegExp(username)}(,|$)`);
  const historial = await Partidas.find({
    $or: [{ jugadorX: regex }, { jugadorO: regex }]
  }).sort({ fecha: -1 });
  res.json(historial);
};

export const buscarUsuarios = async (req, res) => {
  const { query, requester: paramRequester } = req.params;
  const requester = resolverActorAutenticado(req, paramRequester);
  if (requester === null) {
    return res.status(403).json({ msg: 'No autorizado' });
  }
  if (typeof query !== 'string' || typeof requester !== 'string' || query.length > 20) {
    return res.status(400).json({ msg: 'Parámetros inválidos' });
  }

  const user = await Usuario.findOne({ username: requester });
  const amigosUsernames = user ? user.amigos.map(a => a.username) : [];

  const users = await Usuario.find({ 
    $and: [
      { username: { $regex: escapeRegExp(query), $options: 'i' } },
      { username: { $nin: [requester, ...amigosUsernames] } }
    ]
  }).limit(10).select('username');
  res.json(users);
};

export const enviarSolicitudAmistad = async (req, res) => {
  const body = req.body ?? {};
  const actor = resolverActorAutenticado(req, body.usernameOrigen);
  if (actor === null) return res.status(403).json({ msg: 'No autorizado' });

  const parsed = z.object({ usernameOrigen: usernameSchema, usernameDestino: usernameSchema }).safeParse({
    usernameOrigen: actor,
    usernameDestino: body.usernameDestino
  });
  if (!parsed.success) return res.status(400).json({ msg: 'Datos inválidos' });
  const { usernameOrigen, usernameDestino } = parsed.data;

  if (usernameOrigen === usernameDestino) return res.status(400).json({ msg: 'No puedes agregarte a ti mismo' });

  const ok = await runFriendTransaction(res, async (session) => {
    const origen = await Usuario.findOne({ username: usernameOrigen }, '_id', { session });
    const destino = await Usuario.findOne({ username: usernameDestino }, '_id', { session });

    if (!origen || !destino) throw new FriendTxError(404, 'Usuario no encontrado');

    const resOrigen = await Usuario.updateOne(
      { _id: origen._id, 'amigos.username': { $ne: usernameDestino } },
      { $push: { amigos: { usuario: destino._id, username: usernameDestino, estado: 'solicitado' } } },
      { session }
    );
    if (resOrigen.modifiedCount === 0) {
      throw new FriendTxError(400, 'Ya hay una relación pendiente o existente');
    }

    const resDestino = await Usuario.updateOne(
      { _id: destino._id, 'amigos.username': { $ne: usernameOrigen } },
      { $push: { amigos: { usuario: origen._id, username: usernameOrigen, estado: 'pendiente' } } },
      { session }
    );
    if (resDestino.modifiedCount === 0) {
      throw new FriendTxError(400, 'Ya hay una relación pendiente o existente');
    }
  });

  if (ok) res.json({ msg: 'Solicitud enviada' });
};

export const aceptarSolicitudAmistad = async (req, res) => {
  const body = req.body ?? {};
  const actor = resolverActorAutenticado(req, body.usernameAcepta);
  if (actor === null) return res.status(403).json({ msg: 'No autorizado' });

  const parsed = z.object({ usernameAcepta: usernameSchema, usernameAmigo: usernameSchema }).safeParse({
    usernameAcepta: actor,
    usernameAmigo: body.usernameAmigo
  });
  if (!parsed.success) return res.status(400).json({ msg: 'Datos inválidos' });
  const { usernameAcepta, usernameAmigo } = parsed.data;

  if (usernameAcepta === usernameAmigo) return res.status(400).json({ msg: 'Datos inválidos' });

  const ok = await runFriendTransaction(res, async (session) => {
    const acepta = await Usuario.findOne({ username: usernameAcepta }, '_id', { session });
    const amigo = await Usuario.findOne({ username: usernameAmigo }, '_id', { session });
    if (!acepta || !amigo) throw new FriendTxError(404, 'Usuario no encontrado');

    const resAcepta = await Usuario.updateOne(
      { _id: acepta._id, amigos: { $elemMatch: { username: usernameAmigo, estado: 'pendiente' } } },
      { $set: { 'amigos.$.estado': 'aceptado' } },
      { session }
    );
    if (resAcepta.modifiedCount === 0) {
      throw new FriendTxError(404, 'Solicitud de amistad no encontrada');
    }

    const resAmigo = await Usuario.updateOne(
      { _id: amigo._id, amigos: { $elemMatch: { username: usernameAcepta, estado: 'solicitado' } } },
      { $set: { 'amigos.$.estado': 'aceptado' } },
      { session }
    );
    if (resAmigo.modifiedCount === 0) {
      throw new FriendTxError(404, 'Solicitud de amistad no encontrada');
    }
  });

  if (ok) res.json({ msg: 'Solicitud aceptada' });
};

export const rechazarSolicitudAmistad = async (req, res) => {
  const body = req.body ?? {};
  const actor = resolverActorAutenticado(req, body.usernameRechaza);
  if (actor === null) return res.status(403).json({ msg: 'No autorizado' });

  const parsed = z.object({ usernameRechaza: usernameSchema, usernameAmigo: usernameSchema }).safeParse({
    usernameRechaza: actor,
    usernameAmigo: body.usernameAmigo
  });
  if (!parsed.success) return res.status(400).json({ msg: 'Datos inválidos' });
  const { usernameRechaza, usernameAmigo } = parsed.data;

  const ok = await removerRelacionAmistad(res, usernameRechaza, usernameAmigo);
  if (ok) res.json({ msg: 'Solicitud rechazada' });
};

export const eliminarAmigo = async (req, res) => {
  const body = req.body ?? {};
  const actor = resolverActorAutenticado(req, body.usernameSolicita);
  if (actor === null) return res.status(403).json({ msg: 'No autorizado' });

  const parsed = z.object({ usernameSolicita: usernameSchema, usernameAmigo: usernameSchema }).safeParse({
    usernameSolicita: actor,
    usernameAmigo: body.usernameAmigo
  });
  if (!parsed.success) return res.status(400).json({ msg: 'Datos inválidos' });
  const { usernameSolicita, usernameAmigo } = parsed.data;

  const ok = await removerRelacionAmistad(res, usernameSolicita, usernameAmigo);
  if (ok) res.json({ msg: 'Amigo eliminado' });
};

export const obtenerAmigos = async (req, res) => {
  const actor = resolverActorAutenticado(req, req.params.username);
  if (actor === null) return res.status(403).json({ msg: 'No autorizado' });

  const parsed = usernameSchema.safeParse(actor);
  if (!parsed.success) return res.status(400).json({ msg: 'Usuario inválido' });
  const username = parsed.data;

  const user = await Usuario.findOne({ username });
  if (!user) return res.status(404).json({ msg: 'Usuario no encontrado' });
  res.json(user.amigos || []);
};

export const obtenerPerfil = async (req, res) => {
  const parsed = usernameSchema.safeParse(req.params.username);
  if (!parsed.success) return res.status(400).json({ msg: 'Usuario inválido' });
  const username = parsed.data;

  const user = await Usuario.findOne({ username });
  if (!user) return res.status(404).json({ msg: 'Usuario no encontrado' });

  let allUsers = await Usuario.find().sort({ 'estadisticas.puntaje': -1 });
  allUsers = allUsers.filter(user => user.estadisticas.puntaje !== 0);
  let rank = 'Sin clasificar';
  if (allUsers.findIndex(u => u.username === username) != -1)
    rank = allUsers.findIndex(u => u.username === username) + 1;

  const regex = new RegExp(`(^|,)${escapeRegExp(username)}(,|$)`);
  const historial = await Partidas.find({
    $or: [{ jugadorX: regex }, { jugadorO: regex }]
  });

  const opponents = {};
  historial.forEach(p => {
    let opponent;
    if (p.jugadorX.split(',').includes(username)) {
      opponent = p.jugadorO;
    } else {
      opponent = p.jugadorX;
    }

    const ops = opponent.split(',');
    ops.forEach(op => {
      if (op && op !== username) {
        opponents[op] = (opponents[op] || 0) + 1;
      }
    });
  });

  let rival = 'Ninguno';
  let maxGames = 0;
  for (const [op, games] of Object.entries(opponents)) {
    if (games > maxGames) {
      maxGames = games;
      rival = op;
    }
  }

  const { partidasGanadas, partidasPerdidas, partidasEmpatadas, rachaActual = 0, recordRacha = 0 } = user.estadisticas;
  const total = partidasGanadas + partidasPerdidas + partidasEmpatadas;
  const porcentajes = {
    ganadas: total ? Math.round((partidasGanadas / total) * 100) : 0,
    perdidas: total ? Math.round((partidasPerdidas / total) * 100) : 0,
    empatadas: total ? Math.round((partidasEmpatadas / total) * 100) : 0
  };

  let puntos = user.estadisticas.puntaje;

  res.json({
    username: user.username,
    profileImage: user.profileImage,
    fechaRegistro: user._id.getTimestamp().toString(),
    rank,
    porcentajes,
    rival,
    totalPartidas: total,
    puntaje: puntos,
    rachaActual,
    recordRacha
  });
};

export const actualizarPerfil = async (req, res) => {
  const body = req.body ?? {};
  const actor = resolverActorAutenticado(req, body.username);
  if (actor === null) return res.status(403).json({ msg: 'No autorizado' });

  const parsed = z.object({
    username: usernameSchema,
    profileImage: z.string().trim().min(1).max(10)
  }).safeParse({ username: actor, profileImage: body.profileImage });
  if (!parsed.success) return res.status(400).json({ msg: 'Datos inválidos' });
  const { username, profileImage } = parsed.data;

  await Usuario.findOneAndUpdate({ username }, { profileImage });
  res.json({ msg: 'Perfil actualizado' });
};

export const obtenerReplay = async (req, res) => {
  const { partidaId } = req.params;
  if (!mongoose.isValidObjectId(partidaId)) {
    return res.status(400).json({ msg: 'ID de partida inválido' });
  }
  const partida = await Partidas.findById(partidaId);
  if (!partida) return res.status(404).json({ msg: 'Partida no encontrada' });
  if (!partida.movimientos || partida.movimientos.length === 0) {
    return res.status(404).json({ msg: 'Esta partida no tiene datos de replay' });
  }
  res.json(partida);
};
