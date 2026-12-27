import { Routes } from '@angular/router';
import { LoginComponent } from './components/login/login';
import { LobbyComponent } from './components/lobby/lobby';
import { TableroComponent } from './components/tablero/tablero';
import { authGuard } from './guards/auth.guard';

export const routes: Routes = [
  { path: 'login', component: LoginComponent },
  { path: 'lobby', component: LobbyComponent, canActivate: [authGuard] },
  { path: 'tablero', component: TableroComponent, canActivate: [authGuard] },
  { path: '', redirectTo: 'login', pathMatch: 'full' },
];
