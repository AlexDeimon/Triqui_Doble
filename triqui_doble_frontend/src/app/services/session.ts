import { Injectable, signal } from '@angular/core';

@Injectable({
  providedIn: 'root'
})
export class SessionService {
  private readonly TOKEN_KEY = 'triqui_token';
  private readonly USER_KEY = 'triqui_username';
  private readonly ROOM_KEY = 'triqui_roomId';

  public readonly token = signal<string | null>(localStorage.getItem(this.TOKEN_KEY));
  public readonly username = signal<string>(localStorage.getItem(this.USER_KEY) || '');

  setSession(username: string, token: string): void {
    this.username.set(username);
    this.token.set(token);
    localStorage.setItem(this.USER_KEY, username);
    localStorage.setItem(this.TOKEN_KEY, token);
  }

  clearSession(): void {
    this.username.set('');
    this.token.set(null);
    localStorage.removeItem(this.USER_KEY);
    localStorage.removeItem(this.TOKEN_KEY);
    localStorage.removeItem(this.ROOM_KEY);
  }

  isAuthenticated(): boolean {
    const t = this.token();
    const u = this.username();
    if (!t || !u) return false;
    return !this.isTokenExpired(t);
  }

  private isTokenExpired(token: string): boolean {
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return true;
      const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const payload = JSON.parse(atob(base64));
      if (typeof payload.exp !== 'number') return false;
      return Date.now() >= payload.exp * 1000;
    } catch {
      return true;
    }
  }
}
