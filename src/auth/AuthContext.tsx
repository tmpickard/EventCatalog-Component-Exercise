import { createContext } from 'react';
import type { User } from '../types/user';

export type AuthState =
  | { status: 'initializing' }
  | { status: 'anonymous' }
  | { status: 'authenticated'; user: User }
  | { status: 'error'; error: string };

export interface AuthContextValue {
  state: AuthState;
  login(email: string, password: string): Promise<void>;
  register(email: string, displayName: string, password: string): Promise<void>;
  logout(): Promise<void>;
  verifySession(): Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | undefined>(undefined);
