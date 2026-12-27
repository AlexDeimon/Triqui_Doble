import { Injectable, NgZone, signal } from '@angular/core';
import { io, Socket } from 'socket.io-client';
import { Observable, tap } from 'rxjs';
import { HttpClient } from '@angular/common/http';
import { estadoJuego, GameRole } from '../models/game';
import { environment } from '../../environments/environment';
import { Router } from '@angular/router';
import { SessionService } from './session';
import Swal from 'sweetalert2';

@Injectable({
  providedIn: 'root'
})

export class WebsocketService {
  private socket: Socket;
  private url = environment.apiUrl;

  public roomId: string = '';
  public username: string = '';

  public gameState = signal<estadoJuego | null>(null);
  public salasPublicas = signal<any[]>([]);
  public myRole = signal<GameRole | ''>('');
  public loading = signal<boolean>(false);
  public isReconnecting: boolean = false;
  public timeOffset: number = 0;
  public amigos = signal<any[]>([]);
  public amigosOnline = signal<Set<string>>(new Set());

  constructor(
    private http: HttpClient,
    private router: Router,
    private ngZone: NgZone,
    private session: SessionService
  ) {
    this.socket = io(this.url, {
      autoConnect: false,
      auth: (cb) => cb({ token: this.session.token() })
    });

    if (this.session.isAuthenticated()) {
      this.username = this.session.username();
      const savedRoom = localStorage.getItem('triqui_roomId');
      if (savedRoom) {
        this.roomId = savedRoom;
      }
      this.loading.set(true);
      this.socket.connect();
    }

    this.socket.on('connect', () => {
      this.ngZone.run(() => {
        console.log('Conectado al servidor');
        this.loading.set(false);

        this.sincronizarReloj();
        this.actualizarAmigos();

        if (this.roomId && this.username) {
          console.log('Intentando reconectar a sala:', this.roomId);
          this.isReconnecting = true;
          this.socket.emit('reconectar', { roomId: this.roomId });
        }
      });
    });

    this.socket.on('syncTime', (serverTime: number) => {
      if (this.timeOffset === 0) {
        this.timeOffset = Date.now() - serverTime;
      }
    });

    this.socket.on('pongTime', ({ clientSentAt, serverTime }: { clientSentAt: number, serverTime: number }) => {
      const now = Date.now();
      const rtt = now - clientSentAt;
      const estimatedServerTime = serverTime + rtt / 2;
      const newOffset = now - estimatedServerTime;
      if (rtt < 1000) {
        this.timeOffset = newOffset;
        console.log(`[TimeSync] RTT=${rtt}ms offset=${Math.round(newOffset)}ms`);
      }
    });

    this.socket.on('disconnect', () => {
      this.ngZone.run(() => {
        console.log('Desconectado del servidor');
        this.loading.set(this.session.isAuthenticated());
      });
    });

    this.socket.on('connect_error', (err: Error) => {
      this.ngZone.run(() => {
        if (err?.message === 'unauthorized') {
          console.warn('Socket no autorizado. Cerrando sesión.');
          this.logout();
          return;
        }
        this.loading.set(this.session.isAuthenticated());
      });
    });

    this.socket.on('actualizarJuego', (state: estadoJuego) => {
      this.ngZone.run(() => {
        if (Swal.isVisible() && Swal.getTitle()?.textContent === 'Conexión Inestable') {
          const haysDesconectados = Object.values(state.jugadores).some(v => v === null);
          if (!haysDesconectados && state.estado === 'jugando') {
            Swal.close();
          }
        }
        this.gameState.set(state);
      });
    });

    this.socket.on('salasDisponibles', (salas: any[]) => {
      this.ngZone.run(() => {
        this.salasPublicas.set(salas.filter(s => !s.salaPrivada));
      });
    });

    this.socket.on('salaCreada', (data: { roomId: string, jugador: GameRole }) => {
      this.ngZone.run(() => {
        console.log('Sala creada:', data);
        this.isReconnecting = false;
        this.roomId = data.roomId;
        this.username = this.username;
        localStorage.setItem('triqui_roomId', this.roomId);
        localStorage.setItem('triqui_username', this.username);

        this.myRole.set(data.jugador);
        this.router.navigate(['/tablero']);
      });
    });

    this.socket.on('salaUnida', (data: { roomId: string, jugador: GameRole }) => {
      this.ngZone.run(() => {
        console.log('Sala unida:', data);
        this.isReconnecting = false;
        this.roomId = data.roomId;
        localStorage.setItem('triqui_roomId', this.roomId);
        if (this.username) localStorage.setItem('triqui_username', this.username);

        this.myRole.set(data.jugador);
        this.router.navigate(['/tablero']);
      });
    });

    this.socket.on('jugadorDesconectado', (msg: string) => {
      console.log('Mensaje de desconexión recibido:', msg);
      this.ngZone.run(() => {
        this.roomId = '';
        localStorage.removeItem('triqui_roomId');
        this.gameState.set(null);
        this.router.navigate(['/lobby'], { replaceUrl: true }).then(() => {
          Swal.fire({
            title: msg,
            icon: 'warning',
            background: '#16213e',
            color: '#fff',
            confirmButtonColor: '#e94560'
          });
        });
      });
    });

    this.socket.on('oponenteDesconectado', (msg: string) => {
      this.ngZone.run(() => {
        if (this.myRole() === GameRole.Espectador) return;
        Swal.fire({
          title: 'Conexión Inestable',
          text: msg,
          icon: 'info',
          background: '#16213e',
          color: '#fff',
          showConfirmButton: false,
          allowOutsideClick: false
        });
      });
    });

    this.socket.on('oponenteAbandonoVoluntario', (msg: string) => {
      this.ngZone.run(() => {
        if (this.myRole() === GameRole.Espectador) return;
        if (Swal.isVisible()) Swal.close();

        Swal.fire({
          title: 'Oponente retirado',
          text: msg,
          icon: 'warning',
          background: '#16213e',
          color: '#fff',
          showCancelButton: true,
          confirmButtonColor: '#e94560',
          cancelButtonColor: '#6c757d',
          confirmButtonText: 'Continuar',
          cancelButtonText: 'Salir',
          allowOutsideClick: false
        }).then((result) => {
          if (result.isDismissed) {
            this.leaveRoom();
          }
        });
      });
    });

    this.socket.on('error_servidor', (payload: string | { msg: string; tipo?: 'toast' | 'modal' }) => {
      this.ngZone.run(() => {
        const msg = typeof payload === 'string' ? payload : payload?.msg || 'Ocurrió un error inesperado en el servidor.';
        const tipo = typeof payload === 'string' ? 'toast' : (payload?.tipo ?? 'toast');

        if (this.isReconnecting && (msg === 'La partida ya no existe' || msg === 'La sala no existe')) {
          console.log('Reconexión fallida (sala no existe). Limpiando sala.');
          this.roomId = '';
          localStorage.removeItem('triqui_roomId');
          this.isReconnecting = false;
          this.router.navigate(['/lobby'], { replaceUrl: true }).then(() => {
            Swal.fire({
              title: 'Partida no encontrada',
              text: 'Te desconectaste de tu ultima partida, la cual ya finalizo',
              icon: 'warning',
              background: '#16213e',
              color: '#fff',
              confirmButtonColor: '#e94560'
            });
          });
          return;
        }

        this.isReconnecting = false;

        if (tipo === 'modal') {
          Swal.fire({
            title: 'Error',
            text: msg,
            icon: 'error',
            background: '#16213e',
            color: '#fff',
            confirmButtonColor: '#e94560'
          });
          return;
        }

        const Toast = Swal.mixin({
          toast: true,
          position: 'top-end',
          showConfirmButton: false,
          timer: 4000,
          timerProgressBar: true,
          background: '#16213e',
          color: '#fff'
        });
        Toast.fire({ icon: 'error', title: msg });
      });
    });

    this.socket.on('tiempoAgotado', (msg: string) => {
      this.ngZone.run(() => {
        const Toast = Swal.mixin({
          toast: true,
          position: 'top-end',
          showConfirmButton: false,
          timer: 3000,
          timerProgressBar: true,
          background: '#16213e',
          color: '#fff'
        });
        Toast.fire({ icon: 'warning', title: msg });
      });
    });

    this.socket.on('toast', (msg: string) => {
      this.ngZone.run(() => {
        const Toast = Swal.mixin({
          toast: true,
          position: 'top-end',
          showConfirmButton: false,
          timer: 4500,
          timerProgressBar: true,
          background: '#16213e',
          color: '#fff'
        });
        Toast.fire({ icon: 'info', title: msg });
      });
    });

    this.socket.on('invitacionRecibida', (data: { from: string, roomId: string }) => {
      this.ngZone.run(() => {
        Swal.fire({
          title: '¡Invitación recibida!',
          text: `${data.from} te ha invitado a jugar en la sala ${data.roomId}`,
          icon: 'info',
          showCancelButton: true,
          confirmButtonColor: '#e94560',
          confirmButtonText: 'Aceptar',
          cancelButtonText: 'Ignorar',
          background: '#16213e',
          color: '#fff'
        }).then((result) => {
          if (result.isConfirmed) {
            this.unirseSala(data.roomId);
          }
        });
      });
    });

    this.socket.on('amigoStatus', (data: { username: string, isOnline: boolean }) => {
      this.ngZone.run(() => {
        const online = new Set(this.amigosOnline());
        if (data.isOnline) online.add(data.username);
        else online.delete(data.username);
        this.amigosOnline.set(online);
      });
    });

    this.socket.on('nuevaSolicitud', (data: { from: string }) => {
      this.ngZone.run(() => {
        const Toast = Swal.mixin({
          toast: true,
          position: 'top-end',
          showConfirmButton: false,
          timer: 3000,
          timerProgressBar: true,
          background: '#16213e',
          color: '#fff'
        });
        Toast.fire({ icon: 'info', title: `Nueva solicitud de amistad de ${data.from}` });
        this.actualizarAmigos();
      });
    });

    this.socket.on('solicitudAceptada', (data: { from: string }) => {
      this.ngZone.run(() => {
        const Toast = Swal.mixin({
          toast: true,
          position: 'top-end',
          showConfirmButton: false,
          timer: 3000,
          timerProgressBar: true,
          background: '#16213e',
          color: '#fff'
        });
        Toast.fire({ icon: 'success', title: `${data.from} aceptó tu solicitud de amistad` });
        this.actualizarAmigos();
      });
    });
  }

  login(username: string, password: string): Observable<any> {
    return this.http.post<{ msg: string; username: string; token: string }>(`${this.url}/login`, { username, password }).pipe(
      tap((res) => {
        this.username = res.username || username;
        this.session.setSession(this.username, res.token);
        this.loading.set(true);
        if (this.socket.connected) {
          this.socket.disconnect();
        }
        this.socket.connect();
      })
    );
  }

  registrar(username: string, password: string): Observable<any> {
    return this.http.post(`${this.url}/registrar`, { username, password });
  }

  crearSala(roomId: string, configuracion?: any) {
    this.socket.emit('crearSala', { roomId, configuracion });
  }

  unirseSala(roomId: string) {
    this.socket.emit('unirseASala', { roomId });
  }

  toggleListo() {
    if (this.roomId) {
      this.socket.emit('toggleListo', this.roomId);
    }
  }

  seleccionarSkin(tipo: 'emoji' | 'color', valor: string) {
    if (this.roomId && this.gameState()?.jugadores) {
      const state = this.gameState()!;
      const myRol = Object.keys(state.jugadores).find(k => state.jugadores[k] === this.socket.id);
      if (myRol) {
        this.socket.emit('seleccionarSkin', { roomId: this.roomId, equipo: myRol.charAt(0), tipo, valor });
      }
    }
  }

  obtenerRanking(): Observable<any[]> {
    return this.http.get<any[]>(`${this.url}/ranking`);
  }

  obtenerHistorial(username: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.url}/historial/${username}`);
  }

  obtenerReplay(partidaId: string): Observable<any> {
    return this.http.get<any>(`${this.url}/replay/${partidaId}`);
  }

  emitMove(tableroId: number, celdaId: number) {
    this.socket.emit('Movimiento', {
      roomId: this.roomId,
      tableroId,
      celdaId
    });
  }

  emitRendirse() {
    this.socket.emit('rendirse', this.roomId);
  }

  emitReset() {
    this.socket.emit('reiniciarJuego', this.roomId);
  }

  abandonarSalaLocal() {
    if (this.roomId) {
      const role = this.myRole();
      if (role === GameRole.Espectador) {
        this.socket.emit('salirEspectador', this.roomId);
      } else {
        this.socket.emit('abandonarSala', this.roomId);
      }
      this.roomId = '';
      localStorage.removeItem('triqui_roomId');
      this.gameState.set(null);
      this.myRole.set('');
    }
  }

  leaveRoom() {
    if (this.roomId) {
      this.abandonarSalaLocal();
      this.router.navigate(['/lobby'], { replaceUrl: true });
    }
  }

  actualizarAmigos() {
    if (this.username) {
      this.obtenerAmigos(this.username).subscribe(amigos => {
        this.amigos.set(amigos);
      });
    }
  }

  buscarUsuarios(query: string, requester: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.url}/buscar-usuarios/${query}/${requester}`);
  }

  obtenerAmigos(username: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.url}/amigos/${username}`);
  }

  enviarSolicitud(amigoUsername: string): Observable<any> {
    return this.http.post(`${this.url}/solicitud-amistad`, {
      usernameOrigen: this.username,
      usernameDestino: amigoUsername
    });
  }

  aceptarSolicitud(amigoUsername: string): Observable<any> {
    return this.http.post(`${this.url}/aceptar-amistad`, {
      usernameAcepta: this.username,
      usernameAmigo: amigoUsername
    });
  }

  rechazarSolicitud(amigoUsername: string): Observable<any> {
    return this.http.post(`${this.url}/rechazar-amistad`, {
      usernameRechaza: this.username,
      usernameAmigo: amigoUsername
    });
  }

  eliminarAmigo(amigoUsername: string): Observable<any> {
    return this.http.post(`${this.url}/eliminar-amigo`, {
      usernameSolicita: this.username,
      usernameAmigo: amigoUsername
    });
  }

  obtenerPerfil(username: string): Observable<any> {
    return this.http.get<any>(`${this.url}/perfil/${username}`);
  }

  actualizarPerfil(username: string, profileImage: string): Observable<any> {
    return this.http.post(`${this.url}/perfil/actualizar`, {
      username,
      profileImage
    });
  }

  invitarAmigo(amigoUsername: string, roomId: string) {
    this.socket.emit('invitarAmigo', { friendUsername: amigoUsername, roomId });
  }

  notificarSolicitudEnviada(toUsername: string) {
    this.socket.emit('enviarSolicitudRealtime', { toUsername });
  }

  sincronizarReloj(intentos: number = 3) {
    let remaining = intentos;
    const doPing = () => {
      if (remaining <= 0) return;
      remaining--;
      this.socket.emit('pingTime', Date.now());
      if (remaining > 0) {
        setTimeout(doPing, 500);
      }
    };
    doPing();
  }

  logout() {
    if (this.socket.connected) {
      this.socket.emit('logout');
    }
    this.session.clearSession();
    this.username = '';
    this.roomId = '';
    this.isReconnecting = false;
    this.gameState.set(null);
    this.myRole.set('');
    this.amigos.set([]);
    this.amigosOnline.set(new Set());
    this.loading.set(false);
    this.socket.disconnect();
    this.router.navigate(['/login'], { replaceUrl: true });
  }

  notificarSolicitudAceptada(toUsername: string) {
    this.socket.emit('aceptarSolicitudRealtime', { toUsername });
  }

  escucharChat(): Observable<{ username: string, mensaje: string, time: number }> {
    return new Observable(observer => {
      this.socket.on('nuevoMensajeChat', (msg) => {
        this.ngZone.run(() => observer.next(msg));
      });
    });
  }

  enviarMensajeChat(roomId: string, username: string, mensaje: string) {
    this.socket.emit('enviarMensajeChat', { roomId, mensaje });
  }
}
