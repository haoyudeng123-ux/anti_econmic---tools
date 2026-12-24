import type { AuthAdapter, AuthSession } from '../types/index.js';

export class LocalGuestAuthAdapter implements AuthAdapter {
  private session: AuthSession = {
    mode: 'local_guest',
    userId: 'local',
    displayName: '本地访客（无账号模式）',
  };

  async getSession(): Promise<AuthSession> {
    return { ...this.session };
  }

  async signIn(_credentials?: Record<string, string>): Promise<AuthSession> {
    // 预留账号登录扩展接口；首版默认维持本地访客会话
    return this.getSession();
  }

  async signOut(): Promise<AuthSession> {
    return this.getSession();
  }
}
