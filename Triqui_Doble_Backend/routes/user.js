import express from 'express';
import * as userController from '../controllers/user.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { requireAuth } from '../middlewares/auth.js';

const userRouter = express.Router();

userRouter.post('/registrar', asyncHandler(userController.registrar));
userRouter.post('/login', asyncHandler(userController.login));
userRouter.get('/ranking', requireAuth, asyncHandler(userController.ranking));
userRouter.get('/historial/:username', requireAuth, asyncHandler(userController.historialJugador));
userRouter.get('/buscar-usuarios/:query/:requester', requireAuth, asyncHandler(userController.buscarUsuarios));
userRouter.get('/amigos/:username', requireAuth, asyncHandler(userController.obtenerAmigos));
userRouter.post('/solicitud-amistad', requireAuth, asyncHandler(userController.enviarSolicitudAmistad));
userRouter.post('/aceptar-amistad', requireAuth, asyncHandler(userController.aceptarSolicitudAmistad));
userRouter.post('/rechazar-amistad', requireAuth, asyncHandler(userController.rechazarSolicitudAmistad));
userRouter.post('/eliminar-amigo', requireAuth, asyncHandler(userController.eliminarAmigo));
userRouter.get('/perfil/:username', requireAuth, asyncHandler(userController.obtenerPerfil));
userRouter.post('/perfil/actualizar', requireAuth, asyncHandler(userController.actualizarPerfil));
userRouter.get('/replay/:partidaId', requireAuth, asyncHandler(userController.obtenerReplay));

export default userRouter;
